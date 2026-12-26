// A held arrow keeps the head moving until it's let go (the user, 2026-12-25, PiLight#178). It's sent as many short jogs,
// a quarter of a second ahead at most, never as one long one: if the release is missed, or PiLight stops, so does the head.

/** each short jog lasts this long, ms */
export const CHUNK_MS = 100;
/** how far ahead of the clock they're sent, ms: less and the head stutters, more and it runs on after the release */
export const AHEAD_MS = 250;

export interface HoldPlan {
  /** what's sent lasts until then, ms */
  until: number;
  /** gone so far, mm */
  gone: number;
}

/** How many short jogs to send now, and the plan after them. `most`: the furthest one hold goes, mm. */
export function nextChunks(p: HoldPlan, now: number, feed: number, most: number, mm = chunkMm(feed)): { n: number; plan: HoldPlan } {
  if (!Number.isFinite(mm) || mm <= 0) return { n: 0, plan: p };
  let until = Math.max(p.until, now), gone = p.gone, n = 0;
  while (until < now + AHEAD_MS && gone + mm <= most) {
    until += CHUNK_MS;
    gone += mm;
    n++;
  }
  return { n, plan: { until, gone } };
}

/** One short jog, mm, at `feed` mm/min. */
export const chunkMm = (feed: number) => (feed / 60) * (CHUNK_MS / 1000);
