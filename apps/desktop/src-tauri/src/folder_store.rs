//! A memo folder on disk (PRD §3.4, §3.7), by the rules of `FolderStore` in `packages/node-files`. Paths are
//! folder-relative with `/` between parts; one that would leave the folder is refused. Versions are the SHA-256 of the
//! bytes. Saves are atomic and hold the file's lock file while they check the version and write.

use serde::Serialize;
use std::fs::{self, Metadata};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use crate::disk::{self, Code, Error, Result, found, with_lock};

/// A temp file this old was left by a crash mid-save: listing the folder deletes it.
const STALE_TEMP: Duration = Duration::from_secs(60 * 60);

#[derive(Debug, PartialEq, Serialize)]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub size: u64,
    /// Milliseconds since 1970, with the fraction the disk keeps.
    pub modified: f64,
}

/// What a write asks of the file that is there.
#[derive(Clone, Copy, Debug, Default)]
pub struct WriteOptions<'a> {
    /// The version last read or written: another on disk is `changed`, none is `deleted`.
    pub expected: Option<&'a str>,
    /// The file must not exist yet.
    pub create: bool,
}

#[derive(Clone, Debug)]
pub struct FolderStore {
    pub root: PathBuf,
}

fn last_part(rel: &str) -> &str {
    rel.trim_end_matches('/').rsplit('/').next().unwrap_or(rel)
}

fn gone(rel: &str) -> Error {
    Error::new(Code::NotFound, format!("“{}” isn’t in the folder any more.", last_part(rel)))
}

fn exists(rel: &str) -> Error {
    Error::new(Code::Exists, format!("“{}” already exists.", last_part(rel)))
}

fn modified(info: &Metadata) -> f64 {
    let since = info.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    since.as_secs_f64() * 1000.0
}

fn parent(file: &Path) -> &Path {
    file.parent().unwrap_or(file)
}

impl FolderStore {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn name(&self) -> String {
        disk::base_name(&self.root)
    }

    /// The absolute path for a folder path.
    pub fn resolve(&self, rel: &str) -> Result<PathBuf> {
        let parts = || rel.split('/').filter(|part| !part.is_empty());
        // A drive letter (`C:x`) would leave the folder on Windows.
        let drive = cfg!(windows) && parts().any(|part| part.contains(':'));
        if rel.starts_with('/') || rel.contains('\\') || drive || parts().any(|p| p == ".." || p == ".") {
            return Err(Error::new(Code::Outside, format!("“{rel}” isn’t in the memo folder.")));
        }
        Ok(parts().fold(self.root.clone(), |path, part| path.join(part)))
    }

    /// The memo folder itself must be there. A missing one is never made again or listed as empty: on an unplugged
    /// drive that would hide every memo, or save into an empty folder where the drive mounts.
    fn require_root(&self) -> Result<()> {
        if fs::symlink_metadata(&self.root).is_ok_and(|info| info.is_dir() || info.is_symlink()) {
            return Ok(());
        }
        let message = format!("The memo folder “{}” isn’t there. Is its drive connected?", self.name());
        Err(Error::new(Code::Missing, message))
    }

    pub fn list(&self, dir: &str) -> Result<Vec<Entry>> {
        let folder = self.resolve(dir)?;
        self.require_root()?;
        let mut entries = Vec::new();
        for entry in found(fs::read_dir(&folder))?.into_iter().flatten() {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if disk::is_temp(&name) {
                sweep(&entry.path());
                continue;
            }
            // `DirEntry::metadata` doesn't follow links.
            let Ok(info) = entry.metadata() else { continue };
            if disk::is_lock(&name) || !(info.is_file() || info.is_dir() || info.is_symlink()) {
                continue;
            }
            let path = if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") };
            let (kind, size) = if info.is_dir() { ("dir", 0) } else { ("file", info.len()) };
            entries.push(Entry { path, name, kind, size, modified: modified(&info) });
        }
        Ok(entries)
    }

    /// A file's bytes and version.
    pub fn read(&self, rel: &str) -> Result<(Vec<u8>, String)> {
        let bytes = found(fs::read(self.resolve(rel)?))?.ok_or_else(|| gone(rel))?;
        let version = disk::version_of(&bytes);
        Ok((bytes, version))
    }

    /// Saves atomically. Without options it overwrites; see `WriteOptions`. Returns the new version.
    pub fn write(&self, rel: &str, bytes: &[u8], options: WriteOptions) -> Result<String> {
        let path = self.resolve(rel)?;
        self.require_root()?;
        let file = disk::real_file(&path)?;
        let deleted =
            || Error::new(Code::Deleted, format!("“{}” was deleted since it was read.", last_part(rel)));
        // A write that expects the file doesn't make its folders: they'd come back before the check could refuse.
        if options.expected.is_none() {
            fs::create_dir_all(parent(&file))?;
        } else if fs::symlink_metadata(parent(&file)).is_err() {
            return Err(deleted());
        }
        with_lock(&file, || {
            let now = found(fs::read(&path))?.map(|bytes| disk::version_of(&bytes));
            match (options.expected, now.as_deref()) {
                (_, Some(_)) if options.create => return Err(exists(rel)),
                (Some(_), None) => return Err(deleted()),
                (Some(expected), Some(now)) if now != expected => {
                    let message = format!("“{}” changed since it was read.", last_part(rel));
                    return Err(Error::new(Code::Changed, message));
                }
                _ => {}
            }
            let written = if options.create {
                disk::write_atomic_new(&file, bytes)
            } else {
                disk::write_atomic(&file, bytes)
            };
            match written {
                // Something other than Voxlet made the file since the check above.
                Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(exists(rel)),
                Err(e) => Err(e.into()),
                Ok(()) => Ok(disk::version_of(bytes)),
            }
        })
    }

