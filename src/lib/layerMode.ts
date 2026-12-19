// The layer types people pick from: Cut, Line, Fill, Image, plus Tool. Cut is a line (`mode: "line"` with
// `cut: true`) with Kerf offset, which the planner only makes up for on Cut layers (crates/core/src/kerf.rs; the user,
// 2026-12-15; Cut and Score had been merged into Line on 2026-12-08). Fill was Engrave until 2026-12-07. A score in an older library keeps "Score" in its name (`fromOperation`, `normalizeEntry`). The offset pattern (offsetFill: tracing the outline
// inward instead of scanning) is a Fill layer option, not a type: it's how the area is filled, not a material
// setting, so the library neither stores nor applies it. The same names are used on layers and in the library.
import type { Layer } from "./types";
import { t } from "./i18n";

export type ModeChoice = "cut" | "line" | "fill" | "image" | "tool";

export const MODE_CHOICES: [ModeChoice, string, string][] = [
  ["cut", "Cut", "Goes through the material. Kerf offset makes up for the width the beam burns away, so parts come out the size you drew"],
  ["line", "Line", "Marks or scores right along the lines. Use Cut for a layer that goes through the material"],
  ["fill", "Fill", "Engrave the inside of closed shapes"],
  ["image", "Image", "Engrave a picture"],
  ["tool", "Tool", "Shown on the design (guides, jigs, notes) but never engraved"],
];

type ModeFields = Pick<Layer, "mode" | "cut">;

export const modeChoice = (l: ModeFields): ModeChoice => (l.mode === "line" && l.cut ? "cut" : l.mode);

/** The fields a type sets on a layer (the offset pattern stays as it is). */
export const modePatch = (c: ModeChoice): ModeFields => (c === "cut" ? { mode: "line", cut: true } : { mode: c, cut: undefined });

/** "Line", "Fill"… for a layer or a library entry's settings, in English: it's also written into shared laser
 *  files and read back by `fromOperation`. Show `modeName` instead. */
export const modeLabel = (l: ModeFields) => MODE_CHOICES.find(([c]) => c === modeChoice(l))![1];

/** A type's name and what it does, in the interface language (for showing only). */
export const modeText = (c: ModeChoice): string =>
  ({ cut: t("Cut||layer type"), line: t("Line||layer type"), fill: t("Fill||layer type"), image: t("Image"), tool: t("Tool") })[c];
export const modeHint = (c: ModeChoice): string =>
  ({
    cut: t("Goes through the material. Kerf offset makes up for the width the beam burns away, so parts come out the size you drew"),
    line: t("Marks or scores right along the lines. Use Cut for a layer that goes through the material"),
    fill: t("Engrave the inside of closed shapes"),
    image: t("Engrave a picture"),
    tool: t("Shown on the design (guides, jigs, notes) but never engraved"),
  })[c];
/** `modeLabel` in the interface language. */
export const modeName = (l: ModeFields) => modeText(modeChoice(l));

/** Words that only name the type, taken out of an old free-text operation. */
const TYPE_WORDS = /\b(cut|cutting|engrave|engraving|fill|line|image|photo|picture|offset|setting|default)\b/gi;

/** An old free-text operation ("Score", "Deep engrave", "color blue") → the short name left once the type words are
 *  taken out ("Score", "Deep", "Color blue"; "" for plain "Cut"). Score stays in the name: it says what the line
 *  setting is for, now that Cut and Score are one type. */
export function fromOperation(op: string | undefined): { name: string } {
  const rest = (op ?? "").trim().replace(/^(line|cut|fill)\s*·\s*/i, "").replace(TYPE_WORDS, " ").replace(/\s+/g, " ").trim().replace(/^\((.*)\)$/, "$1");
  return { name: rest ? rest[0].toUpperCase() + rest.slice(1) : "" };
}
