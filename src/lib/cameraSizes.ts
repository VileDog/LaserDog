// The picture sizes a USB camera can be asked for. Many bed cameras have a 4:3 sensor and cut the top and bottom off for
// the wide sizes, so those miss part of the bed (PiLight#185). A browser says how large a camera's picture can be, but not
// which sizes it has: asked for one it hasn't, it gives the nearest, and the align window shows what came.

export const DEFAULT_SIZE = "1920x1080";
const TALL = ["3264x2448", "2592x1944", "2048x1536", "1600x1200", "1280x960", "640x480"];
const WIDE = ["3840x2160", "2560x1440", DEFAULT_SIZE, "1280x720"];
export const CAMERA_SIZES: readonly string[] = [...WIDE, ...TALL];

export const sizeOf = (s: string) => { const [w, h] = s.split("x").map(Number); return { w, h }; };
export const sizeLabel = (s: string) => `${s.replace("x", " × ")} (${TALL.includes(s) ? "4:3" : "16:9"})`;

/** The sizes to offer for a camera whose picture is at most `max` (unknown: all of them), with the one in use. */
export const sizesFor = (max: { w: number; h: number } | null, inUse: string): string[] =>
  CAMERA_SIZES.filter((s) => s === inUse || !max || (sizeOf(s).w <= max.w && sizeOf(s).h <= max.h));

/** The sizes to try in turn: `size`, then up to two smaller of its shape (the bed as it was lined up), then the smallest. */
export function sizesToTry(size: string): string[] {
  const shape = TALL.includes(size) ? TALL : WIDE;
  return [...new Set([...shape.slice(shape.indexOf(size)).slice(0, 3), "640x480"])];
}
