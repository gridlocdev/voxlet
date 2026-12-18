//! The memo folder the app has open (PRD §3.7, §14), remembered in `folder.json` in its data folder.

use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::disk::{self, Code, Error, Result};
use crate::folder_store::FolderStore;
use crate::lock;

/// The open folder as the page sees it.
#[derive(Debug, PartialEq, Serialize)]
pub struct FolderInfo {
    pub path: String,
    pub name: String,
    /// The folder chosen last time isn't there now.
    pub missing: bool,
}

impl FolderInfo {
    fn new(path: &Path, missing: bool) -> Self {
        Self { path: path.to_string_lossy().into_owned(), name: disk::base_name(path), missing }
    }
}

enum Open {
    None,
    Missing(PathBuf),
    Folder(FolderStore),
}

pub struct Folders {
    choice: PathBuf,
    /// The folder was given for this run only (VOXLET_FOLDER): what is opened isn't remembered.
    fixed: bool,
    open: Mutex<Open>,
}

/// The folder the app remembers; None when there is none.
fn load_choice(file: &Path) -> Option<PathBuf> {
    let choice = disk::read_json(file)?;
    Some(PathBuf::from(choice["path"].as_str()?)).filter(|path| path.is_absolute())
}

impl Folders {
    /// Opens the remembered folder, or the one given for this run. A remembered folder that's gone is reported, not
    /// made.
    pub fn start(choice: PathBuf, fixed: Option<&Path>) -> std::io::Result<Self> {
        let open = if let Some(folder) = fixed {
            std::fs::create_dir_all(folder)?;
            Open::Folder(FolderStore::new(folder.into()))
        } else {
            match load_choice(&choice) {
                Some(folder) if folder.is_dir() => Open::Folder(FolderStore::new(folder)),
                Some(folder) => Open::Missing(folder),
                None => Open::None,
            }
        };
        Ok(Self { choice, fixed: fixed.is_some(), open: Mutex::new(open) })
    }

    /// The open folder; with none, the one that went missing, if any.
    pub fn current(&self) -> Option<FolderInfo> {
        match &*lock(&self.open) {
            Open::Folder(store) => Some(FolderInfo::new(&store.root, false)),
            Open::Missing(folder) => Some(FolderInfo::new(folder, true)),
            Open::None => None,
        }
    }

    /// Opens `folder`, making it if needed (the first-start offer), and remembers it.
    pub fn open(&self, folder: &Path) -> std::io::Result<FolderInfo> {
        std::fs::create_dir_all(folder)?;
        *lock(&self.open) = Open::Folder(FolderStore::new(folder.into()));
        if !self.fixed {
            let mut text = serde_json::to_string_pretty(&json!({ "path": folder.to_string_lossy() }))?;
            text.push('\n');
            disk::write_atomic(&self.choice, text.as_bytes())?;
        }
        Ok(FolderInfo::new(folder, false))
    }

    pub fn store(&self) -> Result<FolderStore> {
        match &*lock(&self.open) {
            Open::Folder(store) => Ok(store.clone()),
            _ => Err(Error::new(Code::Failed, "No memo folder is open.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    #[test]
    fn opens_nothing_at_first_and_remembers_the_folder_chosen() {
        let temp = temp_dir();
        let choice = temp.path().join("profile/folder.json");
        let folders = Folders::start(choice.clone(), None).unwrap();
        assert_eq!(folders.current(), None);
        assert_eq!(folders.store().unwrap_err().message, "No memo folder is open.");
        let memos = temp.path().join("Documents").join("Voxlet");
        let info = folders.open(&memos).unwrap();
        assert_eq!((info.name.as_str(), info.missing), ("Voxlet", false));
        assert!(memos.is_dir());
        // As the Electron versions wrote it.
        let saved = std::fs::read_to_string(&choice).unwrap();
        // A JSON string, so a Windows path's backslashes are escaped.
        let path = serde_json::to_string(memos.to_str().unwrap()).unwrap();
        assert_eq!(saved, format!("{{\n  \"path\": {path}\n}}\n"));
        assert_eq!(Folders::start(choice, None).unwrap().current(), Some(info));
    }

    #[test]
    fn a_remembered_folder_that_is_gone_is_said_and_not_made() {
        let temp = temp_dir();
        let memos = temp.path().join("Memos");
        let choice = temp.file("folder.json", json!({ "path": memos.to_str().unwrap() }).to_string());
        let folders = Folders::start(choice, None).unwrap();
        assert_eq!(folders.current(), Some(FolderInfo::new(&memos, true)));
        assert!(folders.store().is_err() && !memos.exists());
    }

    #[test]
    fn a_folder_for_one_run_is_made_and_not_remembered() {
        let temp = temp_dir();
        let memos = temp.path().join("Memos");
        let choice = temp.path().join("folder.json");
        let folders = Folders::start(choice.clone(), Some(&memos)).unwrap();
        assert_eq!(folders.current(), Some(FolderInfo::new(&memos, false)));
        folders.open(&temp.path().join("Other")).unwrap();
        assert!(!choice.exists());
    }

    #[test]
    fn a_damaged_choice_is_no_choice() {
        let temp = temp_dir();
        for (n, bad) in ["{", r#"{"path":3}"#, r#"{"path":"memos"}"#].iter().enumerate() {
            let choice = temp.file(&format!("{n}.json"), bad);
            assert_eq!(Folders::start(choice, None).unwrap().current(), None, "{bad}");
        }
    }
}
