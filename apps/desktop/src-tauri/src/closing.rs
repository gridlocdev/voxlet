//! Closing the window (PRD §5.4). The page is asked first; it answers `hold` while it saves a recording, `close` when
//! nothing recorded is left unsaved, or `stay` when a save failed and the user should decide. A page that doesn't answer
//! in time is closed anyway, but a page that said `hold` is waited for.

use serde::Deserialize;
// Only macOS tells the app when the page's process ends (`page_died` in main.rs).
#[cfg(any(target_os = "macos", test))]
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Answer {
    Hold,
    Close,
    Stay,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum State {
    #[default]
    Open,
    Asked,
    Held,
    Closing,
}

/// What to do next.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Act {
    Nothing,
    /// Ask the page whether the window may close, and call `timed_out` if it doesn't answer in time.
    Ask,
    /// Close the window for good.
    Close,
    /// The page kept the window open, so a quit in progress stops too.
    CancelQuit,
}

/// One window's way out.
#[derive(Debug, Default)]
pub struct CloseHandshake {
    state: State,
    /// Counts the questions, so a late timer never answers for a newer one.
    asked: u32,
}

impl CloseHandshake {
    /// The window is to close.
    pub fn close(&mut self) -> Act {
        match self.state {
            State::Open => {
                self.state = State::Asked;
                self.asked += 1;
                Act::Ask
            }
            State::Closing => Act::Close,
            State::Asked | State::Held => Act::Nothing,
        }
    }

    /// Which question is being asked now.
    pub fn question(&self) -> u32 {
        self.asked
    }

    pub fn answer(&mut self, answer: Answer) -> Act {
        if !self.waiting() {
            return Act::Nothing;
        }
        match answer {
            Answer::Close => self.close_now(),
            Answer::Hold => {
                self.state = State::Held;
                Act::Nothing
            }
            Answer::Stay => {
                self.state = State::Open;
                Act::CancelQuit
            }
        }
    }

    /// The page didn't answer `question` in time.
    pub fn timed_out(&mut self, question: u32) -> Act {
        if self.state == State::Asked && self.asked == question { self.close_now() } else { Act::Nothing }
    }

    /// The page's process ended: nothing is left to wait for while closing or quitting. `Nothing` means that the page
    /// should load again.
    #[cfg(any(target_os = "macos", test))]
    pub fn page_gone(&mut self, quitting: bool) -> Act {
        if self.waiting() || quitting { self.close_now() } else { Act::Nothing }
    }

    fn waiting(&self) -> bool {
        matches!(self.state, State::Asked | State::Held)
    }

    fn close_now(&mut self) -> Act {
        self.state = State::Closing;
        Act::Close
    }
}

/// At most this many loads after the page's process ended within `CRASH_WINDOW`; past that the page stays down.
#[cfg(any(target_os = "macos", test))]
const CRASH_RELOADS: usize = 3;
#[cfg(any(target_os = "macos", test))]
const CRASH_WINDOW: Duration = Duration::from_secs(60);

/// Whether to load a page whose process ended at `now` again, given when it did before. Notes this time.
#[cfg(any(target_os = "macos", test))]
pub fn reload_after_crash(crashes: &mut Vec<Instant>, now: Instant) -> bool {
    crashes.retain(|before| now.duration_since(*before) < CRASH_WINDOW);
    let again = crashes.len() < CRASH_RELOADS;
    if again {
        crashes.push(now);
    }
    again
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked() -> CloseHandshake {
        let mut closing = CloseHandshake::default();
        assert_eq!(closing.close(), Act::Ask);
        closing
    }

    #[test]
    fn asks_once_and_closes_when_the_page_agrees() {
        let mut closing = asked();
        assert_eq!(closing.close(), Act::Nothing);
        assert_eq!(closing.answer(Answer::Close), Act::Close);
        assert_eq!(closing.close(), Act::Close);
        assert_eq!(closing.answer(Answer::Stay), Act::Nothing);
    }

    #[test]
    fn closes_a_page_that_never_answers_but_waits_for_one_that_is_saving() {
        let mut closing = asked();
        assert_eq!(closing.timed_out(closing.question()), Act::Close);
        let mut closing = asked();
        assert_eq!(closing.answer(Answer::Hold), Act::Nothing);
        assert_eq!(closing.timed_out(closing.question()), Act::Nothing);
        assert_eq!(closing.answer(Answer::Close), Act::Close);
    }

    #[test]
    fn a_page_that_stays_keeps_the_window_and_stops_the_quit() {
        let mut closing = asked();
        closing.answer(Answer::Hold);
        let first = closing.question();
        assert_eq!(closing.answer(Answer::Stay), Act::CancelQuit);
        assert_eq!(closing.close(), Act::Ask);
        // The timer of the first question has nothing to say about the second.
        assert_eq!(closing.timed_out(first), Act::Nothing);
        assert_eq!(closing.timed_out(closing.question()), Act::Close);
    }

    #[test]
    fn an_answer_nobody_asked_for_does_nothing() {
        let mut closing = CloseHandshake::default();
        for answer in [Answer::Close, Answer::Hold, Answer::Stay] {
            assert_eq!(closing.answer(answer), Act::Nothing);
        }
        assert_eq!(closing.close(), Act::Ask);
    }

    #[test]
    fn a_page_that_died_is_closed_only_on_the_way_out() {
        assert_eq!(CloseHandshake::default().page_gone(false), Act::Nothing);
        assert_eq!(CloseHandshake::default().page_gone(true), Act::Close);
        assert_eq!(asked().page_gone(false), Act::Close);
        let mut held = asked();
        held.answer(Answer::Hold);
        assert_eq!(held.page_gone(false), Act::Close);
    }

    #[test]
    fn a_page_that_keeps_dying_stays_down() {
        let start = Instant::now();
        let mut crashes = Vec::new();
        let mut dies = |after| reload_after_crash(&mut crashes, start + Duration::from_secs(after));
        assert!(dies(0) && dies(10) && dies(20));
        assert!(!dies(30));
        assert!(dies(61));
    }
}
