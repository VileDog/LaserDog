import type { TextSpec } from "./types";
import type { Prefs } from "./prefs";

type TextStyle = Pick<TextSpec, "font" | "size" | "bold" | "italic" | "optimized" | "orientation" | "align" | "lineSpacing" | "letterSpacing">;

/** Copy only reusable typography. Text content, placement and path geometry belong to the object. */
export function textStyle(text: TextSpec): TextStyle {
  return {
    font: text.font, size: text.size, bold: text.bold, italic: text.italic,
    ...(text.optimized !== undefined ? { optimized: text.optimized } : {}),
    orientation: text.orientation, align: text.align,
    lineSpacing: text.lineSpacing, letterSpacing: text.letterSpacing,
  };
}

export function createTextDefaults() {
  let last: TextStyle | undefined;
  let base: string | undefined;
  function defaults(p: Prefs): TextStyle {
    const key = JSON.stringify([p.textFont, p.textSize, p.textBold, p.textItalic]);
    // An explicit change in Preferences takes precedence over the remembered style.
    if (key !== base) { base = key; last = undefined; }
    return last ?? { font: p.textFont, size: p.textSize, bold: p.textBold, italic: p.textItalic };
  }
  return {
    get(p: Prefs): TextSpec { return { content: "PiLight", ...defaults(p) }; },
    remember(p: Prefs, text: TextSpec) { defaults(p); last = textStyle(text); },
  };
}
