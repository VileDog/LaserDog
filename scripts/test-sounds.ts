// Sounds for the laser's events (src/lib/sounds.ts): npm run -s test-sounds
import { SOUND_EVENTS, soundFor, toneFor, type SoundPrefs } from "../src/lib/sounds";
let bad = 0;
const ok = (c: boolean, what: string) => { if (!c) { bad++; console.log("✗ " + what); } };
const p: SoundPrefs = { soundsOn: false, soundVolume: 60, soundEvents: {}, soundFiles: {} };
ok(SOUND_EVENTS.every((e) => soundFor(p, e) === null), "off by default: no sounds");
const on = { ...p, soundsOn: true };
ok(SOUND_EVENTS.every((e) => { const s = soundFor(on, e); return !!s && "tone" in s && s.tone.length > 0; }), "on: every event has PiLight's tone");
ok(soundFor({ ...on, soundEvents: { done: false } }, "done") === null, "an event switched off is quiet");
ok(soundFor({ ...on, soundEvents: { done: false } }, "start") !== null, "the others still play");
ok(soundFor({ ...on, soundVolume: 0 }, "start") === null, "volume 0 is quiet");
const f = soundFor({ ...on, soundFiles: { done: "/x/done.wav" } }, "done");
ok(!!f && "file" in f && f.file === "/x/done.wav", "the user's own file plays instead");
ok(new Set(SOUND_EVENTS.map((e) => JSON.stringify(toneFor(e)))).size === SOUND_EVENTS.length, "each event sounds different");
ok(SOUND_EVENTS.every((e) => toneFor(e).reduce((s, [, l]) => s + l, 0) < 1.2), "every tone is short");
console.log(bad ? `${bad} check(s) failed` : "All sound checks passed.");
process.exit(bad ? 1 : 0);
