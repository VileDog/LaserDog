/** Helvetica, or the look-alike this computer has instead, with the same letter widths: Arial on Windows,
 *  Liberation Sans or Nimbus Sans on Linux and a Raspberry Pi (the user, 2026-12-20). */
const SANS = ["Helvetica", "Arial", "Liberation Sans", "Nimbus Sans", "FreeSans", "DejaVu Sans"];
export const pickSans = (installed: string[]) => SANS.find((f) => installed.includes(f)) ?? "Helvetica";

let sans = "Helvetica";
/** PiLight's plain font on this computer (Helvetica until the font list has been read). */
export const sansFont = () => sans;
export const setSansFont = (f: string) => void (sans = f);
