use pilight_core::model::Path;

#[tauri::command]
pub async fn optimize_shape_paths(paths: Vec<Path>, tolerance: f64, curves: bool, corner_angle: f64, smooth_strength: f64, smooth_angle: f64) -> Result<Vec<Path>, String> {
    if !tolerance.is_finite() || !(0.000001..=10.0).contains(&tolerance) || !corner_angle.is_finite()
        || !smooth_strength.is_finite() || !(0.0..=1.0).contains(&smooth_strength) || !smooth_angle.is_finite() {
        return Err("Invalid optimization settings.".into());
    }
    tauri::async_runtime::spawn_blocking(move || pilight_core::shapes::optimize_and_smooth(&paths, tolerance, curves, corner_angle, smooth_strength, smooth_angle))
        .await.map_err(|e| e.to_string())
}
