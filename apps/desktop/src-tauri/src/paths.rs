//! Where the desktop app keeps its own files, and where it offers to make the memo folder (PRD §14, §18).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// The start of the name of each headless run's profile folder in the system's temporary folder; the run's process id
/// follows.
pub const HEADLESS_PREFIX: &str = "voxlet-headless-";

/// The environment variables the app reads, gathered once so tests can pass their own.
pub type Env = HashMap<String, String>;

/// `--headless` or VOXLET_HEADLESS=1, for automated checks: nothing is ever shown on the owner's screen.
pub fn is_headless(args: &[String], env: &Env) -> bool {
    args.iter().any(|a| a == "--headless") || env.get("VOXLET_HEADLESS").is_some_and(|v| v == "1")
}

/// The path in an environment variable, if it holds one.
pub fn named(env: &Env, name: &str) -> Option<PathBuf> {
    let path = env.get(name).filter(|path| !path.is_empty())?;
    Some(std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path)))
}

#[derive(Debug, PartialEq)]
pub struct DataPaths {
    /// The app's own files: the folder choice and the window's place.
    pub data: PathBuf,
    /// The Documents folder offered instead of the real one and iCloud Drive.
    pub documents: Option<PathBuf>,
    /// A memo folder for this run only, not remembered.
    pub folder: Option<PathBuf>,
    /// The app's files are not in their usual place, so this run never meets the owner's copy or its storage.
    pub moved: bool,
    /// The data folder was made for this run, which removes it when it ends.
    pub temporary: bool,
}

/// For checks, which must never touch the owner's files: VOXLET_USER_DATA moves the app's own files, VOXLET_DOCUMENTS the
/// Documents folder it offers, and VOXLET_FOLDER opens a memo folder for one run. A headless run without the first gets
/// a fresh folder from `make_temp`, and its Documents folder is in its data folder unless it names one. `config` is the
/// system's folder for app settings: `Voxlet` inside it is where the Electron versions kept theirs.
pub fn data_paths(
    env: &Env,
    headless: bool,
    config: &Path,
    make_temp: impl FnOnce() -> PathBuf,
) -> DataPaths {
    let asked = named(env, "VOXLET_USER_DATA");
    let (moved, temporary) = (asked.is_some() || headless, asked.is_none() && headless);
    let data = match asked {
        Some(folder) => folder,
        None if headless => make_temp(),
        None => config.join("Voxlet"),
    };
    let documents = named(env, "VOXLET_DOCUMENTS").or_else(|| headless.then(|| data.join("Documents")));
    DataPaths { data, documents, folder: named(env, "VOXLET_FOLDER"), moved, temporary }
}

/// Where first start offers to make the Voxlet folder (PRD §18), and its name in the interface.
#[derive(Clone, Debug, PartialEq)]
pub struct DefaultParent {
    pub path: PathBuf,
    pub label: &'static str,
}

/// The root of iCloud Drive on a Mac that has it turned on, otherwise Documents. When a check moved the Documents
/// folder, it is always that folder, so a check never reaches the owner's iCloud Drive.
pub fn default_parent(
    moved: Option<&Path>,
    mac: bool,
    home: &Path,
    documents: impl FnOnce() -> PathBuf,
    exists: impl FnOnce(&Path) -> bool,
) -> DefaultParent {
    if let Some(folder) = moved {
        return DefaultParent { path: folder.into(), label: "Documents" };
    }
    let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
    if mac && exists(&icloud) {
        return DefaultParent { path: icloud, label: "iCloud Drive" };
    }
    DefaultParent { path: documents(), label: "Documents" }
}

/// A new name for a headless run's profile in `temp`.
pub fn headless_profile(temp: &Path) -> PathBuf {
    temp.join(format!("{HEADLESS_PREFIX}{}-{}", std::process::id(), crate::disk::unique()))
}

