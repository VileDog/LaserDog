// The preview on a plasma cutter: the saved G-code played in 3D with the torch's height, and Z against time below it.
// Heights are drawn larger than they are (0.1 mm would be lost on a 700 mm sheet); the numbers are the real ones.
import { pixelRatio } from "../lib/uiScale";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { t } from "../lib/i18n";
import { plasmaMachineOf, plasmaOf } from "../lib/plasma";
import { readPlasma, torchAt, type PlasmaPhase, type PlasmaRun } from "../lib/plasmaPath";
import { themeColor, useThemeSeq } from "../lib/themes";
import type { Doc, Machine, Output } from "../lib/types";
import { fmtTime } from "./LaserPanel";
import { PopSelect } from "./fields";

const PHASE: Record<PlasmaPhase, () => string> = {
  travel: () => t("Travel"), down: () => t("Going down"), probe: () => t("Finding the sheet"), pierce: () => t("Piercing"),
  plunge: () => t("Down to the cut height"), cut: () => t("Cutting"), up: () => t("Going up"), wait: () => t("Waiting"),
};
const PROBLEM: Record<PlasmaRun["problems"][number], () => string> = {
  fastWithTorch: () => t("The torch is on during a fast move."),
  lowTravel: () => t("The torch travels no higher than it pierces: it could hit the sheet."),
  belowSheet: () => t("The torch goes below the sheet's surface (Z under 0)."),
  torchLeftOn: () => t("The torch is still on at the end of the file."),
};
const ZOOMS = [1, 2, 5, 10, 20, 50];
/** moves across the sheet, which Auto speeds up; the rest is up, down and waiting */
const across = (p: PlasmaPhase) => p === "cut" || p === "travel";

type View = "3d" | "top" | "side";

