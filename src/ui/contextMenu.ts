import { levelOf, objectsOf, pathTo, unitOf } from "../lib/groups";
// Right-click on the design: a native OS context menu for what was clicked.
// Items run the same commands as the main menus (handleMenu ids), so they
// behave exactly the same.
import { popupMenu } from "../lib/panelsWindow";
import { Menu, type IconMenuItemOptions, type MenuItemOptions, type PredefinedMenuItemOptions, type SubmenuOptions } from "@tauri-apps/api/menu";
import { Image } from "@tauri-apps/api/image";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import ICONS from "../lib/icons.json";
import { commit, toast, getState, selectedItems, setState } from "../lib/store";
import { guidesOf, placeGuide } from "../lib/guides";
import { canPaste, copiedSettings, copySettings, pasteSettings } from "../lib/layerSettings";
import { findLayer } from "../lib/subLayers";
import {
  breakAtNode, convertToBitmap, deleteNodes, deleteSegments, insertNodeAt, joinEnds, parseKey, segmentsSelected, setNodeKind, setSegmentKind, simplifyNodes, smoothSelection, toggleClosed,
  clearBooleanPreview, previewBoolean, fitsLayer, handleMenu, isCompound, removeMask, maskImage, maskPair, moveSelectionToLayer, pasteHasContent, putTextOnPath, editTextPath, takeTextOffPath, selectedGroup, textAndGuide, traceSelection, withGroups,
} from "../lib/actions";
import { nodesOf } from "../lib/bezier";
import type { Item, Pt } from "../lib/types";
import { editKind } from "./EditItemDialog";
import { fmtLen } from "../lib/units";
import { t } from "../lib/i18n";

type Entry = MenuItemOptions | IconMenuItemOptions | PredefinedMenuItemOptions | SubmenuOptions;
const SEP: PredefinedMenuItemOptions = { item: "Separator" };
const run = (id: string) => () => handleMenu(id);

// Weld / Subtract / Intersect / Exclude preview their result while highlighted in a menu (right-click or menu bar).
// The Mac reports the highlighted item's title (menu_hover.rs); elsewhere nothing arrives and menus act as before.
const BOOL_TITLES = () => ({ [t("Weld / Union")]: "union", [t("Subtract")]: "subtract", [t("Intersect")]: "intersect", [t("Exclude")]: "exclude" }) as const;
let hoverOp: string | null = null;
void (async () => {
  // the menu delegate class exists once the menu bar is made: try until it does
  for (let i = 0; i < 20 && !(await invoke<boolean>("watch_menu_highlight").catch(() => true)); i++) await new Promise((r) => setTimeout(r, 500));
  await listen<string | null>("menu-highlight", (e) => {
    const op = (e.payload && (BOOL_TITLES() as Record<string, "union" | "subtract" | "intersect" | "exclude">)[e.payload]) || null;
    if (op === hoverOp) return;
    hoverOp = op;
    if (op) void previewBoolean(op);
    else clearBooleanPreview();
  });
})();

// the toolbar icons, drawn by the app to suit a light or dark menu (cached per appearance)
const iconCache = new Map<string, Image | null>();
let iconDark = true;
async function loadIcons(dark: boolean) {
  if (iconDark !== dark) iconCache.clear();
  iconDark = dark;
  const missing = Object.keys(ICONS).filter((id) => !iconCache.has(id));
  await Promise.all(
    missing.map(async (id) => {
      try {
        const r = await invoke<[number[], number, number] | null>("menu_icon", { id, dark });
        iconCache.set(id, r ? await Image.new(new Uint8Array(r[0]), r[1], r[2]) : null);
      } catch {
        iconCache.set(id, null);
      }
    }),
  );
}
/** `{ icon }` when this command has one, so it can be spread into a menu item. */
const ic = (id: string): { icon?: Image } => {
  const im = iconCache.get(id);
  return im ? { icon: im } : {};
};

// the main menus' keys by command id (they change with Preferences ▸ Keyboard shortcuts), read when a menu opens
let menuKeys = new Map<string, string>();
const loadKeys = () =>
  invoke<[string, string, string][]>("menu_shortcuts").then((l) => { menuKeys = new Map(l.map(([id, , a]) => [id, a])); }).catch(() => {});
/** `{ accelerator }` when the main menu gives this command a key, so the right-click menu shows the same one. */
const key = (id: string): { accelerator?: string } => {
  const a = menuKeys.get(id);
  return a ? { accelerator: a } : {};
};

/** Read what a menu shows beside its items: the icons, for a light or dark menu, and the keys. */
const prepare = () => Promise.all([loadIcons(window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true), loadKeys()]);

