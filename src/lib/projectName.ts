// What a design is called: its project file's name, or, before it's saved, the name of the LightBurn project it came from.
type Named = { projectPath: string | null; projectName: string | null };

const base = (path: string) => (path.split(/[\\/]/).pop() || path).replace(/\.[^.]+$/, "");

/** The design's name without an ending, or null for one that has none yet. */
export const designName = (s: Named): string | null => (s.projectPath ? base(s.projectPath) : s.projectName);

/** The name for a design opened from this file, which Save won't write to (a LightBurn project). */
export const nameFrom = (path: string): string | null => base(path).trim() || null;
