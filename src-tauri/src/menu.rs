//! Native application menus. On macOS the first submenu becomes the app
//! menu in the system menu bar; on Windows and Linux the menu bar sits in the
//! window. Custom items are forwarded to the UI as a `menu` event carrying the
//! item id; predefined items (Cut/Copy/Paste, Hide, Quit…) are handled by the OS.

use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, IconMenuItemBuilder, Menu, MenuItemBuilder, MenuItemKind, Submenu, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// Every menu item that has a keyboard shortcut, as (id, label, shortcut) —
/// recorded while the menus are built, so the Keyboard Shortcuts window
/// always matches the real menus.
pub static SHORTCUTS: std::sync::Mutex<Vec<(String, String, String)>> = std::sync::Mutex::new(Vec::new());

/// Every menu item that can take a shortcut, as (id, label, its key in the current style before the user's own
/// keys, "" for none) — for Preferences ▸ Customize Shortcuts.
pub static MENU_ITEMS: std::sync::Mutex<Vec<(String, String, String)>> = std::sync::Mutex::new(Vec::new());

/// The user's own keys (Customize Shortcuts), command id → key ("" = no key), over the style's. Keys with no ⌘/Ctrl
/// or Alt (single keys, Shift + key) aren't put on the menus: the design canvas reads them, so they never stop
/// typing in a field. The UI sets it with `set_custom_keys`, which rebuilds the menu.
pub static CUSTOM_KEYS: std::sync::Mutex<Option<std::collections::HashMap<String, String>>> = std::sync::Mutex::new(None);

/// While Customize Shortcuts is open the menus have no keys, so the keys pressed reach its window.
pub static KEYS_PAUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Does a key belong on a menu (has ⌘ / Ctrl / Alt, or is a function key)? Single keys are the canvas's.
pub fn menu_key(a: &str) -> bool {
    let parts: Vec<&str> = a.split('+').collect();
    let key = parts.last().copied().unwrap_or("");
    parts[..parts.len().saturating_sub(1)].iter().any(|m| matches!(*m, "Cmd" | "Ctrl" | "CmdOrCtrl" | "Alt" | "Option" | "Super"))
        || (key.len() >= 2 && key.starts_with('F') && key[1..].parse::<u8>().is_ok())
}

/// A menu item's key: the style's, unless the user gave it their own (or none).
fn menu_accel(id: &str, text: &str, style: Option<&str>) -> Option<String> {
    {
        let mut all = MENU_ITEMS.lock().unwrap();
        if !all.iter().any(|(i, _, _)| i == id) {
            all.push((id.to_string(), text.trim_end_matches('…').to_string(), style.unwrap_or("").to_string()));
        }
    }
    if KEYS_PAUSED.load(std::sync::atomic::Ordering::Relaxed) {
        return None;
    }
    let custom = CUSTOM_KEYS.lock().unwrap().as_ref().and_then(|m| m.get(id).cloned());
    match custom {
        Some(k) if k.is_empty() || !menu_key(&k) => None,
        Some(k) => Some(k),
        None => style.map(|s| s.to_string()),
    }
}

