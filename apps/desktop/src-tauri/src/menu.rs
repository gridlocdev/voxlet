//! The menu bar (PRD §17): the page's menus, from its command catalog, inside the platform's standard ones.

use serde_json::Value;
use tauri::menu::{
    AboutMetadata, CheckMenuItem, CheckMenuItemBuilder, IsMenuItem, Menu, MenuItemBuilder,
    PredefinedMenuItem, SubmenuBuilder,
};
use tauri::{AppHandle, Wry};

/// Items the app handles itself rather than sending to the page. No command of the page starts with `app:`.
pub const QUIT: &str = "app:quit";
pub const ZOOM_RESET: &str = "app:zoom-reset";
pub const ZOOM_IN: &str = "app:zoom-in";
pub const ZOOM_OUT: &str = "app:zoom-out";
pub const FULL_SCREEN: &str = "app:full-screen";
pub const MAXIMIZE: &str = "app:maximize";
pub const DEV_TOOLS: &str = "app:dev-tools";
pub const MINIMIZE: &str = "app:minimize";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Role {
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    About,
    Services,
    Hide,
    HideOthers,
    ShowAll,
    Minimize,
    Zoom,
    BringAllToFront,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    Separator,
    Role(Role),
    Command { id: String, label: String, accelerator: Option<String>, enabled: bool, checked: Option<bool> },
    Menu { label: String, items: Vec<Item> },
}

fn own(id: &str, label: &str, accelerator: Option<&str>) -> Item {
    Item::Command {
        id: id.into(),
        label: label.into(),
        accelerator: accelerator.map(Into::into),
        enabled: true,
        checked: None,
    }
}

/// The only roles the page may ask for, the Edit menu's, so text fields get real clipboard events.
fn page_role(name: &str) -> Option<Role> {
    Some(match name {
        "undo" => Role::Undo,
        "redo" => Role::Redo,
        "cut" => Role::Cut,
        "copy" => Role::Copy,
        "paste" => Role::Paste,
        "selectAll" => Role::SelectAll,
        _ => return None,
    })
}

/// The page writes accelerators with Electron's key names; two of them are called something else here.
fn accelerator(page: &str) -> String {
    match page.rsplit_once('+') {
        Some((modifiers, "Return")) => format!("{modifiers}+Enter"),
        Some((modifiers, "Plus")) => format!("{modifiers}+="),
        _ => page.into(),
    }
}

/// One item of the page's menus. Anything that isn't well formed is left out.
fn page_item(item: &Value) -> Option<Item> {
    if item["type"] == "separator" {
        return Some(Item::Separator);
    }
    if let Some(role) = item.get("role") {
        return page_role(role.as_str()?).map(Item::Role);
    }
    let label = item["label"].as_str()?.to_string();
    if let Some(items) = item.get("submenu") {
        return Some(Item::Menu { label, items: page_items(items.as_array()?) });
    }
    let id = item["command"].as_str().filter(|id| !id.starts_with("app:"))?.to_string();
    Some(Item::Command {
        id,
        label,
        accelerator: item["accelerator"].as_str().map(accelerator),
        enabled: item["enabled"] != false,
        checked: (item["type"] == "checkbox").then(|| item["checked"] == true),
    })
}

pub fn page_items(items: &[Value]) -> Vec<Item> {
    items.iter().filter_map(page_item).collect()
}

/// The page's Settings item. On macOS it moves from File to the app menu, where Mac apps keep it.
const SETTINGS: &str = "Settings…";

/// Takes the Settings item out of `items`, with a separator it leaves at either end.
fn take_settings(items: &mut Vec<Item>) -> Option<Item> {
    let at = items.iter().position(|i| matches!(i, Item::Command { label, .. } if label == SETTINGS))?;
    let settings = items.remove(at);
    while items.first() == Some(&Item::Separator) {
        items.remove(0);
    }
    while items.last() == Some(&Item::Separator) {
        items.pop();
    }
    Some(settings)
}

