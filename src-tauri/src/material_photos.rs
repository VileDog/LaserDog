//! The Material Library's photos (src/lib/materialPhotos.ts): JPEG files in a folder of their own beside
//! materials.json, named by an id the library's settings hold.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

type R<T> = Result<T, String>;

/// An id PiLight made: letters and digits only, so it can never point outside the folder.
fn file_in(dir: &Path, id: &str) -> R<PathBuf> {
    if id.is_empty() || id.len() > 40 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Not a photo of the Material Library".into());
    }
    Ok(dir.join(format!("{id}.jpg")))
}

fn save_in(dir: &Path, id: &str, b64: &str) -> R<()> {
    let p = file_in(dir, id)?;
    let bytes = STANDARD.decode(b64).map_err(|e| e.to_string())?;
    if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Err("That isn't a photo LaserDog can keep".into());
    }
    let tmp = p.with_extension("tmp");
    std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&tmp, bytes)).and_then(|_| std::fs::rename(&tmp, &p)).map_err(|e| format!("Could not save the photo: {e}"))
}

fn dir(app: &AppHandle) -> R<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("material-photos"))
}

#[tauri::command]
pub fn material_photo_save(app: AppHandle, id: String, b64: String) -> R<()> {
    save_in(&dir(&app)?, &id, &b64)
}

#[tauri::command]
pub fn material_photo_load(app: AppHandle, id: String) -> R<String> {
    let b = std::fs::read(file_in(&dir(&app)?, &id)?).map_err(|e| format!("Could not open the photo: {e}"))?;
    Ok(STANDARD.encode(b))
}

#[tauri::command]
pub fn material_photo_delete(app: AppHandle, id: String) -> R<()> {
    match std::fs::remove_file(file_in(&dir(&app)?, &id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not delete the photo: {e}")),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn photos_stay_in_their_folder() {
        let d = std::env::temp_dir().join(format!("pilight-photos-{}", std::process::id()));
        for bad in ["", "../x", "a/b", "a.b", "a\\b", "C:x", &"a".repeat(41)] {
            assert!(file_in(&d, bad).is_err(), "{bad}");
        }
        assert!(save_in(&d, "p1", &STANDARD.encode(b"<html>")).is_err(), "only JPEGs");
        let jpg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        save_in(&d, "p1", &STANDARD.encode(jpg)).unwrap();
        assert_eq!(std::fs::read(d.join("p1.jpg")).unwrap(), jpg);
        std::fs::remove_dir_all(&d).unwrap();
    }
}