/** Add a guideline, unless there's one there already. */
const addGuide = (axis: "x" | "y", at: number) => {
  const now = getState().doc, next = placeGuide(now, axis, null, at);
  if (next !== now) commit(next);
};
const removeGuides = (): Entry => ({ text: t("Remove All Guidelines"), action: () => commit({ ...getState().doc, guides: undefined }) });

/** Right-click on guideline `i` of the page. */
export async function showGuideMenu(i: number) {
  const g = guidesOf(getState().doc)[i];
  if (!g) return;
  const items: Entry[] = [{ text: t("Remove Guideline"), action: () => commit(placeGuide(getState().doc, g.axis, i, null)) }];
  if (guidesOf(getState().doc).length > 1) items.push(removeGuides());
  await popupMenu(await Menu.new({ items }));
}

/** Right-click on a layer or sub-layer in the Layers pane. `selectAll`: select what's on it (a layer's). */
export async function showLayerMenu(key: string, selectAll?: () => void) {
  const from = copiedSettings();
  const items: Entry[] = [
    { text: t("Copy Settings"), action: () => {
      const { layers } = getState().doc;
      copySettings(layers, key);
      toast(t("Copied the settings of “{name}”. Right-click another layer to paste them.", { name: findLayer(layers, key)?.name ?? "" }));
    } },
    { text: from ? t("Paste Settings from “{name}”", { name: from.name }) : t("Paste Settings"), enabled: canPaste(getState().doc, key), action: () => commit(pasteSettings(getState().doc, key)) },
  ];
  if (selectAll) items.push(SEP, { text: t("Select Everything on This Layer"), action: selectAll });
  await popupMenu(await Menu.new({ items }));
}