export default function PlasmaSim({ out, machine, doc }: { out: Output; machine: Machine; doc: Doc }) {
  const run = useMemo(() => readPlasma(out.gcode, machine.maxRate, plasmaMachineOf(machine)), [out, machine]);
  const kerf = useMemo(() => Math.max(0.2, ...doc.layers.filter((l) => out.layerIds.includes(l.id)).map((l) => plasmaOf(l).kerf)), [doc.layers, out]);
  /** the job's size across, to pick how much to stretch the heights */
  const span = useMemo(() => {
    const on = run.steps.filter((s) => s.torch);
    if (!on.length) return 100;
    const r = (k: 0 | 1) => on.reduce((m, s) => Math.max(m, s.b[k]), -Infinity) - on.reduce((m, s) => Math.min(m, s.b[k]), Infinity);
    return Math.max(10, r(0), r(1));
  }, [run]);
  const [zoom, setZoom] = useState(0);
  const auto = ZOOMS.reduce((best, z) => (Math.abs(z * run.highZ - span * 0.2) < Math.abs(best * run.highZ - span * 0.2) ? z : best), 1);
  const zScale = zoom || auto;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(0);
  const [follow, setFollow] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const graph = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof build> | null>(null);
  const now = useRef(0);
  now.current = time;
  const themeSeq = useThemeSeq();

  useEffect(() => { setTime(0); setPlaying(false); }, [run]);
  const key = JSON.stringify([machine.bedW, machine.bedH, machine.origin, kerf, zScale, themeSeq]);
  useEffect(() => {
    if (!host.current) return;
    const s = build(host.current, run, machine, kerf, zScale);
    scene.current = s;
    s.show(now.current);
    return () => { scene.current = null; s.dispose(); };
  }, [run, key]);
  useEffect(() => scene.current?.setFollow(follow), [follow, run, key]);
  useEffect(() => {
    scene.current?.show(time);
    if (graph.current) drawGraph(graph.current, run, time);
  }, [time, run, key]);
  useEffect(() => {
    const el = graph.current;
    if (!el) return;
    const ro = new ResizeObserver(() => drawGraph(el, run, now.current));
    ro.observe(el);
    return () => ro.disconnect();
  }, [run, key]);

  // Auto: up, down and piercing as they are, the cuts and travel in about 20 s all together
  const fast = useMemo(() => Math.max(1, run.steps.reduce((sum, s) => sum + (across(s.phase) ? s.t1 - s.t0 : 0), 0) / 20), [run]);
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const step = (at: number) => {
      // real seconds left to spend on this picture
      let left = Math.min(0.1, (at - last) / 1000);
      last = at;
      setTime((v) => {
        let n = v;
        // step by step, so a fast cut doesn't run on over the next pierce
        for (let guard = 0; left > 1e-6 && n < run.total && guard < 5000; guard++) {
          const { i } = torchAt(run, n);
          const s = run.steps[i];
          const rate = speed || (across(s.phase) ? fast : 1);
          const take = Math.min(left, Math.max(1e-6, (s.t1 - n) / rate));
          n += take * rate;
          left -= take;
        }
        if (n >= run.total - 1e-6) { setPlaying(false); return run.total; }
        return n;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, run, fast]);

  const { at, i } = torchAt(run, time);
  const s = run.steps[i];
  const ended = time >= run.total;
  /** to just before a cut's way down */
  const goCut = (n: number) => {
    const first = run.steps.findIndex((x) => x.cut === Math.min(run.cuts, Math.max(1, n)));
    if (first < 0) return;
    let k = first;
    while (k > 0 && (run.steps[k - 1].phase === "down" || run.steps[k - 1].phase === "probe")) k--;
    setPlaying(false);
    setTime(run.steps[k].t0);
  };
  // the cut it's at, or about to start
  const here = run.steps.slice(i).find((x) => x.cut > 0 && x.torch)?.cut ?? run.cuts;
  return (
    <div className="job-preview plasma-sim">
      <div className="job-preview-canvas" ref={host} title={t("Drag to turn, right-drag to move, scroll to zoom")}>
        <div className="plasma-read">
          <div className={`plasma-torch ${s?.torch && !ended ? "on" : ""}`}>{s?.torch && !ended ? t("Torch ON") : t("Torch off")}</div>
          <div className="plasma-z"><span>Z</span><b>{at[2].toFixed(2)}</b><em>mm</em></div>
          <div>X {at[0].toFixed(1)} · Y {at[1].toFixed(1)}</div>
          <div>{ended ? t("Finished") : s ? PHASE[s.phase]() : ""}{run.cuts > 0 && <> · {t("cut {n} of {total}", { n: here, total: run.cuts })}</>}</div>
        </div>
        <div className="plasma-views">
          {([["3d", "3D"], ["top", t("From above")], ["side", t("From the side")]] as [View, string][]).map(([v, l]) => (
            <button key={v} className="btn small" onClick={() => { if (v !== "3d") setFollow(false); scene.current?.look(v); }}>{l}</button>
          ))}
          <label className="toggle"><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> {t("Follow the torch")}</label>
          <PopSelect className="auto" value={String(zoom)} onChange={(v) => setZoom(Number(v))} hint={t("How much taller than real the heights are drawn. The numbers are the real ones")}
            options={[{ value: "0", label: t("Z × {n} (auto)", { n: auto }) }, ...ZOOMS.map((z) => ({ value: String(z), label: `Z × ${z}` }))]} />
        </div>
      </div>
      <canvas ref={graph} className="plasma-graph" title={t("Torch height over time. Orange: torch on")} />
      <div className="timeline">
        <button className="btn small" disabled={!run.total} onClick={() => { if (!playing && ended) setTime(0); setPlaying(!playing); }} title={playing ? t("Pause") : t("Play the job in cut order")}>{playing ? "❚❚" : "▶"}</button>
        <button className="btn small" disabled={!run.cuts} onClick={() => goCut(here - 1)} title={t("Previous cut")}>⏮</button>
        <button className="btn small" disabled={!run.cuts} onClick={() => goCut(here + 1)} title={t("Next cut")}>⏭</button>
        <input type="range" className="grow" min={0} max={run.total || 1} step={run.total / 5000 || 0.01} value={time} onChange={(e) => { setPlaying(false); setTime(Number(e.target.value)); }} />
        <PopSelect className="auto" value={String(speed)} onChange={(v) => setSpeed(Number(v))} hint={t("Playback speed. Auto plays the Z moves as they are and the cuts faster")}
          options={[["0", t("Auto")], ["0.25", "¼×"], ["1", "1×"], ["5", "5×"], ["20", "20×"], ["100", "100×"]].map(([value, label]) => ({ value, label }))} />
      </div>
      <div className="timeline-info">
        <b>{fmtTime(time)}</b> {t("of")} {fmtTime(run.total)} · {t("travels at Z {travel} mm, lowest Z {low} mm", { travel: run.travelZ === null ? "—" : Number(run.travelZ.toFixed(2)), low: Number(run.lowZ.toFixed(2)) })}
        {run.problems.map((p) => <div key={p} className="warning">⚠ {PROBLEM[p]()}</div>)}
      </div>
    </div>
  );
}

/** Any CSS color as "#rrggbb", which three.js and the graph both take. */
function hex(css: string): string {
  const g = document.createElement("canvas").getContext("2d")!;
  g.fillStyle = css;
  return g.fillStyle;
}

const ON = "#ff7a1a", TRAVEL = "#36a9ff";
/** Seconds the graph shows, the moment played in its middle */
const WINDOW = 8;

/** Z over the seconds round `time`. Low heights get more room than high ones (a root scale), or the cut height would
 *  sit on the sheet's line. */
function drawGraph(c: HTMLCanvasElement, run: PlasmaRun, time: number) {
  const w = c.clientWidth, h = c.clientHeight, dpr = pixelRatio();
  if (!w || !h) return;
  c.width = w * dpr;
  c.height = h * dpr;
  const g = c.getContext("2d")!;
  g.scale(dpr, dpr);
  g.fillStyle = themeColor("canvas-bg");
  g.fillRect(0, 0, w, h);
  const L = 62, top = Math.max(1, run.highZ), bottom = run.steps.reduce((m, s) => Math.min(m, s.b[2]), 0);
  const root = (z: number) => Math.sign(z) * Math.sqrt(Math.abs(z));
  const y = (z: number) => 12 + ((root(top) - root(z)) / (root(top) - root(bottom) || 1)) * (h - 24);
  const x = (s: number) => L + ((s - time) / WINDOW + 0.5) * (w - L);
  g.font = "10px sans-serif";
  g.textBaseline = "middle";
  // the heights it stops at, lowest first; those too close together to label are left out
  const levels = [...new Set(run.steps.flatMap((s) => [s.b[2]]).map((z) => Math.round(z * 100) / 100).concat(0))].sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : a - b)).slice(0, 12);
  const used: number[] = [];
  for (const z of levels) {
    g.strokeStyle = themeColor("grid-major");
    g.lineWidth = z === 0 ? 2 : 1;
    g.setLineDash(z === 0 ? [] : [3, 4]);
    g.beginPath(); g.moveTo(L, y(z)); g.lineTo(w, y(z)); g.stroke();
    if (used.some((u) => Math.abs(u - y(z)) < 9)) continue;
    used.push(y(z));
    g.fillStyle = themeColor("canvas-ink");
    g.fillText(z === 0 ? t("sheet 0") : `${z} mm`, 6, y(z));
  }
  g.setLineDash([]);
  g.save();
  g.beginPath(); g.rect(L, 0, w - L, h); g.clip();
  const from = time - WINDOW / 2, to = time + WINDOW / 2;
  const seen = run.steps.filter((s) => s.t1 >= from && s.t0 <= to);
  g.fillStyle = "rgba(255,122,26,0.18)";
  // in one piece while it stays on: side by side they'd show seams
  for (let k = 0; k < seen.length; k++) {
    if (!seen[k].torch) continue;
    const first = k;
    while (seen[k + 1]?.torch) k++;
    g.fillRect(x(seen[first].t0), 0, x(seen[k].t1) - x(seen[first].t0), h);
  }
  g.lineWidth = 2;
  for (const s of seen) {
    g.strokeStyle = s.torch ? ON : TRAVEL;
    g.beginPath(); g.moveTo(x(s.t0), y(s.a[2]));
    // a straight move isn't a straight line on a root scale
    const n = s.a[2] === s.b[2] ? 1 : 16;
    for (let k = 1; k <= n; k++) g.lineTo(x(s.t0 + ((s.t1 - s.t0) * k) / n), y(s.a[2] + ((s.b[2] - s.a[2]) * k) / n));
    g.stroke();
  }
  g.restore();
  g.strokeStyle = themeColor("canvas-ink");
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(x(time), 0); g.lineTo(x(time), h); g.stroke();
  if (run.steps.length) {
    g.fillStyle = themeColor("canvas-ink");
    g.beginPath(); g.arc(x(time), y(torchAt(run, time).at[2]), 4, 0, Math.PI * 2); g.fill();
  }
}

