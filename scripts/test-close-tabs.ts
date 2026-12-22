// Exercise the real tab-close flow with simulated native dialogs and writes.
let choice = "Keep editing";
let file: string | null = null;
let failWrite = false;
let writes: { path: string; contents: string }[] = [];
let buttons: unknown;
const invoke = async (command: string, args: any) => {
  if (command === "plugin:dialog|message") { buttons = args.buttons; return choice; }
  if (command === "plugin:dialog|save") return file;
  if (command === "write_text_file") {
    if (failWrite) throw new Error("Write failed");
    writes.push(args);
  }
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, { __TAURI_INTERNALS__: {
    invoke, transformCallback: () => 1,
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  } }),
});
const check = (ok: unknown, label: string) => { if (!ok) throw new Error(label); };
const S = await import("../src/lib/store");
const T = await import("../src/lib/tabs");
const front = S.getState().tabId;
const target = T.newLaserTab()!;
S.commit({ ...S.getState().doc, items: [{ kind: "vector", id: "shape", layerId: S.getState().doc.layers[0].id, paths: [] }] });
S.switchTab(front);

check(!(await T.closeTabAsking(target)), "Keep editing cancels closing");
check(S.getState().tabs.includes(target), "Cancelled tab remains open");
check(JSON.stringify(buttons).includes("Save and close"), "Save and close is offered");
choice = "Save and close";
check(!(await T.closeTabAsking(target)), "Cancelling Save As keeps the tab open");
check(S.getState().tabId === front && S.tabState(target)?.dirty, "Focus and unsaved work are retained");
file = "test.pilight";
failWrite = true;
check(!(await T.closeTabAsking(target)), "A failed write keeps the tab open");
failWrite = false;
check(await T.closeTabAsking(target), "A successful save closes the target tab");
check(writes.length === 1 && writes[0].path === file && JSON.parse(writes[0].contents).doc.items[0].id === "shape", "The target design was saved");
check(S.getState().tabId === front && !S.getState().tabs.includes(target), "The original tab stays in front");

const other = T.newLaserTab()!;
S.commit({ ...S.getState().doc, items: [{ kind: "vector", id: "other", layerId: S.getState().doc.layers[0].id, paths: [] }] });
choice = "Close without saving";
check(await T.closeTabAsking(other) && writes.length === 1, "Discard closes without writing");
console.log("All close-tab dialog checks passed.");