/** Build and show the menu. `hit` is the object under the pointer (null = empty canvas); `at`: where a guideline would go. */
export async function showCanvasMenu(hit: Item | null, at?: Pt) {
  await prepare();
  const st = getState();
  // right-clicking something that isn't selected selects it (with its group), like a left click
  if (hit && !st.selection.includes(hit.id)) {
    const level = levelOf(st.doc.items, [hit.id], pathTo(st.doc.items, st.inGroup));
    setState({ inGroup: level, selection: withGroups([hit.id], st.doc.items, level) });
  }
  const sel = selectedItems();
  const vectors = sel.filter((i) => i.kind === "vector");
  const images = sel.filter((i) => i.kind === "image");
  const grouped = sel.some((i) => unitOf(i));
  const inside = !!getState().inGroup;
  const exit: Entry = { text: t("Exit Group"), action: run("arrange.exitGroup"), ...key("arrange.exitGroup"), ...ic("arrange.exitGroup") };
  const editable = vectors.some((i) => i.kind === "vector" && (i.shape || i.text || i.barcode));

  const items: Entry[] = [];
  if (!sel.length) {
    if (inside) items.push(exit, SEP);
    items.push(
      { text: t("Paste"), accelerator: "CmdOrCtrl+V", enabled: pasteHasContent(), action: run("edit.paste"), ...ic("edit.paste") },
      { text: t("Select All"), action: run("edit.selectAll"), ...key("edit.selectAll"), ...ic("edit.selectAll") },
      SEP,
      { text: t("Import Artwork…"), action: run("file.import"), ...key("file.import"), ...ic("file.import") },
      { text: t("Insert from Art Library…"), action: run("tools.artLibrary"), ...key("tools.artLibrary"), ...ic("tools.artLibrary") },
      { text: t("QR Code / Barcode…"), action: run("tools.barcode"), ...key("tools.barcode"), ...ic("tools.barcode") },
      SEP,
      ...(at ? [
        { text: t("Add Vertical Guideline"), action: () => addGuide("x", at.x) },
        { text: t("Add Horizontal Guideline"), action: () => addGuide("y", at.y) },
      ] : []),
      ...(guidesOf(st.doc).length ? [removeGuides()] : []),
      SEP,
      { text: t("Zoom to Work Area"), accelerator: "CmdOrCtrl+0", action: run("view.zoomFit"), ...ic("view.zoomFit") },
      { text: t("Zoom to Design"), action: run("view.zoomSel"), ...key("view.zoomSel"), ...ic("view.zoomSel"), enabled: st.doc.items.length > 0 },
    );
  } else {
    items.push(
      { text: t("Cut"), accelerator: "CmdOrCtrl+X", action: run("edit.cut"), ...ic("edit.cut") },
      { text: t("Copy"), accelerator: "CmdOrCtrl+C", action: run("edit.copy"), ...ic("edit.copy") },
      { text: t("Paste"), accelerator: "CmdOrCtrl+V", enabled: pasteHasContent(), action: run("edit.paste"), ...ic("edit.paste") },
      { text: t("Duplicate"), action: run("edit.duplicate"), ...key("edit.duplicate"), ...ic("edit.duplicate") },
      { text: t("Delete"), action: run("edit.delete"), ...key("edit.delete"), ...ic("edit.delete") },
      SEP,
    );
    // grouping, arranging and layers come right after the edit commands (the user, 2026-12-07)
    // a group is one object (the user, 2026-12-11): one group alone can't be grouped or aligned
    const objs = objectsOf(sel).length;
    if (objs > 1) items.push({ text: t("Group"), action: run("arrange.group"), ...key("arrange.group"), ...ic("arrange.group") });
    if (grouped || sel.some(isCompound)) items.push({ text: t("Ungroup"), action: run("arrange.ungroup"), ...key("arrange.ungroup"), ...ic("arrange.ungroup") });
    // editing inside a group, as in Inkscape (the user, 2026-12-18)
    if (selectedGroup()) items.push({ text: t("Enter Group"), action: run("arrange.enterGroup"), ...key("arrange.enterGroup"), ...ic("arrange.enterGroup") });
    if (inside) items.push(exit);
    items.push({
      text: t("Arrange"),
      items: [
        { text: t("Center on Each Other"), action: run("arrange.alignCenter"), ...key("arrange.alignCenter"), ...ic("arrange.alignCenter"), enabled: objs > 1 },
        SEP,
        { text: t("Align Left"), action: run("arrange.alignLeft"), ...key("arrange.alignLeft"), ...ic("arrange.alignLeft"), enabled: objs > 1 },
        { text: t("Align Centers Horizontally"), action: run("arrange.alignHCenter"), ...key("arrange.alignHCenter"), ...ic("arrange.alignHCenter"), enabled: objs > 1 },
        { text: t("Align Right"), action: run("arrange.alignRight"), ...key("arrange.alignRight"), ...ic("arrange.alignRight"), enabled: objs > 1 },
        SEP,
        { text: t("Align Top"), action: run("arrange.alignTop"), ...key("arrange.alignTop"), ...ic("arrange.alignTop"), enabled: objs > 1 },
        { text: t("Align Centers Vertically"), action: run("arrange.alignVCenter"), ...key("arrange.alignVCenter"), ...ic("arrange.alignVCenter"), enabled: objs > 1 },
        { text: t("Align Bottom"), action: run("arrange.alignBottom"), ...key("arrange.alignBottom"), ...ic("arrange.alignBottom"), enabled: objs > 1 },
        SEP,
        { text: t("Center on Work Area"), action: run("arrange.centerBed"), ...key("arrange.centerBed"), ...ic("arrange.centerBed") },
        { text: t("Flip Horizontal"), action: run("arrange.flipH"), ...key("arrange.flipH"), ...ic("arrange.flipH") },
        { text: t("Flip Vertical"), action: run("arrange.flipV"), ...key("arrange.flipV"), ...ic("arrange.flipV") },
        { text: t("Rotate 90°"), action: run("arrange.rotate90"), ...key("arrange.rotate90"), ...ic("arrange.rotate90") },
        SEP,
        { text: t("Nest Parts…"), action: run("arrange.nest"), ...key("arrange.nest"), ...ic("arrange.nest") },
      ],
    });
    // move to a layer (checked = already all on it)
    const layers = st.doc.layers;
    items.push({
      text: t("Move to Layer"),
      // only layers that suit something selected (pictures ↔ Image layers)
      items: layers.map((l) => ({
        text: `${l.name}${sel.every((i) => i.layerId === l.id) ? "  ✓" : ""}`,
        enabled: sel.some((i) => fitsLayer(i, l)),
        action: () => moveSelectionToLayer(l.id),
      })),
    });
    items.push(SEP);
    // what this particular selection can do
    const ek = sel.length === 1 ? editKind(sel[0]) : null;
    const one = sel.length === 1 ? sel[0] : null;
    // plain text: typed by double-clicking it, settings on its "A" badge; not node-edited
    const isText = one?.kind === "vector" && !!one.text;
    const onPath = one?.kind === "vector" && !!one.text?.onPath;
    // no Shape Settings… here (the user, 2026-12-08)
    if (ek === "barcode" && one) items.push({ text: t("Edit Barcode…"), action: () => setState({ editItemId: one.id }) });
    if (onPath) items.push({ text: t("Edit Path"), action: () => editTextPath(one.id), ...ic("tools.textOnPath") }, { text: t("Remove Path"), action: () => takeTextOffPath(one.id) });
    if (sel.length === 1 && vectors.length === 1 && !isText) items.push({ text: t("Edit Nodes"), action: () => setState({ tool: "node" }), ...ic("tools.node") });
    if (textAndGuide(sel)) items.push({ text: t("Put Text on Path"), action: () => putTextOnPath(), ...ic("tools.textOnPath") });
    if (maskPair(sel)) items.push({ text: t("Mask Image to Shape"), action: () => maskImage(), ...ic("tools.mask") });
    // no Adjust Image… here: it's on the picture's pencil badge (ImageBadge.tsx; the user, 2026-12-13)
    if (images.length) {
      items.push(
        { text: t("Trace Image Simple"), action: () => traceSelection(true) },
        { text: t("Trace Image Centerlines"), action: () => traceSelection(true, true) },
        { text: t("Trace Image Exact"), action: () => traceSelection(false) },
      );
    }
    if (images.length === 1 && images[0].kind === "image" && images[0].mask?.length) {
      const im = images[0];
      items.push({ text: t("Remove Mask"), action: () => removeMask(im.id) });
    }
    // Shape Tools: the outline operations together, Combine beside its opposite Break Apart (the user, 2026-12-05).
    // Text isn't broken apart (its letters would lose their settings); Offset is on the toolbar.
    const breakable = vectors.some((v) => !(v.kind === "vector" && v.text));
    const two = vectors.length >= 2;
    if (two || breakable) {
      items.push({
        text: t("Shape Tools"),
        items: [
          { text: t("Weld / Union"), action: run("tools.union"), ...key("tools.union"), ...ic("tools.union"), enabled: two },
          { text: t("Subtract"), action: run("tools.subtract"), ...key("tools.subtract"), ...ic("tools.subtract"), enabled: two },
          { text: t("Intersect"), action: run("tools.intersect"), ...key("tools.intersect"), ...ic("tools.intersect"), enabled: two },
          { text: t("Exclude"), action: run("tools.exclude"), ...key("tools.exclude"), ...ic("tools.exclude"), enabled: two },
          SEP,
          { text: t("Combine"), action: run("arrange.combine"), ...key("arrange.combine"), ...ic("arrange.combine"), enabled: two },
          { text: t("Break Apart"), action: run("arrange.breakApart"), ...key("arrange.breakApart"), ...ic("arrange.breakApart"), enabled: breakable },
          SEP,
          { text: t("Auto-join"), action: run("tools.join"), ...key("tools.join"), ...ic("tools.join") },
          { text: t("Delete Duplicates"), action: run("tools.dedupe"), ...key("tools.dedupe"), ...ic("tools.dedupe") },
        ],
      });
    }
    if (editable) items.push({ text: t("Convert to Path"), action: run("arrange.toPath"), ...key("arrange.toPath") });
    if (vectors.length) items.push({ text: t("Convert to Bitmap"), action: () => convertToBitmap() });
    // the Art Library window does both: saves the selection, or adds a saved design
    items.push(
      SEP,
      { text: t("Zoom to Selection"), action: run("view.zoomSel"), ...key("view.zoomSel"), ...ic("view.zoomSel") },
      SEP,
      { text: t("Save to Art Library…"), action: () => setState({ artLibraryOpen: true }) },
      { text: t("Insert from Art Library…"), action: run("tools.artLibrary"), ...key("tools.artLibrary"), ...ic("tools.artLibrary") },
    );
  }
  // a section with nothing in it leaves no doubled separator
  const tidy = items.filter((it, i) => !(it === SEP && (i === 0 || items[i - 1] === SEP)));
  const menu = await Menu.new({ items: tidy });
  await popupMenu(menu);
}