/// LightBurn shortcuts (Preferences ▸ Editor ▸ Keyboard shortcuts): some menu items take LightBurn's keys instead
/// (`LIGHTBURN_KEYS`). The UI sets it with `set_shortcut_style`, which rebuilds the menu.
pub static LIGHTBURN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The menu keys that differ with LightBurn shortcuts (from LightBurn's hotkey list, 1.x docs); `None` = no key.
/// PiLight's own keys they'd clash with move off: Export (⌘E is Ellipse); Close Tab takes ⇧⌘W (⌘W is Weld) and Close
/// Window has no key (the red button closes it).
const LIGHTBURN_KEYS: &[(&str, Option<&str>)] = &[
    ("arrange.ungroup", Some("CmdOrCtrl+U")),
    ("arrange.breakApart", Some("Alt+B")),
    ("arrange.toPath", Some("CmdOrCtrl+Shift+C")),
    ("arrange.flipH", Some("CmdOrCtrl+Shift+H")),
    ("arrange.flipV", Some("CmdOrCtrl+Shift+V")),
    ("tools.union", Some("CmdOrCtrl+W")),
    ("tools.offset", Some("Alt+O")),
    ("tools.join", Some("Alt+J")),
    ("tools.dedupe", Some("Alt+D")),
    ("file.export", Some("Alt+X")),
    // LightBurn's Frame Selection; the Art Library's ⇧⌘A gives way
    ("view.zoomSel", Some("CmdOrCtrl+Shift+A")),
    ("tools.artLibrary", None),
    ("file.closeTab", Some("CmdOrCtrl+Shift+W")),
    ("app.closeWindow", None),
];

/// The interface language's text, English → translation (`set_language`, sent by the UI from its language file).
/// Empty for English.
pub static STRINGS: std::sync::Mutex<Option<std::collections::HashMap<String, String>>> = std::sync::Mutex::new(None);

/// A menu label in the interface language (`npm run i18n` collects every `tr("…")` for the language files).
/// Language menu: (id, label, ticked) per choice; `lang.current` carries the active language code for its flag.
pub static LANG_MENU: std::sync::Mutex<Vec<(String, String, bool)>> = std::sync::Mutex::new(Vec::new());

/// Render one supplied flag SVG as a small, rectangular native-menu image.
fn language_flag(code: &str) -> Option<Image<'static>> {
    let svg = match code {
        "en" => include_str!("../assets/flags/flag-gb-svgrepo-com.svg"),
        "cs" => include_str!("../assets/flags/flag-cz-svgrepo-com.svg"),
        "pl" => include_str!("../assets/flags/flag-pl-svgrepo-com.svg"),
        "de" => include_str!("../assets/flags/flag-de-svgrepo-com.svg"),
        "es" => include_str!("../assets/flags/flag-es-svgrepo-com.svg"),
        "fr" => include_str!("../assets/flags/flag-fr-svgrepo-com.svg"),
        "it" => include_str!("../assets/flags/flag-it-svgrepo-com.svg"),
        "uk" => include_str!("../assets/flags/flag-ua-svgrepo-com.svg"),
        "zh-CN" => include_str!("../assets/flags/flag-cn.svg"),
        _ => return None,
    };
    let tree = resvg::usvg::Tree::from_str(svg, &resvg::usvg::Options::default()).ok()?;
    let (width, height) = (36u32, 24u32);
    let size = tree.size();
    let scale = (width as f32 / size.width()).min(height as f32 / size.height());
    let transform = resvg::tiny_skia::Transform::from_row(
        scale,
        0.0,
        0.0,
        scale,
        (width as f32 - size.width() * scale) / 2.0,
        (height as f32 - size.height() * scale) / 2.0,
    );
    let mut pixmap = resvg::tiny_skia::Pixmap::new(width, height)?;
    resvg::render(&tree, transform, &mut pixmap.as_mut());
    let mut rgba = pixmap.take();
    for pixel in rgba.chunks_mut(4) {
        let alpha = pixel[3] as u32;
        if alpha > 0 && alpha < 255 {
            for channel in &mut pixel[..3] {
                *channel = ((*channel as u32 * 255 + alpha / 2) / alpha).min(255) as u8;
            }
        }
    }
    Some(Image::new_owned(rgba, width, height))
}

/// File ▸ Open Recent: the projects' names, newest first, sent by the interface (`set_recent_files`).
pub static RECENT: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// The Open Recent menu; gray while there's nothing to open.
fn recent_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let names = RECENT.lock().unwrap().clone();
    let mut sub = SubmenuBuilder::new(app, tr("Open Recent")).enabled(!names.is_empty());
    for (i, name) in names.iter().enumerate() {
        // a single & would mark the next letter as a menu key
        sub = sub.item(&MenuItemBuilder::with_id(format!("file.recent.{i}"), name.replace('&', "&&")).build(app)?);
    }
    if !names.is_empty() {
        sub = sub.separator().item(&MenuItemBuilder::with_id("file.clearRecent", tr("Clear Menu")).build(app)?);
    }
    sub.build()
}

