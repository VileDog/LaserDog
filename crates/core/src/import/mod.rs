//! Vector file import (DXF, PDF / AI). Produces design-space paths in mm
//! (origin top-left, Y down) that keep curves as Bézier nodes.

pub mod dxf;
pub mod pdf;

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::model::{flatten_nodes, CurveNode, Path, Pt};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    /// (group name — DXF layer / PDF page —, paths, their color in the file as `#rrggbb`): a group for each color
    pub groups: Vec<(String, Vec<Path>, Option<String>)>,
    pub width_mm: f64,
    pub height_mm: f64,
    pub warnings: Vec<String>,
}

/// A color in the file, 8 bits each of red, green and blue.
pub type Rgb = [u8; 3];

pub fn hex(c: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

/// From red, green and blue 0 to 1.
pub fn rgb(r: f64, g: f64, b: f64) -> Rgb {
    [r, g, b].map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8)
}

/// What's drawn, by its group's name and its color.
pub type Drawn = Vec<(String, Option<Rgb>, Vec<Piece>)>;

/// 2D affine map: x' = a·x + c·y + e,  y' = b·x + d·y + f  (PDF order).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

impl Affine {
    pub const ID: Affine = Affine { a: 1.0, b: 0.0, c: 0.0, d: 1.0, e: 0.0, f: 0.0 };
    pub fn new(a: f64, b: f64, c: f64, d: f64, e: f64, f: f64) -> Self {
        Affine { a, b, c, d, e, f }
    }
    pub fn translate(x: f64, y: f64) -> Self {
        Affine::new(1.0, 0.0, 0.0, 1.0, x, y)
    }
    pub fn scale(sx: f64, sy: f64) -> Self {
        Affine::new(sx, 0.0, 0.0, sy, 0.0, 0.0)
    }
    pub fn rotate_deg(deg: f64) -> Self {
        let (s, c) = deg.to_radians().sin_cos();
        Affine::new(c, s, -s, c, 0.0, 0.0)
    }
    /// `self` applied after `inner`.
    pub fn then(&self, inner: &Affine) -> Affine {
        // (self ∘ inner)(p) = self(inner(p))
        let m = self;
        let n = inner;
        Affine {
            a: m.a * n.a + m.c * n.b,
            b: m.b * n.a + m.d * n.b,
            c: m.a * n.c + m.c * n.d,
            d: m.b * n.c + m.d * n.d,
            e: m.a * n.e + m.c * n.f + m.e,
            f: m.b * n.e + m.d * n.f + m.f,
        }
    }
    pub fn apply(&self, p: Pt) -> Pt {
        Pt::new(self.a * p.x + self.c * p.y + self.e, self.b * p.x + self.d * p.y + self.f)
    }
}

/// A run of Bézier nodes (open or closed) being collected during import.
#[derive(Clone, Debug, Default)]
pub struct Piece {
    pub nodes: Vec<CurveNode>,
    pub closed: bool,
}

pub fn node(p: Pt) -> CurveNode {
    CurveNode { x: p.x, y: p.y, cin: None, out: None, smooth: false }
}

impl Piece {
    pub fn start(&self) -> Pt {
        Pt::new(self.nodes[0].x, self.nodes[0].y)
    }
    pub fn end(&self) -> Pt {
        let n = self.nodes.last().unwrap();
        Pt::new(n.x, n.y)
    }
    pub fn line_to(&mut self, p: Pt) {
        self.nodes.push(node(p));
    }
    pub fn cubic_to(&mut self, c1: Pt, c2: Pt, p: Pt) {
        if let Some(last) = self.nodes.last_mut() {
            last.out = Some(c1);
        }
        self.nodes.push(CurveNode { x: p.x, y: p.y, cin: Some(c2), out: None, smooth: false });
    }
    pub fn map(&mut self, t: &Affine) {
        for n in &mut self.nodes {
            let p = t.apply(Pt::new(n.x, n.y));
            n.x = p.x;
            n.y = p.y;
            n.cin = n.cin.map(|q| t.apply(q));
            n.out = n.out.map(|q| t.apply(q));
        }
    }
    pub fn reversed(&self) -> Piece {
        let nodes = self.nodes.iter().rev().map(|n| CurveNode { cin: n.out, out: n.cin, ..*n }).collect();
        Piece { nodes, closed: self.closed }
    }
    /// Close if the last node sits on the first (merging their handles).
    pub fn close_if_ends_meet(&mut self, tol: f64) {
        if !self.closed && self.nodes.len() > 2 && self.start().dist(self.end()) <= tol {
            let last = self.nodes.pop().unwrap();
            self.nodes[0].cin = last.cin;
            self.closed = true;
        }
    }
}