/** Right-click while editing nodes: what can be done to the selected nodes (or the whole path when none are).
 *  `line`: where on a line the click was, to add a node there. */
export async function showNodeMenu(line?: { pi: number; seg: number; t: number } | null) {
  await prepare();
  const st = getState();
  const it = st.doc.items.find((i) => i.id === st.selection[0]);
  if (!it || it.kind !== "vector") return;
  const keys = st.nodeSel.map(parseKey);
  const some = keys.length > 0;
  const nodesIn = (pi: number) => { const p = it.paths[pi]; return p ? nodesOf(p).length : 0; };
  // how many of the selected nodes are the first or last node of an open path
  const ends = keys.filter(([pi, ki]) => { const p = it.paths[pi]; return p && !p.closed && (ki === 0 || ki === nodesIn(pi) - 1); }).length;
  const segs = segmentsSelected(it, st.nodeSel);
  const items: Entry[] = [
    ...(line ? [{ text: t("Add Node Here"), action: () => insertNodeAt(line.pi, line.seg, line.t), ...ic("tools.nodeAdd") }, SEP] : []),
    { text: some ? t("Smooth") : t("Smooth (All)"), action: () => setNodeKind("smooth"), ...ic("tools.nodeSmooth") },
    { text: some ? t("Symmetric") : t("Symmetric (All)"), action: () => setNodeKind("symmetric"), ...ic("tools.nodeSym") },
    { text: some ? t("Corner") : t("Corner (All)"), action: () => setNodeKind("corner"), ...ic("tools.nodeCorner") },
    { text: t("Round selected nodes…"), enabled: some && !it.text && !it.barcode, action: () => setState({ nodeRadiusOpen: true }), ...ic("tools.nodeRound") },
    SEP,
    { text: some ? t("Make Straight") : t("Make Straight (All)"), enabled: !some || segs > 0, action: () => setSegmentKind("line"), ...ic("tools.nodeToLine") },
    { text: some ? t("Make Curved") : t("Make Curved (All)"), enabled: !some || segs > 0, action: () => setSegmentKind("curve"), ...ic("tools.nodeToCurve") },
    SEP,
    // the canvas's own keys for these (the same in PiLight's and LightBurn's styles)
    { text: keys.length > 1 ? t("Delete Nodes") : t("Delete Node"), accelerator: "Backspace", enabled: some, action: () => deleteNodes(), ...ic("tools.nodeDelete") },
    { text: t("Break Path Here"), enabled: some, action: () => breakAtNode(), ...ic("tools.nodeBreak") },
    { text: t("Delete Segment"), enabled: segs > 0, action: () => deleteSegments(), ...ic("tools.nodeCutSeg") },
    { text: t("Join Into One Node"), enabled: keys.length === 2 && ends === 2, action: () => joinEnds("node"), ...ic("tools.nodeJoin") },
    { text: t("Join With a Line"), enabled: keys.length === 2 && ends === 2, action: () => joinEnds(), ...ic("tools.nodeJoinLine") },
    { text: t("Open / Close Path"), action: () => toggleClosed(), ...ic("tools.nodeClose") },
    SEP,
    {
      text: t("Simplify"),
      ...ic("tools.nodeSimplify"),
      items: [
        { text: t("Light ({len})", { len: fmtLen(0.02, getState().units) }), action: () => simplifyNodes(0.02) },
        { text: t("Medium ({len})", { len: fmtLen(0.05, getState().units) }), action: () => simplifyNodes(0.05) },
        { text: t("Strong ({len})", { len: fmtLen(0.2, getState().units) }), action: () => simplifyNodes(0.2) },
      ],
    },
    { text: t("Fit Curves"), action: () => { smoothSelection(0.05).catch(() => {}); }, ...ic("tools.smooth") },
    SEP,
    { text: t("Done Editing Nodes"), accelerator: "Escape", action: () => setState({ tool: "select", nodeSel: [] }), ...ic("tools.select") },
  ];
  const menu = await Menu.new({ items });
  await popupMenu(menu);
}

