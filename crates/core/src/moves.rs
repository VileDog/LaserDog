//! A section's moves: written out, or made as they're read. A relief is tens of millions of moves (a 40 mm coin of 256
//! slices at 0.01 mm: 23 million, 1 GB as a list), so past `plan::HELD_MOVES` a picture's passes are kept as the
//! prepared picture and its scan (`scan::PictureScan`), and each reader gets the moves a few rows at a time.

use std::sync::Arc;

use crate::plan::Mv;
use crate::scan::{PictureScan, ScanRun};

#[derive(Clone)]
struct Part {
    source: Source,
    places: Vec<Place>,
}

#[derive(Clone)]
enum Source {
    List(Arc<Vec<Mv>>),
    Scan(Arc<PictureScan>),
}

/// How a part's moves are placed after planning, in the order it was asked for.
#[derive(Clone, Copy, Debug)]
enum Place {
    Shift(f64, f64),
    /// x and y swapped
    Swap,
    /// turned half round in a field this wide and high
    HalfTurn(f64, f64),
}

impl Place {
    fn of(self, mv: Mv) -> Mv {
        match self {
            Place::Shift(dx, dy) => Mv { x: mv.x + dx, y: mv.y + dy, ..mv },
            Place::Swap => Mv { x: mv.y, y: mv.x, ..mv },
            Place::HalfTurn(w, h) => Mv { x: w - mv.x, y: h - mv.y, ..mv },
        }
    }
}

/// What a run of moves adds up to, for readers that would otherwise go through all of them first.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Sum {
    pub len: usize,
    pub first: Option<Mv>,
    pub last: Option<Mv>,
    /// the highest power that burns (0: nothing does)
    pub max_power: f64,
}

impl Sum {
    pub fn add(&mut self, moves: &[Mv]) {
        self.len += moves.len();
        self.first = self.first.or(moves.first().copied());
        self.last = moves.last().copied().or(self.last);
        self.max_power = moves.iter().filter(|mv| !mv.rapid).map(|mv| mv.power).fold(self.max_power, f64::max);
    }
    fn join(&mut self, o: &Sum) {
        self.len += o.len;
        self.first = self.first.or(o.first);
        self.last = o.last.or(self.last);
        self.max_power = self.max_power.max(o.max_power);
    }
}

/// Moves in order. Cloning one is cheap: the parts are shared.
#[derive(Clone, Default)]
pub struct Moves {
    parts: Vec<Part>,
    sum: Sum,
}

impl std::fmt::Debug for Moves {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} moves", self.sum.len)
    }
}

impl From<Vec<Mv>> for Moves {
    fn from(v: Vec<Mv>) -> Self {
        let mut m = Moves::default();
        m.push_list(v);
        m
    }
}

impl Moves {
    pub fn len(&self) -> usize {
        self.sum.len
    }
    pub fn is_empty(&self) -> bool {
        self.sum.len == 0
    }
    pub fn first(&self) -> Option<Mv> {
        self.sum.first
    }
    pub fn last(&self) -> Option<Mv> {
        self.sum.last
    }
    /// The highest power among the moves that burn; 0 when none does.
    pub fn max_power(&self) -> f64 {
        self.sum.max_power
    }
    pub fn burns(&self) -> bool {
        self.sum.max_power > 0.0
    }
    /// All of them as one list: for readers that go back and forth (never for a job past `plan::MAX_MOVES`).
    pub fn list(&self) -> std::borrow::Cow<'_, [Mv]> {
        match &self.parts[..] {
            [Part { source: Source::List(l), places }] if places.is_empty() => std::borrow::Cow::Borrowed(l),
            _ => std::borrow::Cow::Owned(self.iter().collect()),
        }
    }
    /// The first `n` of them.
    pub fn take(&self, n: usize) -> Moves {
        if n >= self.len() { self.clone() } else { self.iter().take(n).collect::<Vec<_>>().into() }
    }

    /// Put a move before all the others.
    pub(crate) fn lead_with(&mut self, mv: Mv) {
        let rest = std::mem::replace(self, vec![mv].into());
        self.sum.join(&rest.sum);
        self.parts.extend(rest.parts);
    }
    /// Add moves as they are.
    pub(crate) fn push_list(&mut self, v: Vec<Mv>) {
        if !v.is_empty() {
            self.sum.add(&v);
            self.parts.push(Part { source: Source::List(Arc::new(v)), places: vec![] });
        }
    }
    /// Add a picture's pass, `sum` being what its moves add up to.
    pub(crate) fn push_scan(&mut self, scan: PictureScan, sum: &Sum) {
        if sum.len > 0 {
            self.sum.join(sum);
            self.parts.push(Part { source: Source::Scan(Arc::new(scan)), places: vec![] });
        }
    }

    fn place(&mut self, p: Place) {
        self.parts.iter_mut().for_each(|part| part.places.push(p));
        self.sum.first = self.sum.first.map(|mv| p.of(mv));
        self.sum.last = self.sum.last.map(|mv| p.of(mv));
    }
    pub fn shift(&mut self, dx: f64, dy: f64) {
        self.place(Place::Shift(dx, dy));
    }
    pub fn swap_axes(&mut self) {
        self.place(Place::Swap);
    }
    pub fn half_turn(&mut self, w: f64, h: f64) {
        self.place(Place::HalfTurn(w, h));
    }

    pub fn iter(&self) -> Iter<'_> {
        Iter { parts: self.parts.iter(), places: &[], now: Now::Done }
    }
}

impl<'a> IntoIterator for &'a Moves {
    type Item = Mv;
    type IntoIter = Iter<'a>;
    fn into_iter(self) -> Iter<'a> {
        self.iter()
    }
}

enum Now<'a> {
    Done,
    List(std::slice::Iter<'a, Mv>),
    Scan(Box<ScanRun<'a>>, usize),
}

pub struct Iter<'a> {
    parts: std::slice::Iter<'a, Part>,
    places: &'a [Place],
    now: Now<'a>,
}

impl Iterator for Iter<'_> {
    type Item = Mv;
    fn next(&mut self) -> Option<Mv> {
        loop {
            let mv = match &mut self.now {
                Now::Done => None,
                Now::List(l) => l.next().copied(),
                Now::Scan(run, at) => {
                    if *at >= run.moves().len() {
                        *at = 0;
                        if !run.more() {
                            self.now = Now::Done;
                            continue;
                        }
                    }
                    *at += 1;
                    run.moves().get(*at - 1).copied()
                }
            };
            if let Some(mv) = mv {
                return Some(self.places.iter().fold(mv, |mv, p| p.of(mv)));
            }
            if matches!(self.now, Now::Scan(..)) {
                continue; // rows with nothing in them: on to the next
            }
            let part = self.parts.next()?;
            self.places = &part.places;
            self.now = match &part.source {
                Source::List(l) => Now::List(l.iter()),
                Source::Scan(s) => Now::Scan(Box::new(s.run()), 0),
            };
        }
    }
}

impl FromIterator<Mv> for Moves {
    fn from_iter<I: IntoIterator<Item = Mv>>(it: I) -> Self {
        it.into_iter().collect::<Vec<_>>().into()
    }
}
