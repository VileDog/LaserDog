// The font list's rows: only the ones on screen are drawn, and each gets its own typeface in turn. Loading a typeface
// holds up the whole window, so with hundreds of fonts, all at once froze it for minutes (issue 127).

/** Height of a row, px: the same for every font, however tall its letters, so a row's place is known without drawing it. */
export const FONT_ROW = 28;

/** The rows to draw for a list scrolled this far: those in view and a few either side. [from, to) */
export function rowsInView(scrollTop: number, height: number, n: number, spare = 4): [number, number] {
  const from = Math.max(0, Math.min(n, Math.floor(scrollTop / FONT_ROW) - spare));
  return [from, Math.max(from, Math.min(n, Math.ceil((scrollTop + height) / FONT_ROW) + spare))];
}

/** Where to scroll so row i is in view, moving as little as possible. */
export function scrollToRow(i: number, scrollTop: number, height: number): number {
  const top = i * FONT_ROW;
  return top < scrollTop ? top : top + FONT_ROW > scrollTop + height ? top + FONT_ROW - height : scrollTop;
}

/**
 * Load these fonts a few at a time, `ready` after each batch, with a pause between batches for clicks and typing. A batch
 * ends once it has taken `budget` ms; one slow font is a batch of its own. Returns a function that stops it.
 */
export function loadInTurn(
  fonts: string[], load: (f: string) => void, ready: (batch: string[]) => void,
  { wait = 60, pause = 16, budget = 10, now = () => performance.now(), later = (f: () => void, ms: number): (() => void) => { const h = setTimeout(f, ms); return () => clearTimeout(h); } } = {},
): () => void {
  let i = 0, cancel = () => {};
  const step = () => {
    const t0 = now(), from = i;
    while (i < fonts.length && (i === from || now() - t0 < budget)) load(fonts[i++]);
    ready(fonts.slice(from, i));
    if (i < fonts.length) cancel = later(step, pause);
  };
  if (fonts.length) cancel = later(step, wait); // not while the list is flying past
  return () => cancel();
}
