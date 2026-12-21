// The laser's event sounds with the saved preferences (sounds.ts has the rules).
import { api } from "./api";
import { getPrefs } from "./prefs";
import { playSound, type SoundEvent } from "./sounds";

export const sound = (e: SoundEvent) => void playSound(getPrefs(), e, { readFile: api.readB64 });