/// The platform's standard menus around the page's: the app menu on macOS (with Settings and Quit), Quit at the end of
/// File elsewhere, a View block with zoom and full screen, and a Window menu before Help.
pub fn with_standard_menus(mut menus: Vec<Item>, mac: bool, dev_tools: bool) -> Vec<Item> {
    use Item::{Role as R, Separator};
    let mut settings = None;
    for menu in &mut menus {
        let Item::Menu { label, items } = menu else { continue };
        match label.as_str() {
            "File" if mac => settings = take_settings(items),
            "File" => {
                // As Windows programs do: Exit, and no key of its own.
                let quit =
                    if cfg!(windows) { own(QUIT, "Exit", None) } else { own(QUIT, "Quit", Some("Ctrl+Q")) };
                items.extend([Separator, quit]);
            }
            "View" => {
                items.extend([
                    Separator,
                    own(ZOOM_RESET, "Actual Size", Some("CmdOrCtrl+0")),
                    own(ZOOM_IN, "Zoom In", Some("CmdOrCtrl+=")),
                    own(ZOOM_OUT, "Zoom Out", Some("CmdOrCtrl+-")),
                    Separator,
                    own(FULL_SCREEN, "Toggle Full Screen", Some(if mac { "Ctrl+Cmd+F" } else { "F11" })),
                ]);
                if dev_tools {
                    let keys = if mac { "Alt+Cmd+I" } else { "Ctrl+Shift+I" };
                    items.push(own(DEV_TOOLS, "Toggle Developer Tools", Some(keys)));
                }
            }
            _ => {}
        }
    }
    let window = if mac {
        vec![R(Role::Minimize), R(Role::Zoom), Separator, R(Role::BringAllToFront)]
    } else {
        vec![own(MINIMIZE, "Minimize", Some("Ctrl+M")), own(MAXIMIZE, "Zoom", None)]
    };
    let help = menus.iter().position(|m| matches!(m, Item::Menu { label, .. } if label == "Help"));
    menus.insert(help.unwrap_or(menus.len()), Item::Menu { label: "Window".into(), items: window });
    if mac {
        let mut items = vec![R(Role::About), Separator];
        items.extend(settings.into_iter().flat_map(|settings| [settings, Separator]));
        items.extend([
            R(Role::Services),
            Separator,
            R(Role::Hide),
            R(Role::HideOthers),
            R(Role::ShowAll),
            Separator,
            own(QUIT, "Quit Voxlet", Some("CmdOrCtrl+Q")),
        ]);
        menus.insert(0, Item::Menu { label: "Voxlet".into(), items });
    }
    // A menu left empty (File on macOS once Settings moves out) isn't shown.
    menus.retain(|menu| !matches!(menu, Item::Menu { items, .. } if items.is_empty()));
    menus
}

/// A label as the system's menus want it, where a single `&` marks the next letter as the key to press.
fn escaped(label: &str) -> String {
    label.replace('&', "&&")
}

fn build_role(app: &AppHandle, role: Role) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    let about = AboutMetadata {
        name: Some("Voxlet".into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    Ok(Box::new(match role {
        Role::Undo => PredefinedMenuItem::undo(app, None)?,
        Role::Redo => PredefinedMenuItem::redo(app, None)?,
        Role::SelectAll => PredefinedMenuItem::select_all(app, None)?,
        Role::Cut => PredefinedMenuItem::cut(app, None)?,
        Role::Copy => PredefinedMenuItem::copy(app, None)?,
        Role::Paste => PredefinedMenuItem::paste(app, None)?,
        Role::About => PredefinedMenuItem::about(app, Some("About Voxlet"), Some(about))?,
        Role::Services => PredefinedMenuItem::services(app, None)?,
        Role::Hide => PredefinedMenuItem::hide(app, Some("Hide Voxlet"))?,
        Role::HideOthers => PredefinedMenuItem::hide_others(app, None)?,
        Role::ShowAll => PredefinedMenuItem::show_all(app, None)?,
        Role::Minimize => PredefinedMenuItem::minimize(app, None)?,
        Role::Zoom => PredefinedMenuItem::maximize(app, Some("Zoom"))?,
        Role::BringAllToFront => PredefinedMenuItem::bring_all_to_front(app, None)?,
    }))
}

fn build_item(app: &AppHandle, item: &Item) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    Ok(match item {
        Item::Separator => Box::new(PredefinedMenuItem::separator(app)?),
        Item::Role(role) => build_role(app, *role)?,
        Item::Command { id, label, accelerator, enabled, checked: None } => {
            let mut b = MenuItemBuilder::with_id(id, escaped(label)).enabled(*enabled);
            if let Some(keys) = accelerator {
                b = b.accelerator(keys);
            }
            Box::new(b.build(app)?)
        }
        Item::Command { id, label, accelerator, enabled, checked: Some(on) } => {
            let mut b = CheckMenuItemBuilder::with_id(id, escaped(label)).enabled(*enabled).checked(*on);
            if let Some(keys) = accelerator {
                b = b.accelerator(keys);
            }
            Box::new(b.build(app)?)
        }
        Item::Menu { label, items } => {
            let built = items.iter().map(|i| build_item(app, i)).collect::<tauri::Result<Vec<_>>>()?;
            let refs: Vec<&dyn IsMenuItem<Wry>> = built.iter().map(AsRef::as_ref).collect();
            let menu = SubmenuBuilder::new(app, escaped(label)).items(&refs).build()?;
            #[cfg(target_os = "macos")]
            match label.as_str() {
                "Window" => menu.set_as_windows_menu_for_nsapp()?,
                "Help" => menu.set_as_help_menu_for_nsapp()?,
                _ => {}
            }
            Box::new(menu)
        }
    })
}

pub fn build(app: &AppHandle, menus: &[Item]) -> tauri::Result<Menu<Wry>> {
    let built = menus.iter().map(|i| build_item(app, i)).collect::<tauri::Result<Vec<_>>>()?;
    let refs: Vec<&dyn IsMenuItem<Wry>> = built.iter().map(AsRef::as_ref).collect();
    Menu::with_items(app, &refs)
}