    /// Renames a file; a taken name is `exists`.
    pub fn rename(&self, from: &str, to: &str) -> Result<()> {
        if from == to {
            return Ok(());
        }
        let (source, target) = (self.resolve(from)?, self.resolve(to)?);
        self.require_root()?;
        fs::symlink_metadata(&source).map_err(|_| gone(from))?;
        fs::create_dir_all(parent(&target))?;
        with_lock(&target, || {
            if fs::symlink_metadata(&target).is_ok() {
                return Err(exists(to));
            }
            Ok(fs::rename(&source, &target)?)
        })?;
        disk::sync_folder(parent(&target));
        if parent(&source) != parent(&target) {
            disk::sync_folder(parent(&source));
        }
        Ok(())
    }

    pub fn remove(&self, rel: &str) -> Result<()> {
        let file = self.resolve(rel)?;
        fs::symlink_metadata(&file).map_err(|_| gone(rel))?;
        fs::remove_file(&file)?;
        disk::sync_folder(parent(&file));
        Ok(())
    }

    /// Makes a folder; a taken name is `exists`.
    pub fn make_dir(&self, rel: &str) -> Result<()> {
        let dir = self.resolve(rel)?;
        self.require_root()?;
        fs::create_dir_all(parent(&dir))?;
        match fs::create_dir(&dir) {
            Err(e) if e.kind() == ErrorKind::AlreadyExists => return Err(exists(rel)),
            made => made?,
        }
        disk::sync_folder(parent(&dir));
        Ok(())
    }

    /// Deletes an empty folder.
    pub fn remove_dir(&self, rel: &str) -> Result<()> {
        let dir = self.resolve(rel)?;
        match fs::remove_dir(&dir) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Err(gone(rel)),
            Err(e) if matches!(e.kind(), ErrorKind::DirectoryNotEmpty | ErrorKind::AlreadyExists) => {
                return Err(Error::new(Code::Failed, format!("“{}” isn’t empty.", last_part(rel))));
            }
            removed => removed?,
        }
        disk::sync_folder(parent(&dir));
        Ok(())
    }
}

