// Run the actual project and recovery flows, substituting only native I/O.
import assert from "node:assert/strict";
let destination: string | null = null;
let answer = "Cancel";
let suggested = "";
const files = new Map<string, string>();
const data = new Map<string, string>();
const invoke = async (command: string, args: any) => {
  switch (command) {
    case "plugin:dialog|message": return answer;
    case "plugin:dialog|save":
      suggested = args.options.defaultPath;
      return destination;
    case "write_text_file": files.set(args.path, args.contents); break;
    case "read_text_file": return files.get(args.path);
    case "appdata_save": data.set(args.name, args.json); break;
    case "appdata_load": return data.get(args.name) ?? "";
  }
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, { __TAURI_INTERNALS__: {
    invoke, transformCallback: () => 1,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  } }),
});
const S = await import("../src/lib/store");
const P = await import("../src/lib/actions/project");
const G = await import("../src/lib/geom");
const { selectionFrame } = await import("../src/lib/selectionFrame");
const doc = S.getState().doc;
function page(id: string, angle: number) {
  const shape = { kind: "vector" as const, id, name: id, layerId: doc.layers[0].id,
    paths: [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 10 }] }] };
  return { id, name: id, doc: { ...doc, items: [G.rotateAbout(shape, 20, 5, angle)] } };
}
const frame = () => selectionFrame(S.getState().doc.items)!;
S.setPages([page("A", -13), page("B", 37)], "B");
const original = frame();
const geometry = JSON.stringify(S.getState().doc.items);
destination = "box.LZDG";
assert.ok(await P.saveProject());
assert.ok(suggested.endsWith(".lzdg"));
const raw = files.get(destination)!;
const saved = JSON.parse(raw);
assert.equal(saved.app, "LaserDog");
assert.equal(saved.version, "1.0");
assert.equal(saved.doc.items[0].frameAngle, 37);
assert.equal(saved.pages[0].doc.items[0].frameAngle, -13);
assert.equal(JSON.stringify(S.getState().doc.items), geometry);
await P.newProject();
await P.openProjectFile(destination);
assert.equal(S.getState().pageId, "B");
assert.deepEqual(frame(), original);
assert.equal(JSON.stringify(S.getState().doc.items), geometry, "no double rotation or stale frame data in paths");
assert.equal(G.frameAngle(S.allPages()[0].doc.items[0]), -13);
destination = null;
assert.ok(await P.saveProject(), "ordinary Save reuses the native path without another dialog");
assert.equal(JSON.parse(files.get("box.LZDG")!).doc.items[0].frameAngle, 37);
destination = "box.LZDG";
files.set("future.lzdg", JSON.stringify({ ...saved, version: "2.0" }));
await P.openProjectFile("future.lzdg");
assert.equal(S.getState().projectPath, destination, "unsupported format does not replace the current project");

destination = "copy.pilight";
assert.equal(await P.saveProject(true), false);
assert.ok(!files.has(destination) && S.getState().projectPath === "box.LZDG");
answer = "Save";
assert.ok(await P.saveProject(true));
const legacy = files.get(destination)!;
assert.equal(JSON.parse(legacy).app, "PiLight");
assert.equal(JSON.parse(legacy).version, 1);
assert.ok(!legacy.includes("frameAngle"));
assert.equal(JSON.stringify(JSON.parse(legacy).doc.items), geometry);
await P.newProject();
await P.openProjectFile(destination);
assert.equal(frame().angle, 0);
destination = "copy.lzdg";
assert.ok(await P.saveProject());
assert.equal(suggested, destination);
assert.equal(files.get("copy.pilight"), legacy);
assert.equal(JSON.parse(files.get(destination)!).app, "LaserDog");

S.setPages([page("C", 61)], "C");
S.setState({ dirty: true });
await P.autosaveTick();
const session = JSON.parse(data.get("autosave.lzdg")!);
assert.equal(session.tabs[0].project.doc.items[0].frameAngle, 61);
data.set("autosave.pilight", legacy); // a previous installation can leave both files
S.setPages([page("D", 0)], "D");
answer = "Recover";
await P.offerRecovery();
assert.equal(frame().angle, 61);
assert.ok(S.getState().dirty);
data.clear();
data.set("autosave.pilight", legacy);
await P.offerRecovery();
assert.equal(S.getState().pageId, "B", "pre-upgrade recovery still works");
console.log("LaserDog 1.0 project, frame, compatibility and recovery checks passed.");
