//! Where the window opens (PRD §12): the size and place it had when it last closed, kept on a screen that is
//! still there. All sizes are in logical pixels, as the Electron versions saved them.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedWindow {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
    /// The page's zoom (View > Zoom In), 1 for actual size. The Electron versions kept it somewhere else.
    #[serde(default)]
    pub zoom: Option<f64>,
}

impl SavedWindow {
    pub fn rect(&self) -> Rect {
        Rect { x: self.x, y: self.y, width: self.width, height: self.height }
    }
}

/// The saved window, or None when the file doesn't hold one.
pub fn parse_saved_window(raw: serde_json::Value) -> Option<SavedWindow> {
    let saved: SavedWindow = serde_json::from_value(raw).ok()?;
    (saved.width > 0.0 && saved.height > 0.0).then_some(saved)
}

fn overlap(a: Rect, b: Rect) -> f64 {
    let w = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let h = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if w > 0.0 && h > 0.0 { w * h } else { 0.0 }
}

/// `value` moved into `low`–`high`; `low` wins when there is no room.
fn within(value: f64, low: f64, high: f64) -> f64 {
    value.min(high).max(low)
}

/// A saved length that fits in `room`, and is at least `min` if that fits.
fn fitted(saved: f64, min: f64, room: f64) -> f64 {
    within(saved, min.min(room), room)
}

/// Where to open the window. The saved bounds go on the screen they overlap most, shrunk to fit its usable area
/// and moved fully onto it; bounds on no screen any more (a display unplugged) open centred in `fallback`, at the
/// saved size as far as it fits. Nothing saved: `fallback`.
pub fn place_window(saved: Option<Rect>, areas: &[Rect], fallback: Rect, min: (f64, f64)) -> Rect {
    let Some(saved) = saved else { return fallback };
    let best = areas.iter().copied().max_by(|a, b| overlap(saved, *a).total_cmp(&overlap(saved, *b)));
    let screen = best.filter(|area| overlap(saved, *area) > 0.0);
    let area = screen.unwrap_or(fallback);
    let (width, height) = (fitted(saved.width, min.0, area.width), fitted(saved.height, min.1, area.height));
    let (x, y) = if screen.is_some() {
        (
            within(saved.x, area.x, area.x + area.width - width),
            within(saved.y, area.y, area.y + area.height - height),
        )
    } else {
        (area.x + ((area.width - width) / 2.0).round(), area.y + ((area.height - height) / 2.0).round())
    };
    Rect { x, y, width, height }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const MIN: (f64, f64) = (560.0, 400.0);
    const MAIN: Rect = rect(0.0, 25.0, 1440.0, 875.0);
    const RIGHT: Rect = rect(1440.0, 0.0, 1920.0, 1080.0);

    const fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn reads_what_the_electron_versions_saved_and_refuses_anything_else() {
        let old = json!({ "x": 10, "y": -20, "width": 900, "height": 620, "maximized": true });
        let saved = parse_saved_window(old).unwrap();
        assert_eq!(saved.rect(), rect(10.0, -20.0, 900.0, 620.0));
        assert_eq!((saved.maximized, saved.zoom), (true, None));
        for bad in [
            json!({ "x": 1, "y": 2, "width": 0, "height": 200 }),
            json!({ "x": "1", "y": 2, "width": 3, "height": 4 }),
            json!("nope"),
        ] {
            assert!(parse_saved_window(bad).is_none());
        }
    }

    #[test]
    fn opens_where_it_was() {
        for saved in [rect(100.0, 80.0, 900.0, 700.0), rect(1600.0, 100.0, 1000.0, 800.0)] {
            assert_eq!(place_window(Some(saved), &[MAIN, RIGHT], MAIN, MIN), saved);
        }
        assert_eq!(place_window(None, &[MAIN], RIGHT, MIN), RIGHT);
    }

    #[test]
    fn a_window_off_the_edge_moves_back_on_and_one_too_big_shrinks() {
        let odd = rect(1200.0, -50.0, 900.0, 2000.0);
        assert_eq!(place_window(Some(odd), &[MAIN], MAIN, MIN), rect(540.0, 25.0, 900.0, 875.0));
        let small = rect(0.0, 0.0, 400.0, 300.0);
        let tiny = rect(10.0, 10.0, 100.0, 100.0);
        assert_eq!(place_window(Some(tiny), &[small], small, MIN), small);
    }

    #[test]
    fn a_window_whose_screen_is_gone_opens_in_the_middle_of_the_main_one() {
        let saved = rect(2000.0, 200.0, 1000.0, 700.0);
        assert_eq!(place_window(Some(saved), &[MAIN], MAIN, MIN), rect(220.0, 113.0, 1000.0, 700.0));
    }
}
