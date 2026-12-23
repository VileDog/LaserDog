//! PDF (and PDF-based Adobe Illustrator .ai) import: interprets a page's
//! drawing operators — paths, transforms, form XObjects — into Bézier paths.
//! Text and images are counted and reported, not imported. White fill-only
//! shapes (page backgrounds, artboards) are skipped.

use std::collections::BTreeMap;

use lopdf::content::Content;
use lopdf::{Dictionary, Document, Object, ObjectId};

use super::{finish, node, rgb, summarize_skipped, Affine, Imported, Piece, Rgb};
use crate::model::Pt;

const PT_MM: f64 = 25.4 / 72.0;

/// A color space, as far as it's needed to turn its numbers into red, green and blue.
#[derive(Clone)]
enum Space {
    Gray,
    Rgb,
    Cmyk,
    Lab,
    /// a spot color: the color space it's printed in instead, and the color there at no tint and at full tint
    Spot(Box<Space>, Vec<f64>, Vec<f64>),
    /// a pattern or shading: no one color
    Pattern,
    /// not read: darker with more of it
    Ink,
}

impl Space {
    fn read(doc: &Document, o: &Object, res: Option<&Dictionary>, depth: usize) -> Space {
        if depth > 8 {
            return Space::Ink;
        }
        match deref(doc, o) {
            Object::Name(n) => match n.as_slice() {
                b"DeviceGray" | b"CalGray" | b"G" => Space::Gray,
                b"DeviceRGB" | b"CalRGB" | b"RGB" => Space::Rgb,
                b"DeviceCMYK" | b"CMYK" => Space::Cmyk,
                b"Pattern" => Space::Pattern,
                _ => match res.and_then(|r| r.get(b"ColorSpace").ok()).and_then(|o| dict(doc, o)).and_then(|d| d.get(n).ok()) {
                    Some(o) => Space::read(doc, o, res, depth + 1),
                    None => Space::Ink,
                },
            },
            Object::Array(a) => {
                let Some(Object::Name(kind)) = a.first().map(|o| deref(doc, o)) else { return Space::Ink };
                match (kind.as_slice(), a.len()) {
                    (b"ICCBased", 2..) => match dict(doc, &a[1]).and_then(|d| d.get(b"N").ok()).map(|o| num(deref(doc, o)) as i64) {
                        Some(1) => Space::Gray,
                        Some(4) => Space::Cmyk,
                        _ => Space::Rgb,
                    },
                    (b"Lab", _) => Space::Lab,
                    (b"Separation", 4..) => {
                        let to = Space::read(doc, &a[2], res, depth + 1);
                        match ends(doc, &a[3]) {
                            Some((c0, c1)) => Space::Spot(Box::new(to), c0, c1),
                            None => Space::Ink,
                        }
                    }
                    (_, 1) => Space::read(doc, &a[0], res, depth + 1),
                    (b"CalRGB", _) => Space::Rgb,
                    (b"CalGray", _) => Space::Gray,
                    (b"Pattern", _) => Space::Pattern,
                    _ => Space::Ink,
                }
            }
            _ => Space::Ink,
        }
    }

    /// The color a space starts with when it's chosen.
    fn first(&self) -> Option<Rgb> {
        match self {
            Space::Cmyk => self.color(&[0.0, 0.0, 0.0, 1.0]),
            Space::Spot(..) | Space::Ink => self.color(&[1.0]),
            _ => self.color(&[0.0, 0.0, 0.0]),
        }
    }

    fn color(&self, v: &[f64]) -> Option<Rgb> {
        let n = |i: usize| v.get(i).copied().unwrap_or(0.0);
        match self {
            Space::Gray => Some(rgb(n(0), n(0), n(0))),
            Space::Rgb => Some(rgb(n(0), n(1), n(2))),
            Space::Cmyk => Some(rgb((1.0 - n(0)) * (1.0 - n(3)), (1.0 - n(1)) * (1.0 - n(3)), (1.0 - n(2)) * (1.0 - n(3)))),
            Space::Lab => {
                let y = (n(0) + 16.0) / 116.0;
                let f = |t: f64| if t > 6.0 / 29.0 { t * t * t } else { 3.0 * (6.0f64 / 29.0).powi(2) * (t - 4.0 / 29.0) };
                let (x, y, z) = (0.9505 * f(y + n(1) / 500.0), f(y), 1.089 * f(y - n(2) / 200.0));
                let g = |c: f64| if c <= 0.0031308 { 12.92 * c } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
                Some(rgb(g(3.2406 * x - 1.5372 * y - 0.4986 * z), g(-0.9689 * x + 1.8758 * y + 0.0415 * z), g(0.0557 * x - 0.204 * y + 1.057 * z)))
            }
            Space::Spot(to, c0, c1) => to.color(&c0.iter().zip(c1).map(|(a, b)| a + (b - a) * n(0)).collect::<Vec<_>>()),
            Space::Pattern => None,
            Space::Ink => {
                let g = 1.0 - v.iter().copied().fold(0.0, f64::max);
                Some(rgb(g, g, g))
            }
        }
    }
}

