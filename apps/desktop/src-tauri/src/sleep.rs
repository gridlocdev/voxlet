//! Telling the page that the computer sleeps (PRD §5.4).

/// Calls `slept` when the computer is about to sleep.
#[cfg(target_os = "macos")]
pub fn watch(slept: impl Fn() + Send + 'static) {
    crate::mac::before_sleep(slept);
}

/// Calls `slept` when the computer has slept: a clock that jumps says so. The page then stops its recording and keeps
/// what was captured before.
#[cfg(not(target_os = "macos"))]
pub fn watch(slept: impl Fn() + Send + 'static) {
    use std::time::{Duration, SystemTime};
    const LOOK: Duration = Duration::from_secs(1);
    const JUMP: Duration = Duration::from_secs(30);
    std::thread::spawn(move || {
        loop {
            let before = SystemTime::now();
            std::thread::sleep(LOOK);
            if before.elapsed().is_ok_and(|passed| passed > LOOK + JUMP) {
                slept();
            }
        }
    });
}
