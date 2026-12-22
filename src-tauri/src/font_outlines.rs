//! Shape text with the installed font and retain its original Bézier outlines.
use pilight_core::model::{flatten_nodes, CurveNode, Path, Pt};
use rustybuzz::ttf_parser::{GlyphId, OutlineBuilder};
use serde::Serialize;
use std::sync::OnceLock;

pub fn fonts() -> &'static fontdb::Database {
    static DB: OnceLock<fontdb::Database> = OnceLock::new();
    DB.get_or_init(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        db
    })
}

#[derive(Serialize)]
pub struct Glyph {
    paths: Vec<Path>,
    advance: f64,
}

#[derive(Serialize)]
pub struct Run {
    glyphs: Vec<Glyph>,
    ascent: f64,
}

struct Outline {
    paths: Vec<Path>,
    nodes: Vec<CurveNode>,
    scale: f64,
    dx: f64,
    dy: f64,
}

impl Outline {
    fn point(&self, x: f32, y: f32) -> Pt {
        Pt::new(self.dx + x as f64 * self.scale, self.dy - y as f64 * self.scale)
    }

    fn cubic(&mut self, a: Pt, b: Pt, end: Pt) {
        if let Some(last) = self.nodes.last_mut() {
            last.out = Some(a);
            self.nodes.push(CurveNode { x: end.x, y: end.y, cin: Some(b), ..Default::default() });
        }
    }

    fn finish(&mut self) {
        if self.nodes.len() > 1 {
            // Fonts often explicitly return to the start before closing.
            let first = self.nodes[0];
            let last = *self.nodes.last().unwrap();
            if Pt::new(first.x, first.y).dist(Pt::new(last.x, last.y)) < 1e-8 {
                self.nodes.pop();
                self.nodes[0].cin = last.cin;
            }
            if self.nodes.len() >= 2 {
                let nodes = std::mem::take(&mut self.nodes);
                let pts = flatten_nodes(&nodes, true, 0.02);
                self.paths.push(Path { pts, closed: true, nodes: Some(nodes) });
            }
        }
        self.nodes.clear();
    }
}

impl OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        self.finish();
        let p = self.point(x, y);
        self.nodes.push(CurveNode { x: p.x, y: p.y, ..Default::default() });
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.point(x, y);
        self.nodes.push(CurveNode { x: p.x, y: p.y, ..Default::default() });
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let Some(last) = self.nodes.last() else { return };
        let start = Pt::new(last.x, last.y);
        let control = self.point(x1, y1);
        let end = self.point(x, y);
        let toward = |p: Pt| Pt::new(p.x + (control.x - p.x) * 2.0 / 3.0, p.y + (control.y - p.y) * 2.0 / 3.0);
        self.cubic(toward(start), toward(end), end);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.cubic(self.point(x1, y1), self.point(x2, y2), self.point(x, y));
    }
    fn close(&mut self) { self.finish(); }
}

fn shape_run(font: &str, bold: bool, italic: bool, text: &str, size: f64) -> Option<Run> {
    if !size.is_finite() || size <= 0.0 { return None; }
    let db = fonts();
    let query = fontdb::Query {
        families: &[fontdb::Family::Name(font)],
        weight: if bold { fontdb::Weight::BOLD } else { fontdb::Weight::NORMAL },
        style: if italic { fontdb::Style::Italic } else { fontdb::Style::Normal },
        ..Default::default()
    };
    let id = db.query(&query).or_else(|| {
        if font.eq_ignore_ascii_case("Helvetica") {
            db.query(&fontdb::Query { families: &[fontdb::Family::SansSerif], ..query })
        } else { None }
    })?;
    db.with_face_data(id, |data, index| {
        let face = rustybuzz::Face::from_slice(data, index)?;
        let scale = size / face.units_per_em() as f64;
        let mut buffer = rustybuzz::UnicodeBuffer::new();
        buffer.push_str(text);
        buffer.guess_segment_properties();
        let shaped = rustybuzz::shape(&face, &[], buffer);
        let mut glyphs = Vec::new();
        for (info, pos) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            // Missing glyphs need the UI's system-font fallback.
            if info.glyph_id == 0 { return None; }
            let mut outline = Outline {
                paths: Vec::new(), nodes: Vec::new(), scale,
                dx: pos.x_offset as f64 * scale, dy: -(pos.y_offset as f64) * scale,
            };
            face.outline_glyph(GlyphId(info.glyph_id as u16), &mut outline);
            outline.finish();
            glyphs.push(Glyph { paths: outline.paths, advance: pos.x_advance as f64 * scale });
        }
        Some(Run { glyphs, ascent: face.ascender() as f64 * scale })
    })?
}

#[tauri::command]
pub async fn font_outline_run(font: String, bold: bool, italic: bool, text: String, size: f64) -> Result<Option<Run>, String> {
    tauri::async_runtime::spawn_blocking(move || shape_run(&font, bold, italic, &text, size))
        .await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn optimize_text_paths(paths: Vec<Path>, tolerance: f64) -> Result<Vec<Path>, String> {
    tauri::async_runtime::spawn_blocking(move || pilight_core::shapes::optimize_text(&paths, tolerance))
        .await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quadratic_is_preserved_as_cubic() {
        let mut o = Outline { paths: vec![], nodes: vec![], scale: 1.0, dx: 0.0, dy: 0.0 };
        o.move_to(0.0, 0.0);
        o.quad_to(3.0, 6.0, 6.0, 0.0);
        o.line_to(0.0, 0.0);
        o.close();
        let nodes = o.paths[0].nodes.as_ref().unwrap();
        assert_eq!(nodes.len(), 2);
        assert_eq!(nodes[0].out, Some(Pt::new(2.0, -4.0)));
        assert_eq!(nodes[1].cin, Some(Pt::new(4.0, -4.0)));
    }

    #[test]
    fn installed_font_returns_editable_curves() {
        let Some(face) = fonts().faces().find(|f| f.families.iter().any(|(n, _)| n == "Arial")) else { return };
        let run = shape_run(&face.families[0].0, false, false, "AbO", 12.0).unwrap();
        assert!(!run.glyphs.is_empty());
        assert!(run.glyphs.iter().flat_map(|g| &g.paths).any(|p| p.nodes.as_ref().is_some_and(|ns| ns.iter().any(|n| n.out.is_some()))));
    }

    #[test]
    fn optimization_keeps_installed_font_outlines_editable() {
        let Some(run) = shape_run("Arial", false, false, "SgO8", 12.0) else { return };
        for glyph in run.glyphs {
            let optimized = pilight_core::shapes::optimize_text(&glyph.paths, 0.006);
            assert_eq!(optimized.len(), glyph.paths.len());
            assert!(optimized.iter().all(|p| p.nodes.is_some()));
        }
    }
}