/// What a spot color's function gives for no tint and for full tint: the two ends of a gradient (type 2), or the first
/// and last entries of a table of bytes (type 0). Not read: the rest (type 4, a small program).
fn ends(doc: &Document, f: &Object) -> Option<(Vec<f64>, Vec<f64>)> {
    let f = deref(doc, f);
    let d = dict(doc, f)?;
    let list = |k: &[u8]| match d.get(k).ok().map(|o| deref(doc, o)) {
        Some(Object::Array(a)) => Some(a.iter().map(|o| num(deref(doc, o))).collect::<Vec<f64>>()),
        _ => None,
    };
    match num(deref(doc, d.get(b"FunctionType").ok()?)) as i64 {
        2 => Some((list(b"C0").unwrap_or(vec![0.0]), list(b"C1").unwrap_or(vec![1.0]))),
        0 => {
            let Object::Stream(s) = f else { return None };
            if num(deref(doc, d.get(b"BitsPerSample").ok()?)) as i64 != 8 || list(b"Size")?.len() != 1 {
                return None;
            }
            let range = list(b"Decode").or_else(|| list(b"Range"))?;
            let n = range.len() / 2;
            let data = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
            let size = list(b"Size")?[0] as usize;
            if n == 0 || size == 0 || data.len() < n * size {
                return None;
            }
            let at = |k: usize| (0..n).map(|i| range[2 * i] + (range[2 * i + 1] - range[2 * i]) * data[k * n + i] as f64 / 255.0).collect();
            Some((at(0), at(size - 1)))
        }
        _ => None,
    }
}

#[derive(Clone)]
struct Gs {
    ctm: Affine,
    fill: Option<Rgb>,
    stroke: Option<Rgb>,
    fill_space: Space,
    stroke_space: Space,
}

const WHITE: u8 = 252;
fn white(c: Option<Rgb>) -> bool {
    c.is_some_and(|c| c.iter().all(|&v| v >= WHITE))
}

struct Run<'a> {
    doc: &'a Document,
    /// each color with its shapes, in the order the colors first come
    pieces: Vec<(Option<Rgb>, Vec<Piece>)>,
    skipped: BTreeMap<String, usize>,
    depth: usize,
}

fn num(o: &Object) -> f64 {
    match o {
        Object::Integer(i) => *i as f64,
        Object::Real(r) => *r as f64,
        _ => 0.0,
    }
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map(|(_, o)| o).unwrap_or(o)
}

fn dict<'a>(doc: &'a Document, o: &'a Object) -> Option<&'a Dictionary> {
    match deref(doc, o) {
        Object::Dictionary(d) => Some(d),
        Object::Stream(s) => Some(&s.dict),
        _ => None,
    }
}

/// Look a key up on the page, walking up the page tree (inheritable keys).
fn inherited<'a>(doc: &'a Document, page: ObjectId, key: &[u8]) -> Option<&'a Object> {
    let mut d = doc.get_dictionary(page).ok()?;
    for _ in 0..32 {
        if let Ok(v) = d.get(key) {
            return Some(deref(doc, v));
        }
        let parent = d.get(b"Parent").ok()?;
        d = dict(doc, parent)?;
    }
    None
}

