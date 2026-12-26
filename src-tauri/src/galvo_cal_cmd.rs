//! Galvo field calibration: the sheet to print, the burn, reading the user's photo, and the fit. The
//! work is in `pilight_core::galvo_cal`; these only pass it to the UI (`src/ui/GalvoCalibrate.tsx`).

use base64::Engine;
use pilight_core::galvo_cal::{self, CalPoint, FieldCorrection, Layout, PhotoRead, RulerLengths, Sheet};
use pilight_core::model::Path;
use pilight_core::Machine;
use serde::Serialize;

type R<T> = Result<T, String>;

fn layout_for(machine: &Machine, sheet: &Sheet) -> Layout {
    Layout::on_sheet(machine.bed_w, machine.bed_h, sheet)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalCard {
    layout: Layout,
    paths: Vec<Path>,
    /// the burn's outline, for framing (design mm, closed)
    outline: Vec<(f64, f64)>,
    /// the paper's box can't hold 90 % of this field: only the middle part gets calibrated
    short: bool,
    /// the printed sheet's outer dots, center to center, mm: a ruler on them shows whether it printed at 100 %
    ring: f64,
}

/// What the laser burns on the sheet, for this laser and paper size.
#[tauri::command]
pub fn galvo_cal_card(machine: Machine, paper: String, interval: Option<f64>) -> CalCard {
    let sheet = Sheet::for_paper(&paper);
    let layout = layout_for(&machine, &sheet);
    CalCard { ring: sheet.ring, layout, paths: layout.paths_at(interval.unwrap_or(galvo_cal::HATCH)), outline: layout.outline(), short: layout.short_of(machine.bed_w, machine.bed_h) }
}

/// Write the sheet as a PDF in the temporary folder and open it (Preview etc. print it).
#[tauri::command]
pub fn galvo_cal_sheet(paper: String) -> R<String> {
    let sheet = Sheet::for_paper(&paper);
    let path = std::env::temp_dir().join(format!("LaserDog calibration sheet ({}).pdf", paper.to_uppercase()));
    std::fs::write(&path, galvo_cal::sheet_pdf(&sheet, &paper)).map_err(|e| format!("Can't write the sheet: {e}"))?;
    let p = path.to_string_lossy().to_string();
    let opened = if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg(&p).spawn()
    } else if cfg!(target_os = "windows") {
        std::process::Command::new("cmd").args(["/C", "start", "", &p]).spawn()
    } else {
        std::process::Command::new("xdg-open").arg(&p).spawn()
    };
    opened.map_err(|e| format!("Can't open the sheet ({p}): {e}"))?;
    Ok(p)
}

/// Save the sheet as a picture (PNG) where the user chose.
#[tauri::command]
pub fn galvo_cal_sheet_picture(paper: String, path: String) -> R<()> {
    let png = galvo_cal::sheet_png(&Sheet::for_paper(&paper))?;
    std::fs::write(&path, png).map_err(|e| format!("Can't write the sheet: {e}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalPhoto {
    read: PhotoRead,
    /// a smaller copy to show, as a data URL, and its size (the read's pixels scale to it)
    preview: String,
    preview_w: u32,
    preview_h: u32,
    /// the paper the printed sheet was found on, when it isn't the one chosen (read with that one)
    paper: Option<String>,
    /// a scan: the resolution it was read at (typed, or from the file)
    dpi: Option<f64>,
}

/// Read a photo of the burned sheet (a file the user dropped or chose).
#[tauri::command]
/// `scan`: a flatbed scan (`dpi`: the resolution typed, else the file's own).
pub async fn galvo_cal_photo(path: String, machine: Machine, paper: String, scan: Option<bool>, dpi: Option<f64>) -> R<CalPhoto> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("Can't read the photo: {e}"))?;
        let img = match galvo_cal::load_photo(&bytes) {
            Ok(i) => i,
            Err(e) => galvo_cal::load_photo(&as_jpeg(&path).ok_or(e.clone())?).map_err(|_| e)?,
        };
        if scan == Some(true) {
            let dpi = dpi.filter(|d| *d > 0.0).or_else(|| galvo_cal::image_dpi(&bytes)).ok_or("This scan doesn't say what resolution it was made at: type the DPI (often 300 or 600).")?;
            // the burn was laid out for the paper it was burned on (the printed sheet, if it's in the scan, says which)
            let found = galvo_cal::paper_in_photo(&img, &galvo_cal::PAPERS).filter(|p| *p != paper);
            let sheet = Sheet::for_paper(found.unwrap_or(&paper));
            let read = galvo_cal::read_scan(&img, &layout_for(&machine, &sheet), dpi)?;
            let (jpg, preview_w, preview_h) = galvo_cal::preview_jpeg(&img, 1400);
            let preview = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpg));
            return Ok(CalPhoto { read, preview, preview_w, preview_h, paper: found.map(str::to_string), dpi: Some(dpi) });
        }
        let read_on = |p: &str| {
            let sheet = Sheet::for_paper(p);
            galvo_cal::read_photo(&img, &sheet, &layout_for(&machine, &sheet))
        };
        let mut read = read_on(&paper);
        // no printed sheet for this paper: a sheet printed on another size (on another day) is read with that one
        let mut found_on = None;
        if !matches!(&read, Ok(r) if r.sheet) {
            let others: Vec<&str> = galvo_cal::PAPERS.iter().copied().filter(|p| *p != paper).collect();
            if let Some(p) = galvo_cal::paper_in_photo(&img, &others) {
                if let Ok(r) = read_on(p) {
                    read = Ok(r);
                    found_on = Some(p.to_string());
                }
            }
        }
        let read = read?;
        let (jpg, preview_w, preview_h) = galvo_cal::preview_jpeg(&img, 1400);
        let preview = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(jpg));
        Ok(CalPhoto { read, preview, preview_w, preview_h, paper: found_on, dpi: None })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// iPhone photos are often HEIC, which PiLight can't read itself: on a Mac, `sips` turns them into JPEG.
fn as_jpeg(path: &str) -> Option<Vec<u8>> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let out = std::env::temp_dir().join(format!("pilight-cal-{}.jpg", std::process::id()));
    let ok = std::process::Command::new("sips")
        .args(["-s", "format", "jpeg", path, "--out"])
        .arg(&out)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    let bytes = if ok { std::fs::read(&out).ok() } else { None };
    let _ = std::fs::remove_file(&out);
    bytes
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalFit {
    correction: FieldCorrection,
    points: Vec<CalPoint>,
}

/// The ruler readings (top edge, mm; left edge only for photos without the printed sheet) and what
/// the photo showed → the correction.
#[tauri::command]
pub fn galvo_cal_fit(machine: Machine, paper: String, read: PhotoRead, top: f64, left: Option<f64>) -> R<CalFit> {
    let layout = layout_for(&machine, &Sheet::for_paper(&paper));
    let points = galvo_cal::landed(&layout, &read, top, left)?;
    let correction = galvo_cal::fit(&layout, &points)?;
    Ok(CalFit { correction, points })
}

/// No photo: the six ruler lengths between the burned crosses → the correction (scale and squareness only).
#[tauri::command]
pub fn galvo_cal_ruler(machine: Machine, paper: String, lengths: RulerLengths) -> R<CalFit> {
    let layout = layout_for(&machine, &Sheet::for_paper(&paper));
    let points = galvo_cal::ruler_points(&layout, &lengths)?;
    let correction = galvo_cal::fit(&layout, &points)?;
    Ok(CalFit { correction, points })
}
