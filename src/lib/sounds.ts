// Sounds for the laser's events (PiLight#112, the user, 2026-12-21): connected, a job starting, done, paused, stopped,
// and errors or alarms. Each can be on or off, and play PiLight's own tone or a sound file the user picked.
// Pure where it can be (`toneFor`, `soundFor`), so scripts/test-sounds.ts runs it with node.

export type SoundEvent = "connect" | "start" | "done" | "pause" | "stop" | "error";
export const SOUND_EVENTS: SoundEvent[] = ["connect", "start", "done", "pause", "stop", "error"];

export interface SoundPrefs {
  /** all sounds; off by default */
  soundsOn: boolean;
  /** 0–100 */
  soundVolume: number;
  /** each event: on unless it's here as false */
  soundEvents: Record<string, boolean>;
  /** each event's own sound file (a WAV, MP3, OGG… the user picked); none = PiLight's tone */
  soundFiles: Record<string, string>;
}

/** PiLight's own tone for an event: notes as [frequency Hz, length s], played one after the other. */
export function toneFor(e: SoundEvent): [number, number][] {
  switch (e) {
    case "connect": return [[660, 0.09], [880, 0.12]];
    case "start": return [[523, 0.08], [659, 0.08], [784, 0.14]];
    case "done": return [[784, 0.1], [659, 0.1], [784, 0.1], [1047, 0.26]];
    case "pause": return [[587, 0.12], [587, 0.12]];
    case "stop": return [[523, 0.12], [392, 0.22]];
    case "error": return [[330, 0.18], [247, 0.18], [330, 0.18], [247, 0.3]];
  }
}

/** What to play for an event, or null for nothing. */
export function soundFor(p: SoundPrefs, e: SoundEvent): { file: string } | { tone: [number, number][] } | null {
  if (!p.soundsOn || p.soundEvents[e] === false || p.soundVolume <= 0) return null;
  const file = p.soundFiles[e];
  return file ? { file } : { tone: toneFor(e) };
}

/** The same sound isn't repeated within this long (an alarm reported twice, a stop that also ends a job). */
const QUIET_MS = 1500;
const lastPlayed = new Map<SoundEvent, number>();
let ctx: AudioContext | null = null;

/** Play an event's sound, if it's on. Never throws: a sound is only ever a nice extra. */
export async function playSound(p: SoundPrefs, e: SoundEvent, opts?: { test?: boolean; readFile?: (path: string) => Promise<string> }) {
  const what = opts?.test ? (p.soundFiles[e] ? { file: p.soundFiles[e] } : { tone: toneFor(e) }) : soundFor(p, e);
  if (!what) return;
  const now = Date.now();
  if (!opts?.test && now - (lastPlayed.get(e) ?? 0) < QUIET_MS) return;
  lastPlayed.set(e, now);
  const vol = Math.max(0, Math.min(100, p.soundVolume)) / 100;
  try {
    if ("file" in what && opts?.readFile) {
      const b64 = await opts.readFile(what.file);
      const a = new Audio(`data:${mimeOf(what.file)};base64,${b64}`);
      a.volume = vol;
      await a.play();
      return;
    }
    const tone = "tone" in what ? what.tone : toneFor(e);
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    let t = ctx.currentTime + 0.02;
    for (const [hz, len] of tone) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = hz;
      // a soft start and end, so the notes don't click
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.35 * vol, t + 0.01);
      g.gain.setValueAtTime(0.35 * vol, t + len - 0.03);
      g.gain.linearRampToValueAtTime(0, t + len);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + len + 0.01);
      t += len + 0.02;
    }
  } catch {
    /* no sound device, a file that's gone or won't play */
  }
}

export const SOUND_FILE_TYPES = ["wav", "mp3", "ogg", "m4a", "aac", "flac"];

function mimeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac" }[ext] ?? "audio/wav";
}