function build(el: HTMLDivElement, run: PlasmaRun, m: Machine, kerf: number, zScale: number) {
  const W = m.bedW, H = m.bedH;
  // machine mm → the scene's: X to the right, Y up is the torch's height, Z toward the viewer is the front of the bed
  const px = (x: number) => (m.origin === "rearRight" ? -x : x);
  const pz = (y: number) => (m.origin === "frontLeft" || m.origin === "center" ? -y : y);
  const p3 = (p: readonly number[]) => new THREE.Vector3(px(p[0]), p[2] * zScale, pz(p[1]));
  const corner = m.origin === "center" ? [0, 0] : m.origin === "frontLeft" ? [W / 2, -H / 2] : m.origin === "rearLeft" ? [W / 2, H / 2] : [-W / 2, H / 2];

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(pixelRatio());
  renderer.domElement.style.display = "block";
  el.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(hex(themeColor("canvas-bg")));
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1e5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x556070, 2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(-1, 3, 2);
  scene.add(sun);

  // the job's middle and size (its cuts; else the bed)
  const bb = new THREE.Box3();
  for (const s of run.steps) if (s.torch) { bb.expandByPoint(p3(s.a)); bb.expandByPoint(p3(s.b)); }
  if (bb.isEmpty()) bb.set(new THREE.Vector3(corner[0] - W / 2, 0, corner[1] - H / 2), new THREE.Vector3(corner[0] + W / 2, 1, corner[1] + H / 2));
  const mid = bb.getCenter(new THREE.Vector3()).setY(0);
  const size = Math.max(10, bb.max.x - bb.min.x, bb.max.z - bb.min.z);
  const top = run.highZ * zScale;

  // the sheet, its surface at Z 0
  const thick = Math.max(0.5, size * 0.012);
  const sheet = new THREE.Mesh(new THREE.BoxGeometry(W, thick, H), new THREE.MeshStandardMaterial({ color: 0xa9b1ba, roughness: 0.6, metalness: 0.15 }));
  sheet.position.set(corner[0], -thick / 2, corner[1]);
  scene.add(sheet);
  const eps = size * 0.0006;

  // what's been cut: a dark slot as wide as the kerf, filled in as it's made
  const cutSteps = run.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.phase === "cut");
  const slot = new Float32Array(cutSteps.length * 18);
  const quad = (o: number, a: THREE.Vector3, b: THREE.Vector3) => {
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1, k = kerf / 2 / l;
    const nx = -dz * k, nz = dx * k, v = [a.x + nx, a.z + nz, a.x - nx, a.z - nz, b.x + nx, b.z + nz, b.x - nx, b.z - nz];
    [0, 1, 2, 2, 1, 3].forEach((c, j) => { slot[o + j * 3] = v[c * 2]; slot[o + j * 3 + 1] = eps; slot[o + j * 3 + 2] = v[c * 2 + 1]; });
  };
  cutSteps.forEach(({ s }, k) => quad(k * 18, p3(s.a), p3(s.b)));
  const slotGeo = new THREE.BufferGeometry();
  slotGeo.setAttribute("position", new THREE.BufferAttribute(slot, 3));
  const slotMesh = new THREE.Mesh(slotGeo, new THREE.MeshBasicMaterial({ color: 0x15181c, side: THREE.DoubleSide }));
  slotMesh.frustumCulled = false;
  scene.add(slotMesh);
  // a mark where each pierce goes through
  const pierces = run.steps.map((s, i) => ({ s, i })).filter(({ s, i }) => s.torch && !run.steps[i - 1]?.torch);
  const marks = pierces.map(({ s }) => {
    const r = new THREE.Mesh(new THREE.CircleGeometry(Math.max(kerf * 0.9, size * 0.004), 24), new THREE.MeshBasicMaterial({ color: 0xd23c1e }));
    r.rotation.x = -Math.PI / 2;
    r.position.copy(p3(s.a)).setY(eps * 2);
    scene.add(r);
    return r;
  });

  // the whole way at its real heights, faint, and bright as far as it has come
  const way = (opacity: number) => {
    const pos = new Float32Array(run.steps.length * 6), col = new Float32Array(run.steps.length * 6);
    const on = new THREE.Color(ON), off = new THREE.Color(TRAVEL);
    run.steps.forEach((s, i) => {
      p3(s.a).toArray(pos, i * 6);
      p3(s.b).toArray(pos, i * 6 + 3);
      for (const k of [0, 3]) (s.torch ? on : off).toArray(col, i * 6 + k);
    });
    for (let i = 1; i < pos.length; i += 3) pos[i] += eps * 3;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity }));
    line.frustumCulled = false;
    scene.add(line);
    return { pos, geo };
  };
  way(0.25);
  const done = way(1);

  // the torch: its tip is the point that moves
  const torch = new THREE.Group();
  const k = Math.max(size * 0.05, 3);
  const copper = new THREE.MeshStandardMaterial({ color: 0xc57a3c, roughness: 0.4, metalness: 0.3 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x30363d, roughness: 0.6 });
  const tip = new THREE.Mesh(new THREE.CylinderGeometry(k * 0.32, k * 0.07, k * 0.7, 32), copper);
  tip.position.y = k * 0.35;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(k * 0.36, k * 0.36, k * 2, 32), dark);
  body.position.y = k * 1.7;
  torch.add(tip, body);
  scene.add(torch);
  const arc = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 12, 1, true), new THREE.MeshBasicMaterial({ color: 0x9fe6ff }));
  const flare = new THREE.Mesh(new THREE.SphereGeometry(k * 0.16, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffd9a0 }));
  // a line down to the sheet, to see how high it is and over what
  const plumbGeo = new THREE.BufferGeometry();
  plumbGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
  const plumb = new THREE.Line(plumbGeo, new THREE.LineBasicMaterial({ color: hex(themeColor("canvas-ink")) }));
  plumb.frustumCulled = false;
  scene.add(arc, flare, plumb);

  let following = false;
  const last = new THREE.Vector3();
  const look = (v: View) => {
    const vf = THREE.MathUtils.degToRad(camera.fov), hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    const far = ((size * 0.62 + top) / Math.tan(Math.min(vf, hf) / 2)) * (v === "3d" ? 1.15 : 1);
    const dir = v === "top" ? new THREE.Vector3(0, 1, 0.0001) : v === "side" ? new THREE.Vector3(0, 0.03, 1) : new THREE.Vector3(-0.35, 0.62, 0.85);
    const aim = mid.clone().setY(v === "side" ? top / 2 : 0);
    camera.position.copy(aim).addScaledVector(dir.normalize(), far);
    camera.near = far / 500;
    camera.far = far * 20 + Math.max(W, H) * 3;
    camera.updateProjectionMatrix();
    controls.target.copy(aim);
    controls.update();
  };

  let touched: number[] = [], cutTouched: number[] = [];
  const show = (time: number) => {
    if (!run.steps.length) return;
    const { at, i, f } = torchAt(run, time);
    const s = run.steps[i], ended = time >= run.total;
    // on the sheet the head floats: the tip doesn't go through it
    const here = p3([at[0], at[1], s.phase === "probe" || at[2] < 0 ? Math.max(0, at[2]) : at[2]]);
    torch.position.copy(here);
    // the part done of the move it's in
    const restore = p3(s.b);
    done.pos.set([here.x, here.y + eps * 3, here.z], i * 6 + 3);
    if (f >= 1) done.pos.set([restore.x, restore.y + eps * 3, restore.z], i * 6 + 3);
    // moves passed over since have to end where they really do
    for (const j of touched) if (j !== i) { const e = p3(run.steps[j].b); done.pos.set([e.x, e.y + eps * 3, e.z], j * 6 + 3); }
    touched = [i];
    done.geo.attributes.position.needsUpdate = true;
    done.geo.setDrawRange(0, (i + 1) * 2);
    let n = lowerBound(cutSteps, i);
    for (const j of cutTouched) if (cutSteps[j]?.i !== i) quad(j * 18, p3(cutSteps[j].s.a), p3(cutSteps[j].s.b));
    cutTouched = [];
    if (cutSteps[n]?.i === i) { quad(n * 18, p3(s.a), here); cutTouched = [n]; n++; }
    slotGeo.attributes.position.needsUpdate = true;
    slotGeo.setDrawRange(0, n * 6);
    marks.forEach((r, j) => { r.visible = pierces[j].i <= i; });
    const on = s.torch && !ended;
    arc.visible = flare.visible = on;
    const gap = Math.max(here.y, eps * 4);
    arc.scale.set(Math.max(kerf / 2, k * 0.03), gap, Math.max(kerf / 2, k * 0.03));
    arc.position.set(here.x, gap / 2, here.z);
    flare.position.set(here.x, 0, here.z);
    plumb.visible = !on;
    plumbGeo.attributes.position.array.set([here.x, here.y, here.z, here.x, 0, here.z]);
    plumbGeo.attributes.position.needsUpdate = true;
    if (following) {
      const d = new THREE.Vector3(here.x - last.x, 0, here.z - last.z);
      camera.position.add(d);
      controls.target.add(d);
    }
    last.copy(here);
  };

  const fit = () => {
    const w = el.clientWidth, h = Math.max(1, el.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  fit();
  look("3d");
  let raf = 0;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    controls.update();
    renderer.render(scene, camera);
  };
  tick();
  const ro = new ResizeObserver(fit);
  ro.observe(el);
  return {
    show,
    look,
    /** keep the torch in the middle, close enough to see its height */
    setFollow: (b: boolean) => {
      if (b && !following) {
        const dir = camera.position.clone().sub(controls.target).normalize();
        const near = Math.max(top * 4, k * 10);
        controls.target.copy(last).setY(top * 0.7);
        camera.position.copy(controls.target).addScaledVector(dir, near);
      }
      following = b;
    },
    dispose: () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      scene.traverse((o) => { const x = o as THREE.Mesh; x.geometry?.dispose(); (x.material as THREE.Material | undefined)?.dispose?.(); });
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}

/** How many cuts' moves come before step `i`. */
function lowerBound(list: { i: number }[], i: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (list[m].i < i) lo = m + 1;
    else hi = m;
  }
  return lo;
}