impl Run<'_> {
    fn content(&mut self, ops: &Content, resources: Option<&Dictionary>, start: Gs) {
        let mut stack: Vec<Gs> = vec![start];
        let mut path: Vec<Piece> = Vec::new();
        let mut cur: Option<Piece> = None;
        let mut current = Pt::new(0.0, 0.0);
        let mut start_pt = current;
        let gs = |s: &Vec<Gs>| s.last().unwrap().ctm;
        for op in &ops.operations {
            let a = &op.operands;
            let n = |i: usize| a.get(i).map(num).unwrap_or(0.0);
            let ctm = gs(&stack);
            let tp = |x: f64, y: f64| ctm.apply(Pt::new(x, y));
            match op.operator.as_str() {
                "q" => {
                    let top = stack.last().unwrap().clone();
                    stack.push(top);
                }
                "Q" => {
                    if stack.len() > 1 {
                        stack.pop();
                    }
                }
                "cm" => {
                    let m = Affine::new(n(0), n(1), n(2), n(3), n(4), n(5));
                    stack.last_mut().unwrap().ctm = ctm.then(&m);
                }
                // the colors: small letters fill, capitals stroke
                "g" | "rg" | "k" | "cs" | "sc" | "scn" | "G" | "RG" | "K" | "CS" | "SC" | "SCN" => {
                    let top = stack.last_mut().unwrap();
                    let stroke = op.operator.as_bytes()[0].is_ascii_uppercase();
                    let space = if stroke { &mut top.stroke_space } else { &mut top.fill_space };
                    let chosen = match op.operator.to_ascii_lowercase().as_str() {
                        "g" => Some(Space::Gray),
                        "rg" => Some(Space::Rgb),
                        "k" => Some(Space::Cmyk),
                        "cs" => a.first().map(|o| Space::read(self.doc, o, resources, 0)),
                        _ => None,
                    };
                    if let Some(s) = chosen {
                        *space = s;
                    }
                    let v: Vec<f64> = a.iter().filter(|o| !matches!(o, Object::Name(_))).map(num).collect();
                    let c = if matches!(op.operator.as_str(), "cs" | "CS") { space.first() } else { space.color(&v) };
                    if stroke { top.stroke = c } else { top.fill = c }
                }
                "m" => {
                    if let Some(p) = cur.take() {
                        path.push(p);
                    }
                    current = Pt::new(n(0), n(1));
                    start_pt = current;
                    cur = Some(Piece { nodes: vec![node(tp(n(0), n(1)))], closed: false });
                }
                "l" => {
                    current = Pt::new(n(0), n(1));
                    if let Some(p) = cur.as_mut() {
                        p.line_to(tp(n(0), n(1)));
                    }
                }
                "c" | "v" | "y" => {
                    let (c1, c2, e) = match op.operator.as_str() {
                        "c" => (Pt::new(n(0), n(1)), Pt::new(n(2), n(3)), Pt::new(n(4), n(5))),
                        "v" => (current, Pt::new(n(0), n(1)), Pt::new(n(2), n(3))),
                        _ => (Pt::new(n(0), n(1)), Pt::new(n(2), n(3)), Pt::new(n(2), n(3))),
                    };
                    current = e;
                    if let Some(p) = cur.as_mut() {
                        p.cubic_to(tp(c1.x, c1.y), tp(c2.x, c2.y), tp(e.x, e.y));
                    }
                }
                "h" => {
                    if let Some(mut p) = cur.take() {
                        p.close_if_ends_meet(1e-6);
                        p.closed = true;
                        path.push(p);
                    }
                    current = start_pt;
                }
                "re" => {
                    if let Some(p) = cur.take() {
                        path.push(p);
                    }
                    let (x, y, w, h) = (n(0), n(1), n(2), n(3));
                    let mut p = Piece { nodes: vec![node(tp(x, y))], closed: true };
                    p.line_to(tp(x + w, y));
                    p.line_to(tp(x + w, y + h));
                    p.line_to(tp(x, y + h));
                    path.push(p);
                    current = Pt::new(x, y);
                }
                "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => {
                    if let Some(mut p) = cur.take() {
                        if matches!(op.operator.as_str(), "s" | "b" | "b*") {
                            p.close_if_ends_meet(1e-6);
                            p.closed = true;
                        }
                        path.push(p);
                    }
                    let fill_only = matches!(op.operator.as_str(), "f" | "F" | "f*");
                    let top = stack.last().unwrap();
                    let skip = op.operator == "n" || (fill_only && white(top.fill));
                    if !skip {
                        // a shape's color is its fill's, or its outline's when it has none (or a white one)
                        let stroke_only = matches!(op.operator.as_str(), "S" | "s");
                        let color = if stroke_only || (!fill_only && white(top.fill)) { top.stroke } else { top.fill };
                        let drawn = path.drain(..).filter(|p| p.nodes.len() >= 2);
                        match self.pieces.iter_mut().find(|(c, _)| *c == color) {
                            Some((_, ps)) => ps.extend(drawn),
                            None => self.pieces.push((color, drawn.collect())),
                        }
                    } else {
                        if op.operator != "n" && !path.is_empty() {
                            *self.skipped.entry("white background fill(s)".into()).or_default() += 1;
                        }
                        path.clear();
                    }
                }
                "BT" => *self.skipped.entry("text block(s)".into()).or_default() += 1,
                "BI" => *self.skipped.entry("inline image(s)".into()).or_default() += 1,
                "Do" => {
                    let Some(Object::Name(name)) = a.first() else { continue };
                    let Some(res) = resources else { continue };
                    let Some(xobjs) = res.get(b"XObject").ok().and_then(|o| dict(self.doc, o)) else { continue };
                    let Ok(xo) = xobjs.get(name) else { continue };
                    let Object::Stream(stream) = deref(self.doc, xo) else { continue };
                    let subtype = stream.dict.get(b"Subtype").ok().map(|o| deref(self.doc, o));
                    if !matches!(subtype, Some(Object::Name(s)) if s == b"Form") {
                        *self.skipped.entry("image(s)".into()).or_default() += 1;
                        continue;
                    }
                    if self.depth > 16 {
                        continue;
                    }
                    let m = match stream.dict.get(b"Matrix").ok().map(|o| deref(self.doc, o)) {
                        Some(Object::Array(v)) if v.len() == 6 => Affine::new(num(&v[0]), num(&v[1]), num(&v[2]), num(&v[3]), num(&v[4]), num(&v[5])),
                        _ => Affine::ID,
                    };
                    let data = stream.decompressed_content().unwrap_or_else(|_| stream.content.clone());
                    let Ok(sub) = Content::decode(&data) else { continue };
                    let sub_res = stream.dict.get(b"Resources").ok().and_then(|o| dict(self.doc, o)).or(resources);
                    self.depth += 1;
                    let inner = Gs { ctm: ctm.then(&m), ..stack.last().unwrap().clone() };
                    self.content(&sub, sub_res, inner);
                    self.depth -= 1;
                }
                _ => {}
            }
        }
    }
}

