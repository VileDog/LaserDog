// Photos of results in the Material Library (issue 69, the user 2026-12-19): each setting keeps photos of what it did,
// with a note and the settings it was taken with. The pictures are JPEG files in the app's data folder
// (src-tauri/src/material_photos.rs); the library only holds their ids. Exports and laser backups carry them along;
// sharing a laser never does (sharedLasers.ts picks what it sends).
import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";
import type { CutSettings, MaterialEntry } from "./library";

export interface MaterialPhoto {
  id: string;
  note: string;
  taken: string;
  /** the main settings the photo shows, as they were then */
  shows?: Partial<CutSettings>;
  /** only in an export or a backup: the picture itself, a JPEG in base64 */
  data?: string;
}

/** Longest side kept, px: enough to read a test card's labels, at a few hundred KB. */
const SIDE = 1600;
const SHOWS = ["mode", "speed", "powerMax", "passes", "interval"] as const;

let seq = 0;
const photoId = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`;

export const showsOf = (s: CutSettings): Partial<CutSettings> => Object.fromEntries(SHOWS.map((k) => [k, s[k]]));
/** The setting was changed after the photo was taken. */
export const changedSince = (p: MaterialPhoto, s: CutSettings) => !!p.shows && SHOWS.some((k) => p.shows![k] !== s[k] && (k !== "interval" || s.mode !== "line"));

const urls = new Map<string, Promise<string>>();
const asUrl = (b64: string) => `data:image/jpeg;base64,${b64}`;
/** The picture, for an <img>. */
export function photoUrl(id: string): Promise<string> {
  let u = urls.get(id);
  if (!u) {
    u = invoke<string>("material_photo_load", { id }).then(asUrl);
    u.catch(() => urls.delete(id));
    urls.set(id, u);
  }
  return u;
}

/** Turned upright and no larger than it needs to be. Drawing it anew also leaves out what the phone or camera wrote
 *  into the file, such as where it was taken. */
function jpegOf(src: HTMLImageElement | HTMLVideoElement): string {
  const [w, h] = src instanceof HTMLVideoElement ? [src.videoWidth, src.videoHeight] : [src.naturalWidth, src.naturalHeight];
  if (!w || !h) throw new Error(t("That picture is empty."));
  const k = Math.min(1, SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k));
  c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; // under a see-through PNG
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

/** Stores a picture; the library still has to be told about it. */
export async function storePhoto(src: HTMLImageElement | HTMLVideoElement, settings: CutSettings): Promise<MaterialPhoto> {
  const b64 = jpegOf(src);
  const id = photoId();
  await invoke("material_photo_save", { id, b64 });
  urls.set(id, Promise.resolve(asUrl(b64)));
  return { id, note: "", taken: new Date().toISOString(), shows: showsOf(settings) };
}

export const PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "heic", "heif"];

export async function readPicture(path: string): Promise<HTMLImageElement> {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (!PHOTO_EXTENSIONS.includes(ext)) throw new Error(t("Pick a photo: a JPEG, PNG, WebP or HEIC file."));
  const b64 = await invoke<string>("read_file_b64", { path });
  const img = new Image();
  img.src = `data:image/${ext === "jpg" ? "jpeg" : ext};base64,${b64}`;
  try {
    await img.decode();
  } catch {
    throw new Error(ext.startsWith("hei") ? t("This computer can't open HEIC photos. Save it as a JPEG first.") : t("That photo couldn't be opened."));
  }
  return img;
}

/** Delete the files of photos no setting has any more. */
export function forgetPhotos(gone: MaterialPhoto[] | undefined, left: MaterialEntry[]) {
  const used = new Set(left.flatMap((e) => e.photos ?? []).map((p) => p.id));
  for (const p of gone ?? []) {
    if (used.has(p.id)) continue;
    urls.delete(p.id);
    invoke("material_photo_delete", { id: p.id }).catch(() => {});
  }
}

/** For an export or a backup: the settings with their pictures in them. One that can't be read is left out. */
export async function packPhotos(entries: MaterialEntry[]): Promise<MaterialEntry[]> {
  return Promise.all(entries.map(async (e) => {
    if (!e.photos?.length) return e;
    const photos = await Promise.all(e.photos.map((p) => photoUrl(p.id).then((u) => ({ ...p, data: u.split(",")[1] }), () => null)));
    return { ...e, photos: photos.filter((p) => p !== null) };
  }));
}

/** Settings read from a file: their pictures are stored under new ids, whatever the file calls them. */
export function unpackPhotos(entries: MaterialEntry[], onError: (e: string) => void): MaterialEntry[] {
  return entries.map(({ photos, ...e }) => {
    if (!Array.isArray(photos)) return e;
    const kept: MaterialPhoto[] = [];
    for (const p of photos) {
      // a JPEG's first three bytes
      if (typeof p?.data !== "string" || !p.data.startsWith("/9j/")) continue;
      const id = photoId();
      urls.set(id, Promise.resolve(asUrl(p.data)));
      invoke("material_photo_save", { id, b64: p.data }).catch((x) => onError(String(x)));
      kept.push({ id, note: typeof p.note === "string" ? p.note : "", taken: typeof p.taken === "string" ? p.taken : "", ...(p.shows && typeof p.shows === "object" ? { shows: p.shows } : {}) });
    }
    return kept.length ? { ...e, photos: kept } : e;
  });
}
