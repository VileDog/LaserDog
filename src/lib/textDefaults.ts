import type { Prefs } from "./prefs";
import type { TextSpec } from "./types";

/** Reusable typography only. Content, placement and path geometry stay on the object. */
export function textStylePrefs(text: TextSpec): Pick<Prefs, "textFont" | "textSize" | "textBold" | "textItalic" | "textMore"> {
  return {
    textFont: text.font, textSize: text.size, textBold: text.bold, textItalic: text.italic,
    textMore: {
      optimized: text.optimized, orientation: text.orientation, align: text.align,
      lineSpacing: text.lineSpacing, letterSpacing: text.letterSpacing,
    },
  };
}

export function defaultText(p: Prefs): TextSpec {
  const m = p.textMore ?? {};
  return {
    content: "LaserDog", font: p.textFont, size: p.textSize, bold: p.textBold, italic: p.textItalic,
    ...(m.optimized !== undefined ? { optimized: m.optimized } : {}),
    ...(m.orientation ? { orientation: m.orientation } : {}),
    ...(m.align ? { align: m.align } : {}),
    ...(m.lineSpacing !== undefined ? { lineSpacing: m.lineSpacing } : {}),
    ...(m.letterSpacing !== undefined ? { letterSpacing: m.letterSpacing } : {}),
  };
}
