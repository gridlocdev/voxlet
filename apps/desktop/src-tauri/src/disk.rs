//! Reading and writing files on disk (PRD §3.4), by the same rules as `packages/node-files`, which the NAS server and
//! the CLI use: one memo folder may be open in all three at once. Change a rule in both.

use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Why a call on the memo folder was refused (`FolderErrorCode` in `packages/node-files`), or `Failed`.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Code {
    Changed,
    Deleted,
    Exists,
    NotFound,
    Outside,
    Missing,
    Busy,
    Failed,
}

#[derive(Debug)]
pub struct Error {
    pub code: Code,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Self::new(Code::Failed, e.to_string())
    }
}

/// A missing file or folder as None; any other error stays one.
pub fn found<T>(read: io::Result<T>) -> io::Result<Option<T>> {
    match read {
        Ok(value) => Ok(Some(value)),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(None),
        Err(e) => Err(e),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The SHA-256 of some bytes, in hex: a file's version (PRD §3.5).
pub fn version_of(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// Reads a JSON file; None when it is missing or damaged, so the app starts with its defaults.
pub fn read_json(file: &Path) -> Option<serde_json::Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

pub fn write_json(file: &Path, value: &impl serde::Serialize) -> io::Result<()> {
    let mut text = serde_json::to_string(value)?;
    text.push('\n');
    write_atomic(file, text.as_bytes())
}

pub fn base_name(path: &Path) -> String {
    path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned()
}

/// A name's middle, when it starts with a dot and ends with `end`.
fn hidden<'a>(name: &'a str, end: &str) -> Option<&'a str> {
    name.strip_prefix('.')?.strip_suffix(end).filter(|middle| !middle.is_empty())
}

/// Our own temp files, `.<name>.<12 hex>.tmp`: never listed, and left by a crash at worst.
pub fn is_temp(name: &str) -> bool {
    hidden(name, ".tmp").and_then(|middle| middle.rsplit_once('.')).is_some_and(|(name, id)| {
        !name.is_empty() && id.len() == 12 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// `.<name>.lock`: never listed.
pub fn is_lock(name: &str) -> bool {
    hidden(name, ".lock").is_some()
}

/// A short name nothing else has, for temporary files and folders.
pub fn unique() -> String {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let seed = format!("{}-{}-{now}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
    version_of(seed.as_bytes())[..12].into()
}

/// The file a path really names: a symlink's target, so saving replaces the target and keeps the link.
pub fn real_file(file: &Path) -> io::Result<PathBuf> {
    Ok(found(fs::canonicalize(file))?.unwrap_or_else(|| file.to_path_buf()))
}

/// Writes a file that isn't there yet, and flushes it to the disk.
fn write_new(file: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut handle = OpenOptions::new().write(true).create_new(true).open(file)?;
    handle.write_all(bytes)?;
    handle.sync_all()
}

/// Renames a file. Windows refuses while another program (a virus scanner, a sync client) has it open: try again.
pub fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let mut wait = Duration::from_millis(20);
    loop {
        match fs::rename(from, to) {
            Err(e)
                if cfg!(windows)
                    && matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy)
                    && wait < Duration::from_millis(2000) =>
            {
                std::thread::sleep(wait);
                wait *= 2;
            }
            result => return result,
        }
    }
}

/// Whether an error from making a hard link means that the file system can't, not that the name is taken.
fn cannot_link(e: &io::Error) -> bool {
    #[cfg(unix)]
    const CODES: [i32; 6] =
        [libc::EPERM, libc::ENOTSUP, libc::EOPNOTSUPP, libc::ENOSYS, libc::EXDEV, libc::EMLINK];
    // ERROR_INVALID_FUNCTION and ERROR_NOT_SUPPORTED.
    #[cfg(not(unix))]
    const CODES: [i32; 2] = [1, 50];
    e.raw_os_error().is_some_and(|code| CODES.contains(&code))
}

/// A new file's name, given to the finished temp file only if nothing has that name: never over another file.
fn place_new(temp: &Path, target: &Path) -> io::Result<()> {
    match fs::hard_link(temp, target) {
        Ok(()) => found(fs::remove_file(temp)).map(|_| ()),
        // No hard links here (FAT, some network shares): check, then rename, which a program racing us could beat.
        Err(e) if cannot_link(&e) => {
            if fs::symlink_metadata(target).is_ok() {
                return Err(ErrorKind::AlreadyExists.into());
            }
            rename(temp, target)
        }
        Err(e) => Err(e),
    }
}

/// Writes `bytes` to `file` so that a crash never leaves half of them: to a temporary file beside it, flushed, then
/// renamed over it. Makes the folder if needed. A symlinked file keeps its link.
pub fn write_atomic(file: &Path, bytes: &[u8]) -> io::Result<()> {
    write_by(file, bytes, rename)
}

/// The same for a file that must be new: one that has the name by then, whatever made it, is left alone, and the write
/// fails with `AlreadyExists`.
pub fn write_atomic_new(file: &Path, bytes: &[u8]) -> io::Result<()> {
    write_by(file, bytes, place_new)
}

fn write_by(file: &Path, bytes: &[u8], place: impl Fn(&Path, &Path) -> io::Result<()>) -> io::Result<()> {
    let target = real_file(file)?;
    let folder = target.parent().ok_or(ErrorKind::InvalidInput)?;
    fs::create_dir_all(folder)?;
    let temp = folder.join(format!(".{}.{}.tmp", base_name(&target), unique()));
    let written = write_new(&temp, bytes).and_then(|()| place(&temp, &target));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        return written;
    }
    sync_folder(folder);
    Ok(())
}

/// Flushes a folder, so a change in it survives a crash. It runs after the change has happened, so a failure is only
/// logged: reported as one, the caller would do it again. Windows can't flush folders, nor can some file systems
/// (network shares, FAT), which isn't worth a word.
pub fn sync_folder(folder: &Path) {
    if cfg!(windows) {
        return;
    }
    let flushed = File::open(folder).and_then(|handle| handle.sync_all());
    if let Err(e) = flushed
        && !matches!(
            e.kind(),
            ErrorKind::InvalidInput
                | ErrorKind::Unsupported
                | ErrorKind::IsADirectory
                | ErrorKind::PermissionDenied
        )
        && e.raw_os_error() != Some(9)
    {
        eprintln!("Couldn’t flush the folder {}: {e}", folder.display());
    }
}

/// A lock older than this was left by a process that died, and is taken over. Its holder touches it more often.
const LOCK_STALE: Duration = Duration::from_secs(10);
/// How long a save waits for another's lock.
const LOCK_WAIT: Duration = Duration::from_secs(12);

/// `.<name>.lock` beside `file`.
pub fn lock_path(file: &Path) -> PathBuf {
    file.with_file_name(format!(".{}.lock", base_name(file)))
}

/// Runs `work` holding the lock file for `file`, so the app, the server and the CLI never check and write one file at
/// once. The folder must exist.
pub fn with_lock<T>(file: &Path, work: impl FnOnce() -> Result<T>) -> Result<T> {
    let lock = lock_path(file);
    take(&lock, file)?;
    // Kept fresh while held, so a long save (a large file on a slow share) never looks left behind.
    let (done, held) = channel::<()>();
    let result = std::thread::scope(|scope| {
        let lock = &lock;
        scope.spawn(move || {
            while held.recv_timeout(LOCK_STALE / 4) == Err(RecvTimeoutError::Timeout) {
                let touched =
                    File::options().write(true).open(lock).and_then(|l| l.set_modified(SystemTime::now()));
                if let Err(e) = touched {
                    eprintln!("Couldn’t keep {} fresh: {e}", lock.display());
                }
            }
        });
        let result = work();
        drop(done);
        result
    });
    found(fs::remove_file(&lock))?;
    result
}

fn make_lock(lock: &Path) -> io::Result<()> {
    let mut handle = OpenOptions::new().write(true).create_new(true).open(lock)?;
    let noted = writeln!(handle, "{}", std::process::id());
    if noted.is_err() {
        // Not a lock anyone holds: left, it would block every save for 10 s.
        let _ = fs::remove_file(lock);
    }
    noted
}

fn take(lock: &Path, file: &Path) -> Result<()> {
    let started = Instant::now();
    let mut wait = Duration::from_millis(5);
    loop {
        match make_lock(lock) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() != ErrorKind::AlreadyExists => return Err(e.into()),
            Err(_) => {}
        }
        if let Some(stale) = stale(lock) {
            remove_stale(lock, stale)?;
            continue;
        }
        if started.elapsed() > LOCK_WAIT {
            let name = base_name(file);
            return Err(Error::new(Code::Busy, format!("“{name}” is being saved by another program.")));
        }
        std::thread::sleep(wait);
        wait = (wait * 2).min(Duration::from_millis(100));
    }
}

/// What tells one lock file from the next with its name: the time it was last touched, and its inode where there is
/// one. None when it is gone or still fresh.
fn stale(lock: &Path) -> Option<(SystemTime, u64)> {
    let seen = fs::metadata(lock).ok()?;
    let touched = seen.modified().ok()?;
    #[cfg(unix)]
    let inode = std::os::unix::fs::MetadataExt::ino(&seen);
    #[cfg(not(unix))]
    let inode = 0;
    touched.elapsed().is_ok_and(|age| age > LOCK_STALE).then_some((touched, inode))
}

/// Removes the stale lock that was seen, but never a fresh one another save made after taking it over. Takeovers go one
/// at a time behind `.<name>.takeover.lock`: under it the lock is looked at again and removed only if it is still the
/// stale one.
fn remove_stale(lock: &Path, seen: (SystemTime, u64)) -> Result<()> {
    let guard = lock.with_extension("takeover.lock");
    match OpenOptions::new().write(true).create_new(true).open(&guard) {
        Ok(_) => {
            let removed =
                if stale(lock) == Some(seen) { found(fs::remove_file(lock)).map(|_| ()) } else { Ok(()) };
            found(fs::remove_file(&guard))?;
            Ok(removed?)
        }
        // Another save is taking it over. A guard left by one that died blocks no one for long.
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            if stale(&guard).is_some() {
                found(fs::remove_file(&guard))?;
            }
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::temp_dir;

    #[test]
    fn a_write_replaces_the_file_and_leaves_nothing_beside_it() {
        let temp = temp_dir();
        let file = temp.path().join("new/file.txt");
        write_atomic(&file, b"one").unwrap();
        write_atomic(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        assert_eq!(temp.names("new"), ["file.txt"]);
    }

    #[test]
    fn a_new_file_never_replaces_one_that_is_there() {
        let temp = temp_dir();
        let file = temp.path().join("a.txt");
        write_atomic_new(&file, b"one").unwrap();
        assert_eq!(write_atomic_new(&file, b"two").unwrap_err().kind(), ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&file).unwrap(), b"one");
        assert_eq!(temp.names(""), ["a.txt"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_file_keeps_its_link() {
        let temp = temp_dir();
        let real = temp.file("real/a.txt", "one");
        let link = temp.path().join("a.txt");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_atomic(&link, b"two").unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read(&real).unwrap(), b"two");
    }

    #[test]
    fn a_version_is_the_hash_the_server_and_the_cli_use() {
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(version_of(b"abc"), abc);
    }

    #[test]
    fn knows_its_own_hidden_files() {
        assert!(is_temp(".a.webm.0123456789ab.tmp"));
        for other in [".a.webm.0123456789AB.tmp", "a.0123456789ab.tmp", ".0123456789ab.tmp", ".a.0123.tmp"] {
            assert!(!is_temp(other), "{other}");
        }
        assert!(is_lock(".a.webm.lock") && is_lock(".a.webm.takeover.lock"));
        assert!(!is_lock(".lock") && !is_lock("a.lock"));
    }

    #[test]
    fn a_lock_is_waited_for_and_goes_when_the_work_is_done_or_fails() {
        let temp = temp_dir();
        let file = temp.file("a.txt", "");
        fs::write(lock_path(&file), "1\n").unwrap();
        let lock = lock_path(&file);
        let other = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            fs::remove_file(lock).unwrap();
        });
        let started = Instant::now();
        with_lock(&file, || Ok(())).unwrap();
        assert!(started.elapsed() >= Duration::from_millis(90));
        other.join().unwrap();
        assert!(with_lock(&file, || Err::<(), _>(Error::new(Code::Changed, "x"))).is_err());
        assert_eq!(temp.names(""), ["a.txt"]);
    }

    #[test]
    fn a_held_lock_is_kept_fresh() {
        let temp = temp_dir();
        let file = temp.file("a.txt", "");
        let age = || fs::metadata(lock_path(&file)).unwrap().modified().unwrap();
        with_lock(&file, || {
            let first = age();
            std::thread::sleep(LOCK_STALE / 4 + Duration::from_millis(500));
            assert!(age() > first);
            Ok(())
        })
        .unwrap();
        assert_eq!(temp.names(""), ["a.txt"]);
    }

    #[test]
    fn a_lock_left_by_a_process_that_died_is_taken_over() {
        let temp = temp_dir();
        let file = temp.file("a.txt", "");
        let old = SystemTime::now() - Duration::from_secs(11);
        for left in [lock_path(&file), lock_path(&file).with_extension("takeover.lock")] {
            File::create(left).unwrap().set_modified(old).unwrap();
        }
        let started = Instant::now();
        with_lock(&file, || Ok(())).unwrap();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert_eq!(temp.names(""), ["a.txt"]);
    }

    #[test]
    fn a_fresh_lock_made_during_a_takeover_stays() {
        let temp = temp_dir();
        let file = temp.file("a.txt", "");
        let lock = lock_path(&file);
        File::create(&lock).unwrap().set_modified(SystemTime::now() - Duration::from_secs(11)).unwrap();
        let seen = stale(&lock).unwrap();
        fs::remove_file(&lock).unwrap();
        fs::write(&lock, "2\n").unwrap();
        remove_stale(&lock, seen).unwrap();
        assert_eq!(temp.names(""), [".a.txt.lock", "a.txt"]);
    }
}