/// Removes the profiles in `temp` of headless runs that were stopped before they could.
pub fn remove_stale_profiles(temp: &Path, alive: impl Fn(u32) -> bool) {
    let Ok(entries) = std::fs::read_dir(temp) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let run = name.strip_prefix(HEADLESS_PREFIX).and_then(|rest| rest.split_once('-')?.0.parse().ok());
        // Not the target of a link: only a folder made here.
        if run.is_some_and(|run| !alive(run)) && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            // One that can't be removed is left for the next run.
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Whether a process is still running; assumed so where that can't be told.
pub fn alive(run: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(run) = i32::try_from(run) else { return false };
        // SAFETY: signal 0 sends nothing; it only asks whether the process is there.
        let asked = unsafe { libc::kill(run, 0) };
        asked == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        let _ = run;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    fn env(vars: &[(&str, &str)]) -> Env {
        vars.iter().map(|(k, v)| ((*k).into(), (*v).into())).collect()
    }

    #[test]
    fn headless_is_asked_for_by_a_flag_or_the_environment() {
        assert!(is_headless(&["voxlet".into(), "--headless".into()], &env(&[])));
        assert!(is_headless(&[], &env(&[("VOXLET_HEADLESS", "1")])));
        assert!(!is_headless(&["voxlet".into()], &env(&[("VOXLET_HEADLESS", "0")])));
    }

    #[test]
    fn moves_the_files_only_when_a_check_asks() {
        let temp = temp_dir();
        let at = |name: &str| temp.path().join(name);
        let paths =
            |vars: &[(&str, &str)], headless| data_paths(&env(vars), headless, &at("config"), || at("made"));
        let own = DataPaths {
            data: at("config").join("Voxlet"),
            documents: None,
            folder: None,
            moved: false,
            temporary: false,
        };
        assert_eq!(paths(&[], false), own);
        assert_eq!(paths(&[("VOXLET_USER_DATA", "")], false), own);

        let made = paths(&[], true);
        assert_eq!(made.data, at("made"));
        assert_eq!(made.documents, Some(at("made").join("Documents")));
        assert!(made.moved && made.temporary);

        let (check, memos) = (at("check"), at("memos"));
        let asked = paths(&[("VOXLET_USER_DATA", check.to_str().unwrap())], true);
        assert_eq!(asked.documents, Some(check.join("Documents")));
        assert!(asked.moved && !asked.temporary);
        let all = [
            ("VOXLET_USER_DATA", check.to_str().unwrap()),
            ("VOXLET_DOCUMENTS", memos.to_str().unwrap()),
            ("VOXLET_FOLDER", memos.to_str().unwrap()),
        ];
        let named = paths(&all, true);
        assert_eq!((named.documents, named.folder), (Some(memos.clone()), Some(memos)));
    }

    #[test]
    fn offers_icloud_drive_only_on_a_mac_that_has_it_and_never_to_a_check() {
        let home = Path::new("/Users/me");
        let documents = || home.join("Documents");
        let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
        let offer = |moved: Option<&str>, mac, there| {
            default_parent(moved.map(Path::new), mac, home, documents, |dir| there && dir == icloud)
        };
        assert_eq!(offer(None, true, true), DefaultParent { path: icloud.clone(), label: "iCloud Drive" });
        let plain = DefaultParent { path: documents(), label: "Documents" };
        assert_eq!(offer(None, true, false), plain);
        assert_eq!(offer(None, false, true), plain);
        let check = DefaultParent { path: "/tmp/d".into(), label: "Documents" };
        assert_eq!(offer(Some("/tmp/d"), true, true), check);
    }

    #[test]
    fn removes_only_the_profiles_of_runs_that_have_ended() {
        let temp = temp_dir();
        for name in ["100-ab", "200-cd", "odd"] {
            std::fs::create_dir(temp.path().join(format!("{HEADLESS_PREFIX}{name}"))).unwrap();
        }
        std::fs::create_dir(temp.path().join("someone-else-100-ab")).unwrap();
        remove_stale_profiles(temp.path(), |run| run == 200);
        let left = ["someone-else-100-ab", "voxlet-headless-200-cd", "voxlet-headless-odd"];
        assert_eq!(temp.names(""), left);
        assert!(alive(std::process::id()));
        remove_stale_profiles(&temp.path().join("gone"), |_| false);
    }
}