pub fn tr(en: &str) -> String {
    STRINGS.lock().unwrap().as_ref().and_then(|m| m.get(en)).filter(|s| !s.is_empty()).cloned().unwrap_or_else(|| en.to_string())
}

pub fn lightburn() -> bool {
    LIGHTBURN.load(std::sync::atomic::Ordering::Relaxed)
}

/// Dock panes currently open, by id (the UI pushes this via `set_open_panels`).
/// Used to check/uncheck the View ▸ panel items, and to seed their state when
/// the menu is rebuilt (e.g. on a light/dark change).
pub static OPEN_PANES: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// A View ▸ panel toggle: a checkmark item, checked when that pane is open.
fn panel_item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str) -> tauri::Result<MenuItemKind<R>> {
    let pane = id.strip_prefix("view.panel.").unwrap_or(id);
    let checked = OPEN_PANES.lock().unwrap().iter().any(|p| p == pane);
    let mut b = CheckMenuItemBuilder::with_id(id, text).checked(checked);
    if let Some(a) = menu_accel(id, text, None) {
        record(id, text, &a);
        b = b.accelerator(a);
    }
    Ok(MenuItemKind::Check(b.build(app)?))
}

/// Remember which panes are open and tick the matching menu items to match.
pub fn set_open_panes<R: Runtime>(app: &AppHandle<R>, panes: Vec<String>) {
    *OPEN_PANES.lock().unwrap() = panes.clone();
    if let Some(menu) = app.menu() {
        if let Ok(items) = menu.items() {
            apply_panel_checks(&items, &panes);
        }
    }
}

fn apply_panel_checks<R: Runtime>(items: &[MenuItemKind<R>], panes: &[String]) {
    for it in items {
        match it {
            MenuItemKind::Submenu(s) => {
                if let Ok(children) = s.items() {
                    apply_panel_checks(&children, panes);
                }
            }
            MenuItemKind::Check(c) => {
                if let Some(pane) = c.id().0.strip_prefix("view.panel.") {
                    let _ = c.set_checked(panes.iter().any(|p| p == pane));
                }
            }
            _ => {}
        }
    }
}

fn record(id: &str, text: &str, a: &str) {
    let mut list = SHORTCUTS.lock().unwrap();
    if !list.iter().any(|(i, _, _)| i == id) {
        list.push((id.to_string(), text.trim_end_matches('…').to_string(), a.to_string()));
    }
}