/// Append an arc (center c, radius r, from angle a0 sweeping `sweep` radians,
/// Y-up maths) as cubic Béziers of at most 90° each.
pub fn arc_into(p: &mut Piece, c: Pt, rx: Pt, ry: Pt, t0: f64, sweep: f64) {
    // general ellipse: point(t) = c + rx·cos t + ry·sin t
    let at = |t: f64| Pt::new(c.x + rx.x * t.cos() + ry.x * t.sin(), c.y + rx.y * t.cos() + ry.y * t.sin());
    let d = |t: f64| Pt::new(-rx.x * t.sin() + ry.x * t.cos(), -rx.y * t.sin() + ry.y * t.cos());
    let n = ((sweep.abs() / std::f64::consts::FRAC_PI_2) - 1e-9).ceil().max(1.0) as usize;
    let dt = sweep / n as f64;
    let k = 4.0 / 3.0 * (dt / 4.0).tan();
    if p.nodes.is_empty() {
        p.nodes.push(node(at(t0)));
    }
    for i in 0..n {
        let (a, b) = (t0 + dt * i as f64, t0 + dt * (i + 1) as f64);
        let (pa, pb, da, db) = (at(a), at(b), d(a), d(b));
        p.cubic_to(Pt::new(pa.x + k * da.x, pa.y + k * da.y), Pt::new(pb.x - k * db.x, pb.y - k * db.y), pb);
    }
}

/// Join open pieces whose ends touch (within `tol`) into longer paths,
/// closing any that come back to their start.
pub fn chain(pieces: Vec<Piece>, tol: f64) -> Vec<Piece> {
    let (mut closed, open): (Vec<Piece>, Vec<Piece>) = pieces.into_iter().filter(|p| p.nodes.len() >= 2).partition(|p| p.closed);
    let key = |p: Pt| ((p.x / tol).round() as i64, (p.y / tol).round() as i64);
    // endpoint index: grid cell → (piece, is_start)
    let mut grid: HashMap<(i64, i64), Vec<(usize, bool)>> = HashMap::new();
    for (i, p) in open.iter().enumerate() {
        grid.entry(key(p.start())).or_default().push((i, true));
        grid.entry(key(p.end())).or_default().push((i, false));
    }
    let mut used = vec![false; open.len()];
    let find = |pt: Pt, used: &Vec<bool>, grid: &HashMap<(i64, i64), Vec<(usize, bool)>>| -> Option<(usize, bool)> {
        let (kx, ky) = key(pt);
        for dx in -1..=1 {
            for dy in -1..=1 {
                if let Some(v) = grid.get(&(kx + dx, ky + dy)) {
                    for &(i, is_start) in v {
                        let q = if is_start { open[i].start() } else { open[i].end() };
                        if !used[i] && q.dist(pt) <= tol {
                            return Some((i, is_start));
                        }
                    }
                }
            }
        }
        None
    };
    for i in 0..open.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut cur = open[i].clone();
        // grow forwards, then backwards
        for pass in 0..2 {
            loop {
                if cur.start().dist(cur.end()) <= tol && cur.nodes.len() > 2 {
                    break;
                }
                let Some((j, at_start)) = find(cur.end(), &used, &grid) else { break };
                used[j] = true;
                let next = if at_start { open[j].clone() } else { open[j].reversed() };
                let last = cur.nodes.last_mut().unwrap();
                last.out = next.nodes[0].out;
                cur.nodes.extend_from_slice(&next.nodes[1..]);
            }
            if pass == 0 {
                cur = cur.reversed();
            }
        }
        cur = cur.reversed(); // restore the original direction
        cur.close_if_ends_meet(tol);
        closed.push(cur);
    }
    closed
}

pub fn to_path(p: &Piece) -> Path {
    let curved = p.nodes.iter().any(|n| n.cin.is_some() || n.out.is_some());
    let pts = flatten_nodes(&p.nodes, p.closed, 0.02);
    Path { pts, closed: p.closed, nodes: curved.then(|| p.nodes.clone()) }
}

/// Map raw Y-up pieces (already in mm) to design space: flip Y and move the
/// artwork's top-left to (0, 0). Returns (groups, width, height).
pub fn finish(groups: Drawn, chain_tol: Option<f64>) -> (Vec<(String, Vec<Path>, Option<String>)>, f64, f64) {
    let mut gs: Drawn =
        groups.into_iter().map(|(k, c, v)| (k, c, if let Some(t) = chain_tol { chain(v, t) } else { v })).collect();
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for (_, _, ps) in &gs {
        for p in ps {
            for q in flatten_nodes(&p.nodes, p.closed, 0.05) {
                x0 = x0.min(q.x);
                y0 = y0.min(q.y);
                x1 = x1.max(q.x);
                y1 = y1.max(q.y);
            }
        }
    }
    if !x0.is_finite() {
        return (vec![], 0.0, 0.0);
    }
    let t = Affine::new(1.0, 0.0, 0.0, -1.0, -x0, y1);
    for (_, _, ps) in &mut gs {
        for p in ps.iter_mut() {
            p.map(&t);
        }
    }
    let out = gs.into_iter().filter(|(_, _, ps)| !ps.is_empty()).map(|(k, c, ps)| (k, ps.iter().map(to_path).collect(), c.map(hex))).collect();
    (out, x1 - x0, y1 - y0)
}

pub fn summarize_skipped(skipped: &BTreeMap<String, usize>, what: &str) -> Option<String> {
    if skipped.is_empty() {
        return None;
    }
    let list: Vec<String> = skipped.iter().map(|(k, n)| format!("{n} {k}")).collect();
    Some(format!("Skipped {} ({}).", list.join(", "), what))
}