/// The item with a tick that runs `id`, if the menu bar has one.
pub fn checkbox(app: &AppHandle, id: &str) -> Option<CheckMenuItem<Wry>> {
    let menus = app.menu()?.items().ok()?;
    menus.iter().filter_map(|m| m.as_submenu()).find_map(|m| m.get(id))?.as_check_menuitem().cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn labels(item: &Item) -> Vec<String> {
        let Item::Menu { items, .. } = item else { panic!("not a menu") };
        items
            .iter()
            .map(|i| match i {
                Item::Separator => "-".into(),
                Item::Role(role) => format!("{role:?}"),
                Item::Command { label, .. } | Item::Menu { label, .. } => label.clone(),
            })
            .collect()
    }

    fn page() -> Vec<Item> {
        let menus = json!([
            { "label": "File", "submenu": [
                { "label": "Open Folder…", "command": "file.openFolder", "accelerator": "CmdOrCtrl+N" },
            ] },
            { "label": "View", "submenu": [
                { "label": "Sidebar", "command": "view.sidebar", "type": "checkbox", "checked": true, "enabled": false },
            ] },
            { "label": "Help", "submenu": [{ "label": "Keyboard Shortcuts\t?", "command": "help.shortcuts" }] },
        ]);
        page_items(menus.as_array().unwrap())
    }

    fn names(menus: &[Item]) -> Vec<&str> {
        menus.iter().map(|m| if let Item::Menu { label, .. } = m { label.as_str() } else { "" }).collect()
    }

    #[test]
    fn the_mac_menu_bar_has_the_app_menu_and_the_window_menu() {
        let menus = with_standard_menus(page(), true, false);
        assert_eq!(names(&menus), ["Voxlet", "File", "View", "Window", "Help"]);
        let app = ["About", "-", "Services", "-", "Hide", "HideOthers", "ShowAll", "-", "Quit Voxlet"];
        assert_eq!(labels(&menus[0]), app);
        assert_eq!(labels(&menus[1]), ["Open Folder…"]);
        assert_eq!(labels(&menus[3]), ["Minimize", "Zoom", "-", "BringAllToFront"]);
    }

    #[test]
    fn elsewhere_quit_ends_file_and_the_window_menu_is_the_apps_own() {
        let menus = with_standard_menus(page(), false, false);
        assert_eq!(names(&menus), ["File", "View", "Window", "Help"]);
        assert_eq!(labels(&menus[0]), ["Open Folder…", "-", if cfg!(windows) { "Exit" } else { "Quit" }]);
        assert_eq!(labels(&menus[2]), ["Minimize", "Zoom"]);
    }

    #[test]
    fn view_gets_zoom_and_full_screen_and_developer_tools_only_in_development() {
        let view = |dev| labels(&with_standard_menus(page(), true, dev)[2]);
        let shipped = ["Sidebar", "-", "Actual Size", "Zoom In", "Zoom Out", "-", "Toggle Full Screen"];
        assert_eq!(view(false), shipped);
        assert_eq!(view(true).last().unwrap(), "Toggle Developer Tools");
    }

    #[test]
    fn malformed_items_and_other_roles_are_left_out() {
        let odd = json!([
            null, "text", { "role": "quit" }, { "role": 4 }, { "label": 3 }, { "label": "No command" },
            { "label": "Not the page's", "command": "app:quit" }, { "label": "M", "submenu": "x" },
            { "role": "copy" },
        ]);
        assert_eq!(page_items(odd.as_array().unwrap()), [Item::Role(Role::Copy)]);
    }

    #[test]
    fn settings_move_to_the_app_menu_on_macos_and_an_emptied_file_menu_goes() {
        let menus = json!([
            { "label": "File", "submenu": [
                { "type": "separator" }, { "label": "Settings…", "command": "file.settings" },
            ] },
            { "label": "Help", "submenu": [{ "label": "Shortcuts", "command": "help" }] },
        ]);
        let page = page_items(menus.as_array().unwrap());
        let mac = with_standard_menus(page.clone(), true, false);
        assert_eq!(names(&mac), ["Voxlet", "Window", "Help"]);
        assert_eq!(labels(&mac[0])[..5], ["About", "-", "Settings…", "-", "Services"]);
        let other = with_standard_menus(page, false, false);
        assert_eq!(labels(&other[0])[..2], ["-", "Settings…"]);
    }

    #[test]
    fn checkboxes_keep_their_state_and_key_names_are_translated() {
        let Item::Menu { items, .. } = &page()[1] else { panic!() };
        assert!(matches!(&items[0], Item::Command { enabled: false, checked: Some(true), .. }));
        assert_eq!(accelerator("CmdOrCtrl+Shift+Return"), "CmdOrCtrl+Shift+Enter");
        assert_eq!(accelerator("CmdOrCtrl+Plus"), "CmdOrCtrl+=");
        assert_eq!(accelerator("CmdOrCtrl+,"), "CmdOrCtrl+,");
    }
}
