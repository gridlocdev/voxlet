//! Versions up to 1.1 ran on Electron, which kept the page's settings and the zoom in
//! Chromium's storage. The first start of a later version copies them over, once. Remove this when
//! nobody updates from 1.1.

use rusty_leveldb::{DB, LdbIterator, Options};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use crate::disk::{read_json, write_json};

/// How Chromium's `Local Storage` database names the old app's entries: origin, a zero byte, then the key.
const PREFIX: &[u8] = b"_app://voxlet\0";
const DONE_FILE: &str = "electron-import.json";

/// Chromium marks each string: 0 for UTF-16, 1 for Latin-1.
fn decode(bytes: &[u8]) -> Option<String> {
    match bytes.split_first()? {
        (0, rest) if rest.len() % 2 == 0 => {
            let units: Vec<u16> = rest.as_chunks().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
            String::from_utf16(&units).ok()
        }
        (1, rest) => Some(rest.iter().map(|&b| char::from(b)).collect()),
        _ => None,
    }
}

fn read_storage(database: &Path) -> Result<BTreeMap<String, String>, String> {
    let options = Options { create_if_missing: false, ..Options::default() };
    let mut db = DB::open(database, options).map_err(|e| e.to_string())?;
    let mut entries = db.new_iter().map_err(|e| e.to_string())?;
    let mut found = BTreeMap::new();
    while let Some((key, value)) = entries.next() {
        if let Some(name) = key.strip_prefix(PREFIX).and_then(decode)
            && let Some(text) = decode(&value)
        {
            found.insert(name, text);
        }
    }
    Ok(found)
}

/// The old app's stored entries, or none when there are none, they were taken before, or they can't be read.
/// Opening the database writes to it, so this reads a copy and leaves the original as it was.
pub fn old_storage(data: &Path) -> BTreeMap<String, String> {
    let original = data.join("Local Storage").join("leveldb");
    if data.join(DONE_FILE).exists() || !original.is_dir() {
        return BTreeMap::new();
    }
    let copy = data.join("electron-import.tmp");
    let found = copy_files(&original, &copy).map_err(|e| e.to_string()).and_then(|()| read_storage(&copy));
    let _ = fs::remove_dir_all(&copy);
    found.unwrap_or_else(|e| {
        eprintln!("Could not read the settings of the last version: {e}");
        BTreeMap::new()
    })
}

/// The page's zoom in the old app, 1 for actual size. Chromium keeps it as steps of 1.2.
pub fn old_zoom(data: &Path) -> Option<f64> {
    let preferences = read_json(&data.join("Preferences"))?;
    let levels = preferences["partition"]["per_host_zoom_levels"].as_object()?;
    let level = levels.values().find_map(|hosts| hosts["voxlet"].as_f64())?;
    Some(1.2_f64.powf(level))
}

/// Remembers that the page has the old entries, so a setting removed later doesn't come back.
pub fn finish(data: &Path) {
    let file = data.join(DONE_FILE);
    if !file.exists()
        && let Err(e) = write_json(&file, &serde_json::json!({ "done": true }))
    {
        eprintln!("Could not note that the old settings were copied: {e}");
    }
}

fn copy_files(from: &Path, to: &Path) -> std::io::Result<()> {
    let _ = fs::remove_dir_all(to);
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        // LOCK belongs to the old app, and LOG is only its diary.
        if entry.file_type()?.is_file() && entry.file_name() != "LOCK" && entry.file_name() != "LOG" {
            fs::copy(entry.path(), to.join(entry.file_name()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A profile that Voxlet 1.1 left: dark, zoomed in once, with a microphone chosen.
    fn old_profile() -> crate::testing::TempDir {
        let temp = crate::testing::temp_dir();
        let saved = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../e2e/fixtures/electron-profile");
        copy_files(&saved, temp.path()).unwrap();
        let storage = Path::new("Local Storage/leveldb");
        copy_files(&saved.join(storage), &temp.path().join(storage)).unwrap();
        temp
    }

    #[test]
    fn copies_the_old_apps_entries_once_and_leaves_the_original() {
        let temp = old_profile();
        let database = temp.path().join("Local Storage/leveldb");
        let files = || {
            let mut files: Vec<_> = fs::read_dir(&database)
                .unwrap()
                .map(|e| e.unwrap().path())
                .map(|file| (file.clone(), fs::read(file).unwrap()))
                .collect();
            files.sort();
            files
        };
        let before = files();
        let found = old_storage(temp.path());
        let settings: serde_json::Value = serde_json::from_str(&found["voxlet.settings"]).unwrap();
        assert_eq!((settings["theme"].as_str(), settings["speed"].as_f64()), (Some("dark"), Some(1.5)));
        assert_eq!(settings["inputLabel"], "Desk Mïc 🎙");
        assert_eq!(found.len(), 1);
        assert_eq!(files(), before);
        finish(temp.path());
        assert!(old_storage(temp.path()).is_empty());
    }

    #[test]
    fn keeps_the_old_apps_zoom() {
        let zoom = old_zoom(old_profile().path()).unwrap();
        assert!((zoom - 1.2_f64.sqrt()).abs() < 1e-9, "{zoom}");
        assert_eq!(old_zoom(crate::testing::temp_dir().path()), None);
    }

    #[test]
    fn reads_both_kinds_of_chromium_string() {
        assert_eq!(decode(b"\x01caf\xe9").as_deref(), Some("café"));
        assert_eq!(decode(&[0, 0x3c, 0xd8, 0x89, 0xdf]).as_deref(), Some("🎉"));
        assert_eq!(decode(&[0, 1]), None);
        assert_eq!(decode(b""), None);
    }

    #[test]
    fn a_damaged_or_missing_store_is_just_empty() {
        let temp = crate::testing::temp_dir();
        assert!(old_storage(temp.path()).is_empty());
        let database = temp.path().join("Local Storage/leveldb");
        fs::create_dir_all(&database).unwrap();
        fs::write(database.join("CURRENT"), "nonsense").unwrap();
        assert!(old_storage(temp.path()).is_empty());
    }
}