/// Deletes a temp file a crash left mid-save; a save under way keeps its own, which is never this old.
fn sweep(file: &Path) {
    let Ok(info) = fs::symlink_metadata(file) else { return };
    let age = info.modified().ok().and_then(|at| at.elapsed().ok());
    if info.is_file()
        && age.is_some_and(|age| age >= STALE_TEMP)
        && let Err(e) = fs::remove_file(file)
    {
        eprintln!("Couldn’t delete {}: {e}", file.display());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{TempDir, temp_dir};
    use std::time::SystemTime;

    fn store() -> (TempDir, FolderStore) {
        let temp = temp_dir();
        let store = FolderStore::new(temp.path().to_path_buf());
        (temp, store)
    }

    fn refusal<T: std::fmt::Debug>(result: Result<T>) -> (Code, String) {
        let e = result.unwrap_err();
        (e.code, e.message)
    }

    const ANY: WriteOptions = WriteOptions { expected: None, create: false };
    const NEW: WriteOptions = WriteOptions { expected: None, create: true };

    fn expecting(version: &str) -> WriteOptions<'_> {
        WriteOptions { expected: Some(version), create: false }
    }

    #[test]
    fn refuses_paths_that_leave_the_folder() {
        let (_temp, store) = store();
        for bad in ["../x", "a/../../x", "/etc/x", "a\\b", "./a"] {
            let said = format!("“{bad}” isn’t in the memo folder.");
            assert_eq!(refusal(store.read(bad)), (Code::Outside, said.clone()), "{bad}");
            assert_eq!(refusal(store.write(bad, b"", ANY)), (Code::Outside, said));
        }
        assert_eq!(store.resolve("a//b/").unwrap(), store.root.join("a").join("b"));
        assert_eq!(store.resolve("").unwrap(), store.root);
    }

    #[test]
    fn lists_memos_and_folders_but_not_its_own_files() {
        let (temp, store) = store();
        temp.file("Ideas/a.webm", "1234");
        temp.file("b.webm", "12");
        temp.file("Ideas/.b.webm.lock", "");
        let fresh = temp.file("Ideas/.b.webm.0123456789ab.tmp", "");
        let old = temp.file("Ideas/.b.webm.ba9876543210.tmp", "");
        let opened = fs::File::options().write(true).open(&old).unwrap();
        opened.set_modified(SystemTime::now() - Duration::from_secs(3601)).unwrap();
        let mut found = store.list("").unwrap();
        found.sort_by(|a, b| a.name.cmp(&b.name));
        let seen: Vec<_> = found.iter().map(|e| (e.path.as_str(), e.kind, e.size)).collect();
        assert_eq!(seen, [("Ideas", "dir", 0), ("b.webm", "file", 2)]);
        let inside = store.list("Ideas").unwrap();
        assert_eq!(inside.len(), 1);
        assert_eq!((inside[0].path.as_str(), inside[0].name.as_str()), ("Ideas/a.webm", "a.webm"));
        assert!(inside[0].modified > 1.6e12);
        assert!(fresh.exists() && !old.exists());
        assert_eq!(store.list("None").unwrap(), []);
    }

    #[test]
    fn a_missing_folder_is_never_made_or_shown_empty() {
        let temp = temp_dir();
        let store = FolderStore::new(temp.path().join("Memos"));
        let said =
            (Code::Missing, "The memo folder “Memos” isn’t there. Is its drive connected?".to_string());
        assert_eq!(refusal(store.list("")), said);
        assert_eq!(refusal(store.write("a", b"", ANY)), said);
        assert_eq!(refusal(store.make_dir("a")), said);
        assert_eq!(refusal(store.rename("a", "b")), said);
        assert!(!store.root.exists());
    }

    #[test]
    fn writes_check_the_version() {
        let (temp, store) = store();
        let one = store.write("Ideas/a.json", b"one", NEW).unwrap();
        assert_eq!(store.read("Ideas/a.json").unwrap(), (b"one".to_vec(), one.clone()));
        let taken = (Code::Exists, "“a.json” already exists.".to_string());
        assert_eq!(refusal(store.write("Ideas/a.json", b"x", NEW)), taken);
        let two = store.write("Ideas/a.json", b"two", expecting(&one)).unwrap();
        let changed = (Code::Changed, "“a.json” changed since it was read.".to_string());
        assert_eq!(refusal(store.write("Ideas/a.json", b"x", expecting(&one))), changed);
        fs::remove_dir_all(temp.path().join("Ideas")).unwrap();
        let deleted = (Code::Deleted, "“a.json” was deleted since it was read.".to_string());
        assert_eq!(refusal(store.write("Ideas/a.json", b"x", expecting(&two))), deleted);
        assert!(!temp.path().join("Ideas").exists());
        store.write("Ideas/b.json", b"", ANY).unwrap();
        assert_eq!(refusal(store.write("Ideas/a.json", b"x", expecting(&two))), deleted);
        assert_eq!(temp.names("Ideas"), ["b.json"]);
    }

    #[test]
    fn renames_never_replace_a_file() {
        let (temp, store) = store();
        temp.file("a.webm", "a");
        temp.file("b.webm", "b");
        assert_eq!(refusal(store.rename("a.webm", "b.webm")).1, "“b.webm” already exists.");
        assert_eq!(refusal(store.rename("c.webm", "d.webm")).0, Code::NotFound);
        store.rename("a.webm", "a.webm").unwrap();
        store.rename("a.webm", "New/c.webm").unwrap();
        assert_eq!(temp.names("New"), ["c.webm"]);
        assert_eq!(temp.names(""), ["New", "b.webm"]);
    }

    #[test]
    fn removes_files_and_empty_folders_only() {
        let (temp, store) = store();
        temp.file("Ideas/a.webm", "a");
        assert_eq!(refusal(store.remove_dir("Ideas")), (Code::Failed, "“Ideas” isn’t empty.".into()));
        store.remove("Ideas/a.webm").unwrap();
        let gone = (Code::NotFound, "“a.webm” isn’t in the folder any more.".to_string());
        assert_eq!(refusal(store.remove("Ideas/a.webm")), gone);
        assert_eq!(refusal(store.read("Ideas/a.webm")), gone);
        assert_eq!(refusal(store.make_dir("Ideas")).0, Code::Exists);
        store.remove_dir("Ideas").unwrap();
        assert_eq!(refusal(store.remove_dir("Ideas")).0, Code::NotFound);
        store.make_dir("New/Inner").unwrap();
        assert_eq!(temp.names("New"), ["Inner"]);
    }

    /// Both sides write the same file at once, each from what it last read: every write that succeeds builds on the
    /// one before it.
    #[test]
    fn writes_at_the_same_time_never_lose_one() {
        let (_temp, store) = store();
        store.write("n", b"0", NEW).unwrap();
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    let mut left = 25;
                    while left > 0 {
                        let (bytes, version) = store.read("n").unwrap();
                        let n: u32 = String::from_utf8(bytes).unwrap().parse().unwrap();
                        match store.write("n", (n + 1).to_string().as_bytes(), expecting(&version)) {
                            Ok(_) => left -= 1,
                            Err(e) => assert_eq!(e.code, Code::Changed),
                        }
                    }
                });
            }
        });
        assert_eq!(store.read("n").unwrap().0, b"100");
    }
}