/** Right-click in a text field (including typing in a text on the design): just the editing items, in
 * place of the web view's own menu (Look Up, Writing Tools, Inspect Element…). They're the system's
 * standard items, so they act on the field being typed in and gray out by themselves. */
export async function showFieldMenu() {
  const menu = await Menu.new({
    items: [{ item: "Undo" }, { item: "Redo" }, SEP, { item: "Cut" }, { item: "Copy" }, { item: "Paste" }, { item: "SelectAll" }],
  });
  await popupMenu(menu);
}

/** Right-click in the console: copy what's highlighted, select it all, or clear it. */
export async function showConsoleMenu(box: HTMLElement, clear: () => void) {
  const sel = box.ownerDocument.getSelection();
  const hasText = !!sel && !sel.isCollapsed && box.contains(sel.anchorNode) && sel.toString().length > 0;
  const items: Entry[] = [
    // the OS's own Copy: it copies the highlighted text
    hasText ? { item: "Copy" } : { text: t("Copy"), enabled: false },
    {
      text: t("Select All"),
      enabled: box.childElementCount > 0,
      action: () => {
        const r = box.ownerDocument.createRange();
        r.selectNodeContents(box);
        sel?.removeAllRanges();
        sel?.addRange(r);
      },
    },
    SEP,
    { text: t("Clear Console"), enabled: box.childElementCount > 0, action: clear },
  ];
  const menu = await Menu.new({ items });
  await popupMenu(menu);
}