/// Number of pages in a PDF (for a page picker).
pub fn page_count(bytes: &[u8]) -> Result<usize, String> {
    let doc = Document::load_mem(bytes).map_err(|e| format!("Could not read the PDF: {e}"))?;
    Ok(doc.get_pages().len())
}

/// Import one page (1-based) of a PDF / AI file.
pub fn import(bytes: &[u8], page: usize) -> Result<Imported, String> {
    let doc = Document::load_mem(bytes).map_err(|e| {
        format!("Could not read the file as PDF ({e}). Older Illustrator files must be re-saved with “Create PDF Compatible File” on.")
    })?;
    let pages = doc.get_pages();
    let (_, &pid) = pages.iter().nth(page.saturating_sub(1)).ok_or_else(|| format!("The PDF has no page {page}."))?;
    let content = doc.get_page_content_with_limit(pid, 256 * 1024 * 1024).map_err(|e| format!("Could not read page {page}: {e}"))?;
    let ops = Content::decode(&content).map_err(|e| format!("Could not parse page {page}: {e}"))?;
    let resources = inherited(&doc, pid, b"Resources").and_then(|o| match o {
        Object::Dictionary(d) => Some(d),
        _ => None,
    });
    let mut run = Run { doc: &doc, pieces: vec![], skipped: BTreeMap::new(), depth: 0 };
    // points → mm (Y stays up; `finish` flips it)
    let black = Some([0, 0, 0]);
    let start = Gs { ctm: Affine::scale(PT_MM, PT_MM), fill: black, stroke: black, fill_space: Space::Gray, stroke_space: Space::Gray };
    run.content(&ops, resources, start);
    let mut warnings = Vec::new();
    if pages.len() > 1 {
        warnings.push(format!("Imported page {page} of {}.", pages.len()));
    }
    if let Some(s) = summarize_skipped(&run.skipped, "text and images aren't imported — outline text before exporting") {
        warnings.push(s);
    }
    let groups = std::mem::take(&mut run.pieces).into_iter().map(|(c, ps)| (format!("Page {page}"), c, ps)).collect();
    // PDFs often draw shapes as touching open segments too
    let (groups, w, h) = finish(groups, Some(0.01));
    if groups.is_empty() {
        return Err("No vector shapes were found on that page (it may be text or a scanned image only).".into());
    }
    Ok(Imported { groups, width_mm: w, height_mm: h, warnings })
}