/// A menu item; commands that have a toolbar icon show it in the menu too.
fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<MenuItemKind<R>> {
    let style = match LIGHTBURN_KEYS.iter().find(|(i, _)| *i == id) {
        Some((_, a)) if lightburn() => *a,
        _ => accel,
    };
    let accel = menu_accel(id, text, style);
    let accel = accel.as_deref();
    if let Some(a) = accel {
        record(id, text, a);
    }
    if let Some((rgba, w, h)) = crate::icons::rgba(id, crate::icons::dark(), 36) {
        let mut b = IconMenuItemBuilder::with_id(id, text).icon(Image::new_owned(rgba, w, h));
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        return Ok(MenuItemKind::Icon(b.build(app)?));
    }
    let mut b = MenuItemBuilder::with_id(id, text);
    if let Some(a) = accel {
        b = b.accelerator(a);
    }
    Ok(MenuItemKind::MenuItem(b.build(app)?))
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let mac = cfg!(target_os = "macos");
    // the list is made again with the menu (the shortcut style may have changed)
    SHORTCUTS.lock().unwrap().clear();
    MENU_ITEMS.lock().unwrap().clear();
    // About opens PiLight's own About box (the same one the toolbar logo opens)

    let mut file = SubmenuBuilder::new(app, tr("File"))
        // laser tabs: a tab per laser and its design (⌘T was Trace Image Simple's, which moved to ⌥T as with LightBurn keys)
        .item(&item(app, "file.newTab", &tr("New Tab"), Some("CmdOrCtrl+T"))?)
        .item(&item(app, "file.closeTab", &tr("Close Tab"), Some("CmdOrCtrl+W"))?)
        .separator()
        .item(&item(app, "file.new", &tr("New Project"), Some("CmdOrCtrl+N"))?)
        .item(&item(app, "file.open", &tr("Open Project…"), Some("CmdOrCtrl+O"))?)
        .item(&recent_menu(app)?)
        .separator()
        .item(&item(app, "file.save", &tr("Save Project"), Some("CmdOrCtrl+S"))?)
        .item(&item(app, "file.saveAs", &tr("Save Project As…"), Some("CmdOrCtrl+Shift+S"))?)
        .separator()
        .item(&item(app, "file.import", &tr("Import Artwork…"), Some("CmdOrCtrl+I"))?)
        .item(&item(app, "file.importLb", &tr("Import LightBurn Project…"), None)?)
        .item(&item(app, "file.export", &tr("Export G-Code File…"), Some("CmdOrCtrl+E"))?)
        .item(&item(app, "file.exportSvg", &tr("Export Artwork as SVG…"), None)?);
    if !mac {
        file = file
            .separator()
            .item(&item(app, "app.prefs", &tr("Preferences…"), Some("Ctrl+,"))?)
            .item(&item(app, "app.settings", &tr("Device Settings…"), Some("Ctrl+Shift+,"))?)
            .item(&item(app, "laser.add", &tr("Add Laser…"), None)?)
            .separator()
            // goes through the UI so unsaved changes can be saved first
            .item(&item(app, "app.quit", &tr("Exit"), None)?);
    }
    let file = file.build()?;

    let edit = SubmenuBuilder::new(app, tr("Edit"))
        .item(&item(app, "edit.undo", &tr("Undo"), Some("CmdOrCtrl+Z"))?)
        .item(&item(app, "edit.redo", &tr("Redo"), Some(if mac { "Cmd+Shift+Z" } else { "Ctrl+Y" }))?)
        .separator()
        .cut_with_text(tr("Cut"))
        .copy_with_text(tr("Copy"))
        .paste_with_text(tr("Paste"))
        .item(&item(app, "edit.duplicate", &tr("Duplicate"), Some("CmdOrCtrl+D"))?)
        .item(&item(app, "edit.delete", &tr("Delete"), None)?)
        .separator()
        .item(&item(app, "edit.selectAll", &tr("Select All"), Some("CmdOrCtrl+A"))?)
        .build()?;

    let arrange = SubmenuBuilder::new(app, tr("Arrange"))
        .item(&item(app, "arrange.group", &tr("Group"), Some("CmdOrCtrl+G"))?)
        .item(&item(app, "arrange.ungroup", &tr("Ungroup"), Some("CmdOrCtrl+Shift+G"))?)
        .item(&item(app, "arrange.enterGroup", &tr("Enter Group"), None)?)
        .item(&item(app, "arrange.exitGroup", &tr("Exit Group"), None)?)
        .separator()
        .item(&item(app, "arrange.breakApart", &tr("Break Apart"), Some("CmdOrCtrl+Alt+B"))?)
        .item(&item(app, "arrange.combine", &tr("Combine"), Some("CmdOrCtrl+Alt+C"))?)
        .item(&item(app, "arrange.toPath", &tr("Convert to Path"), Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&item(app, "arrange.alignLeft", &tr("Align Left"), None)?)
        .item(&item(app, "arrange.alignHCenter", &tr("Align Centers Horizontally"), None)?)
        .item(&item(app, "arrange.alignRight", &tr("Align Right"), None)?)
        .separator()
        .item(&item(app, "arrange.alignTop", &tr("Align Top"), None)?)
        .item(&item(app, "arrange.alignVCenter", &tr("Align Centers Vertically"), None)?)
        .item(&item(app, "arrange.alignBottom", &tr("Align Bottom"), None)?)
        .item(&item(app, "arrange.alignCenter", &tr("Center on Each Other"), None)?)
        .separator()
        .item(&item(app, "arrange.distH", &tr("Distribute Horizontally"), None)?)
        .item(&item(app, "arrange.distV", &tr("Distribute Vertically"), None)?)
        .separator()
        .item(&item(app, "arrange.centerBed", &tr("Center on Work Area"), None)?)
        .item(&item(app, "arrange.flipH", &tr("Flip Horizontal"), None)?)
        .item(&item(app, "arrange.flipV", &tr("Flip Vertical"), None)?)
        .item(&item(app, "arrange.rotate90", &tr("Rotate 90°"), None)?)
        .separator()
        .item(&item(app, "arrange.nest", &tr("Nest Parts…"), Some("CmdOrCtrl+Alt+N"))?)
        .build()?;

    let tools = SubmenuBuilder::new(app, tr("Tools"))
        .item(&item(app, "tools.union", &tr("Weld / Union"), None)?)
        .item(&item(app, "tools.subtract", &tr("Subtract"), None)?)
        .item(&item(app, "tools.intersect", &tr("Intersect"), None)?)
        .item(&item(app, "tools.exclude", &tr("Exclude"), None)?)
        .separator()
        .item(&item(app, "tools.offset", &tr("Offset Shapes…"), Some("CmdOrCtrl+Shift+O"))?)
        .item(&item(app, "tools.join", &tr("Auto-join Shapes"), None)?)
        .item(&item(app, "tools.checkContours", &tr("Check Contours…"), None)?)
        .item(&item(app, "tools.optimizeShapes", &tr("Optimize Shapes…"), None)?)
        .item(&item(app, "tools.dedupe", &tr("Delete Duplicates"), None)?)
        .item(&item(app, "tools.array", &tr("Grid / Circular Array…"), None)?)
        .item(&item(app, "tools.tangent", &tr("Tangent Circles"), None)?)
        .separator()
        .item(&item(app, "tools.trace", &tr("Trace Image Simple"), Some("Alt+T"))?)
        .item(&item(app, "tools.mask", &tr("Mask Image to Shape"), None)?)
        .separator()
        .item(&item(app, "tools.boxMaker", &tr("Box Maker (finger joints)…"), Some("CmdOrCtrl+Shift+B"))?)
        .item(&item(app, "tools.barcode", &tr("QR Code / Barcode…"), None)?)
        .separator()
        .item(&item(app, "tools.artLibrary", &tr("Art Library…"), Some("CmdOrCtrl+Shift+A"))?)
        .item(&item(app, "tools.library", &tr("Material Library…"), Some("CmdOrCtrl+Shift+L"))?)
        .item(&item(app, "tools.calibrate", &tr("Calibrate Laser…"), None)?)
        .item(&item(app, "tools.materialTest", &tr("Material Test…"), None)?)
        .separator()
        // the keys' editor (Customize Shortcuts); Help ▸ Keyboard Shortcuts lists them
        .item(&item(app, "tools.shortcuts", &tr("Keyboard Shortcuts…"), None)?)
        .build()?;

    // One toggle per dock pane (show if hidden, close if shown).
    // Keep the ids and titles in step with PANES in src/lib/dock.ts.
    let view = SubmenuBuilder::new(app, tr("View"))
        .item(&item(app, "view.design", &tr("Design"), Some("CmdOrCtrl+1"))?)
        .item(&item(app, "view.sim", &tr("Virtual Laser"), Some("CmdOrCtrl+2"))?)
        .item(&item(app, "view.gcode", &tr("Preview & Machine Code"), Some("CmdOrCtrl+3"))?)
        .separator()
        .item(&item(app, "view.zoomSel", &tr("Zoom to Selection"), Some("CmdOrCtrl+Shift+0"))?)
        .separator()
        .item(&panel_item(app, "view.panel.laser", &tr("Laser"))?)
        .item(&panel_item(app, "view.panel.job", &tr("Job"))?)
        .item(&panel_item(app, "view.panel.console", &tr("Console"))?)
        .item(&panel_item(app, "view.panel.move", &tr("Move"))?)
        .item(&panel_item(app, "view.panel.history", &tr("History"))?)
        .item(&panel_item(app, "view.panel.printcut", &tr("Print & Cut"))?)
        .item(&panel_item(app, "view.panel.rotary", &tr("Rotary"))?)
        .separator()
        .item(&panel_item(app, "view.panel.window", &tr("Panels in Their Own Window"))?)
        .separator()
        .fullscreen_with_text(tr("Toggle Full Screen"))
        .build()?;

    // A plain, translated title is easier to recognize than a tiny flag in the menu bar.
    // Filled by the interface (`set_language`), so it's missing for a moment at start.
    let langs = LANG_MENU.lock().unwrap().clone();
    let language = if langs.is_empty() {
        None
    } else {
        let current = langs.iter().find(|(id, _, _)| id == "lang.current").map(|(_, code, _)| code.as_str()).unwrap_or("en");
        let mut sub = SubmenuBuilder::new(app, tr("Language"));
        for (id, label, on) in &langs {
            if id == "-" {
                sub = sub.separator();
            } else if id != "lang.current" {
                let code = if id == "lang.auto" { current } else { id.strip_prefix("lang.").unwrap_or("") };
                if let Some(flag) = language_flag(code) {
                    let label = if *on { format!("✓ {label}") } else { label.clone() };
                    sub = sub.item(&IconMenuItemBuilder::with_id(id, label).icon(flag).build(app)?);
                } else {
                    sub = sub.item(&CheckMenuItemBuilder::with_id(id, label).checked(*on).build(app)?);
                }
            }
        }
        Some(sub.build()?)
    };

    let mut help = SubmenuBuilder::new(app, tr("Help"))
        .item(&item(app, "help.site", &tr("PiLight Help"), None)?)
        .item(&item(app, "help.start", &tr("Getting Started"), None)?)
        .item(&item(app, "help.virtualLaser", &tr("Testing with the Virtual Laser"), None)?)
        .item(&item(app, "help.assistant", &tr("Using an AI Assistant"), None)?)
        .separator()
        .item(&item(app, "help.connection", &tr("Test My Laser…"), None)?)
        .item(&item(app, "help.setup", &tr("Setup Checklist…"), None)?)
        .separator()
        .item(&item(app, "help.report", &tr("Report a Problem…"), None)?)
        .item(&item(app, "help.suggest", &tr("Suggest a Feature…"), None)?)
        .item(&item(app, "help.feedback", &tr("Send Feedback…"), None)?);
    if !mac {
        help = help
            .separator()
            .item(&item(app, "app.updates", &tr("Check for Updates…"), None)?)
            .item(&item(app, "app.about", &tr("About LaserDog"), None)?);
    }
    let help = help.build()?;

    let mut menus: Vec<Submenu<R>> = Vec::new();
    if mac {
        menus.push(
            SubmenuBuilder::new(app, tr("LaserDog"))
                .item(&item(app, "app.about", &tr("About LaserDog"), None)?)
                .item(&item(app, "app.updates", &tr("Check for Updates…"), None)?)
                .separator()
                .item(&item(app, "app.prefs", &tr("Preferences…"), Some("Cmd+,"))?)
                .item(&item(app, "app.settings", &tr("Device Settings…"), Some("Cmd+Shift+,"))?)
            .item(&item(app, "laser.add", &tr("Add Laser…"), None)?)
                .separator()
                .services_with_text(tr("Services"))
                .separator()
                .hide_with_text(tr("Hide LaserDog"))
                .hide_others_with_text(tr("Hide Others"))
                .show_all_with_text(tr("Show All"))
                .separator()
                .item(&item(app, "app.quit", &tr("Quit LaserDog"), Some("Cmd+Q"))?)
                .build()?,
        );
    }
    menus.extend([file, edit, arrange, tools, view]);
    if mac {
        // ⌘W is Close Tab (laser tabs), so Close Window is ⇧⌘W (no key with LightBurn shortcuts: ⌘W is Weld there and
        // ⇧⌘W Close Tab); it asks about unsaved work like the red button
        let w = SubmenuBuilder::new(app, tr("Window"))
            .minimize_with_text(tr("Minimize"))
            .maximize_with_text(tr("Zoom"))
            .separator()
            .item(&item(app, "app.closeWindow", &tr("Close Window"), Some("CmdOrCtrl+Shift+W"))?);
        menus.push(w.build()?);
    }
    menus.push(help);
    menus.extend(language);

    let refs: Vec<&dyn tauri::menu::IsMenuItem<R>> = menus.iter().map(|m| m as &dyn tauri::menu::IsMenuItem<R>).collect();
    Menu::with_items(app, &refs)
}
