import { t as tr } from "../lib/i18n";
import { findLayer } from "../lib/subLayers";
import { useEffect, useRef, useState } from "react";
import { PopSelect } from "./fields";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { requestPreview, setSpeed, type SimSource } from "../lib/simLink";
import { angleFor, aroundFraction, circumference, rotaryOn, surfaceFrom } from "../lib/rotarySim";
import { themeColor, useThemeSeq } from "../lib/themes";
import type { Machine } from "../lib/types";
import appIcon from "../assets/app-icon.svg";
import { ICON_BLUE } from "../lib/themes";

interface Mat {
  name: string;
  base: string;
  grain?: string;
  brushed?: boolean;
  mark: string;
  /** fluence (J/mm²) giving ~63 % mark darkness */
  e0: number;
  /** fluence that cuts through */
  cut?: number;
  thickness: number;
}

const MATERIALS: Record<string, Mat> = {
  plywood: { name: "Plywood 3 mm", base: "#d8b07c", grain: "#b98a52", mark: "#2a1608", e0: 0.6, cut: 25, thickness: 3 },
  mdf: { name: "MDF 3 mm", base: "#a98563", mark: "#1c0f06", e0: 0.5, cut: 30, thickness: 3 },
  acrylic: { name: "Black acrylic", base: "#141416", mark: "#d6d6d6", e0: 0.9, cut: 20, thickness: 3 },
  anodized: { name: "Anodized aluminum", base: "#1b1f27", mark: "#eceff3", e0: 0.35, thickness: 1.5 },
  stainless: { name: "Stainless steel", base: "#b7bbc1", brushed: true, mark: "#26272b", e0: 1.2, thickness: 1.5 },
  slate: { name: "Slate", base: "#3b3f45", mark: "#cfd3d8", e0: 0.8, thickness: 5 },
};

const BEAM_COLOR: Record<string, number> = { diode: 0x6a5cff, co2: 0xff5a2a, fiber: 0xfff0c0, mopa: 0xfff0c0, uv: 0xb070ff };

/** One virtual laser. Not `shown`: it keeps its burns, and goes on burning, unseen. */
export function Sim3D({ src, shown }: { src: SimSource; shown: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const { machine } = src;
  const [matKey, setMatKey] = useState<string>("plywood");
  const [showTravel, setShowTravel] = useState(false);
  // the slider's own value while it's dragged; the main window keeps the speed
  const [speed, setSpeedNow] = useState(src.speed);
  useEffect(() => setSpeedNow(src.speed), [src.speed]);
  // Instant preview waits for the job to be generated, which can take a while on a big design
  const [previewing, setPreviewing] = useState(false);
  const api = useRef<{ clear: () => void; preview: () => Promise<void>; setTravel: (b: boolean) => void; setBackdrop: () => void; setShown: (b: boolean) => void } | null>(null);

  useEffect(() => {
    setMatKey(machine.motion === "galvo" ? "stainless" : "plywood");
  }, [machine.id]);

  // rebuilt when anything it draws from changes (turning the rotary on or off, its sizes, the work area…),
  // not just when another laser is picked; a rebuild starts on fresh material
  const sceneKey = JSON.stringify([machine.id, machine.bedW, machine.bedH, machine.kind, machine.motion, machine.origin, machine.spot, machine.watts, machine.rotary]);
  useEffect(() => {
    if (!host.current) return;
    const s = build(host.current, src, MATERIALS[matKey]);
    api.current = s;
    s.setTravel(showTravel);
    s.setShown(shown);
    return s.dispose;
  }, [sceneKey, matKey]);

  useEffect(() => api.current?.setTravel(showTravel), [showTravel]);
  useEffect(() => api.current?.setShown(shown), [shown]);
  const themeSeq = useThemeSeq();
  useEffect(() => api.current?.setBackdrop(), [themeSeq]);

  return (
    <div className={`sim-wrap ${shown ? "" : "away"}`}>
      <div ref={host} className="sim-host" />
      <div className="sim-toolbar">
        <PopSelect className="auto" value={matKey} onChange={setMatKey} hint={tr("Material on the bed")} options={Object.entries(MATERIALS).map(([k, m]) => ({ value: k, label: m.name }))} />
        <button
          className="btn small"
          disabled={previewing}
          onClick={() => {
            setPreviewing(true);
            void api.current?.preview().finally(() => setPreviewing(false));
          }}
          title={tr("Render the whole job instantly from the generated toolpath")}
        >
          {previewing ? tr("Generating…") : tr("Instant preview")}
        </button>
        <button className="btn small" onClick={() => api.current?.clear()}>{tr("Fresh material")}</button>
        <label className="toggle"><input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.target.checked)} /> <span>{tr("Show travel moves")}</span></label>
        <label className="sim-speed" title={tr("How many times faster than real time jobs run")}>
          <span>{tr("Speed")}</span>
          <input
            type="range" min={0} max={3} step={0.01} value={Math.log10(speed)}
            onChange={(e) => {
              const v = Math.round(10 ** parseFloat(e.target.value));
              setSpeedNow(v);
              setSpeed(src.tab, v);
            }}
          />
          <b>{speed}×</b>
        </label>
      </div>
      <div className="sim-help">{tr("Drag to orbit · right-drag to pan · scroll to zoom. Press")}{" "}<b>{tr("Start simulation")}</b>{" "}{tr("in the Job panel to watch the job run.")}</div>
    </div>
  );
}

/** Any CSS color as "#rrggbb": three.js can't read the themes' "hsl(40 20% 6%)" and would make it white. */
function hexColor(css: string): string {
  const g = document.createElement("canvas").getContext("2d")!;
  g.fillStyle = "#0b1524"; // stays if `css` isn't a color
  g.fillStyle = css;
  return g.fillStyle;
}

function build(el: HTMLDivElement, src: SimSource, mat: Mat) {
  const m: Machine = src.machine;
  const W = m.bedW, H = m.bedH, big = Math.max(W, H);
  const galvo = m.motion === "galvo";
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  // the room round the machine takes the theme's canvas color
  const setBackdrop = () => { scene.background = new THREE.Color(hexColor(themeColor("canvas-bg"))); };
  setBackdrop();
  const camera = new THREE.PerspectiveCamera(40, el.clientWidth / el.clientHeight, 1, big * 20);
  camera.position.set(big * 0.15, big * (galvo ? 1.6 : 0.95), big * (galvo ? 1.5 : 1.05));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.enableDamping = true;
  controls.update();

  scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x1a1a22, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-big, big * 2, big);
  scene.add(sun);

  // a light frame: a dark one was lost against the dark themes (the user, 2026-12-12). Hardly metallic: with nothing to
  // reflect, metal comes out dark
  const metal = new THREE.MeshStandardMaterial({ color: 0xc3c9d1, metalness: 0.1, roughness: 0.55 });
  const bed = new THREE.MeshStandardMaterial({ color: 0x8b939e, metalness: 0.1, roughness: 0.8 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xe5b225, metalness: 0.3, roughness: 0.5 });
  const box = (w: number, h: number, d: number, mt: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mt);
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  };

  // machine bed / honeycomb
  const margin = galvo ? big * 0.6 : 50;
  box(W + margin * 2, 12, H + margin * 2, galvo ? metal : bed, 0, -mat.thickness - 6, 0);

  // ---- material with burn texture
  // rotary: the texture wraps round a cylinder — columns go round (circumference), rows run along X
  // a galvo's rotary too (the user, 2026-12-21): its virtual laser burns the job flat, as planned, so it's wrapped
  // round the object here, with the way round the object down the design as on the canvas
  const rot = rotaryOn(m) || (galvo && !!m.rotary?.enabled);
  const galvoRot = rot && galvo;
  // how long the object is: the bed's width, or its depth for a galvo's object lying front to back
  const AL = galvoRot && m.rotary.frontToBack ? H : W;
  const C = rot ? circumference(m) : 0;
  const pxPerMm = Math.min(8, 4096 / (rot ? Math.max(C, AL) : big));
  const cw = Math.round((rot ? C : W) * pxPerMm), ch = Math.round((rot ? AL : H) * pxPerMm);
  const burnCanvas = document.createElement("canvas");
  burnCanvas.width = cw;
  burnCanvas.height = ch;
  const bctx = burnCanvas.getContext("2d")!;
  // engraving adds up: each pixel keeps the energy (J/mm²) delivered to it, by every overlapping line and every
  // pass, and shows 1 − e^(−E/e0) of the mark over the bare material (`base`). Drawing each line as its own stroke
  // didn't add up (lines closer than the beam, a relief's 128 slices) and showed fine engraving faint.
  const energy = new Float32Array(cw * ch);
  let base: ImageData | null = null;
  const paintBase = () => {
    bctx.globalAlpha = 1;
    bctx.fillStyle = mat.base;
    bctx.fillRect(0, 0, cw, ch);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    if (mat.grain) {
      bctx.strokeStyle = mat.grain;
      for (let i = 0; i < 260; i++) {
        bctx.globalAlpha = 0.05 + rnd() * 0.12;
        bctx.lineWidth = 1 + rnd() * 4 * pxPerMm;
        const y0 = rnd() * ch;
        bctx.beginPath();
        bctx.moveTo(0, y0);
        for (let x = 0; x <= cw; x += cw / 12) bctx.lineTo(x, y0 + Math.sin(x / cw * 6 + i) * 8 * pxPerMm * rnd());
        bctx.stroke();
      }
    }
    if (mat.brushed) {
      bctx.strokeStyle = "#ffffff";
      for (let i = 0; i < 1500; i++) {
        bctx.globalAlpha = 0.03 + rnd() * 0.05;
        bctx.lineWidth = 1;
        const y0 = rnd() * ch;
        bctx.beginPath(); bctx.moveTo(rnd() * cw * 0.3, y0); bctx.lineTo(cw * (0.7 + rnd() * 0.3), y0); bctx.stroke();
      }
    }
    bctx.globalAlpha = 1;
    base = bctx.getImageData(0, 0, cw, ch);
    energy.fill(0);
  };
  paintBase();
  const tex = new THREE.CanvasTexture(burnCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const sideMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(mat.base).multiplyScalar(0.8), roughness: 0.8 });
  const topMat = new THREE.MeshStandardMaterial({ map: tex, roughness: mat.brushed ? 0.35 : 0.85, metalness: mat.brushed || mat.name.includes("alum") ? 0.5 : 0 });
  const slab = new THREE.Mesh(new THREE.BoxGeometry(W, mat.thickness, H), [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
  slab.position.y = -mat.thickness / 2;
  // ---- rotary: a cylinder on rollers or in a chuck, axis along X
  let cyl: THREE.Mesh | null = null;
  let surfaceY = 0; // height of the line the laser works on
  if (rot) {
    const R = m.rotary.objectDiameter / 2, rr = m.rotary.rollerDiameter / 2, L = AL;
    const roller = m.rotary.kind === "roller";
    const spread = 0.55; // rollers sit at ±55 % of (R + rr) either side of the axis
    const cylY = roller ? rr + (R + rr) * Math.sqrt(1 - spread * spread) : R + 30;
    surfaceY = cylY + R;
    const geo = new THREE.CylinderGeometry(R, R, L, 192, 1, false);
    geo.rotateZ(-Math.PI / 2);
    cyl = new THREE.Mesh(geo, [topMat, sideMat, sideMat]);
    cyl.position.set(0, cylY, 0);
    scene.add(cyl);
    // index marks (the user, 2026-12-05): faint ticks round the material near each end, on its surface where
    // the camera sees them (and on the flat ends), a longer one every quarter turn, so it can be seen turning
    // from the start. Children of the cylinder, so they turn with it; not part of the texture, so burns and
    // Instant preview don't wipe them.
    const ticks: number[] = [];
    const rs = R + 0.15; // just above the surface
    for (const side of [-1, 1]) {
      const end = side * L / 2;
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
        const major = i % 6 === 0;
        const len = Math.min(major ? 14 : 7, L / 6);
        ticks.push(end, rs * c, rs * sn, end - side * len, rs * c, rs * sn); // along the surface, from the end
        const r0 = R * (major ? 0.55 : 0.8), r1 = R * 0.96, x = end + side * 0.05;
        ticks.push(x, r0 * c, r0 * sn, x, r1 * c, r1 * sn); // on the flat end
      }
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute("position", new THREE.Float32BufferAttribute(ticks, 3));
    const tickMat = new THREE.LineBasicMaterial({ color: new THREE.Color(mat.base).multiplyScalar(0.45), transparent: true, opacity: 0.6 });
    cyl.add(new THREE.LineSegments(tickGeo, tickMat));
    const steel = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, metalness: 0.7, roughness: 0.35 });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x202226, roughness: 0.9 });
    box(L + 120, 8, Math.max(2 * R, 60) + 40, metal, 0, 4, 0); // rotary base
    if (roller) {
      for (const z of [-1, 1]) {
        const rg = new THREE.CylinderGeometry(rr, rr, L + 60, 48);
        rg.rotateZ(-Math.PI / 2);
        const rm = new THREE.Mesh(rg, rubber);
        rm.position.set(0, rr + 8, z * (R + rr) * spread);
        scene.add(rm);
      }
      for (const x of [-1, 1]) box(16, rr * 2 + 20, Math.max(2 * R, 60) + 30, metal, x * (L / 2 + 40), rr + 10, 0);
    } else {
      const chuck = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.35, R * 1.35, 34, 48).rotateZ(-Math.PI / 2), steel);
      chuck.position.set(-L / 2 - 20, cylY, 0);
      scene.add(chuck);
      const tail = new THREE.Mesh(new THREE.ConeGeometry(R * 0.5, 40, 32).rotateZ(Math.PI / 2), steel);
      tail.position.set(L / 2 + 22, cylY, 0);
      scene.add(tail);
      for (const x of [-L / 2 - 20, L / 2 + 30]) box(30, cylY, 50, metal, x, cylY / 2 + 4, 0);
    }
  } else {
    scene.add(slab);
  }

  // design (mm, y down) → world
  const wx = (x: number) => x - W / 2;
  const wz = (y: number) => y - H / 2;

  // ---- PiLight badge (the app icon and the name on white), lying flat on a top surface.
  function addLogo(width: number, y: number, z: number) {
    const ASPECT = 7.4;
    const h = width / ASPECT;
    const c = document.createElement("canvas");
    c.width = 2368;
    c.height = 320;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const g = c.getContext("2d")!;
    drawLogo(g, c.width, c.height).then(() => (t.needsUpdate = true));
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, h),
      new THREE.MeshStandardMaterial({ map: t, roughness: 0.5, metalness: 0.05, transparent: true }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, y, z);
    scene.add(mesh);
  }

  // ---- machine model
  const head = new THREE.Group();
  scene.add(head);
  let gantryBeam: THREE.Mesh | null = null;
  const beamColor = BEAM_COLOR[m.kind] ?? 0xff5a2a;
  const beamMat = new THREE.MeshBasicMaterial({ color: beamColor, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(galvo ? 0.35 : 0.9, galvo ? 0.35 : 0.9, 1, 10, 1, true), beamMat);
  scene.add(beam);
  const glow = new THREE.PointLight(beamColor, 0, big * 0.3, 2);
  scene.add(glow);
  const spark = new THREE.Mesh(new THREE.SphereGeometry(galvo ? 0.6 : 1.2, 12, 12), new THREE.MeshBasicMaterial({ color: 0xfff6dd }));
  scene.add(spark);
  const glowTex = (() => {
    const c = document.createElement("canvas");
    c.width = c.height = 128;
    const g = c.getContext("2d")!;
    const col = new THREE.Color(beamColor);
    const rgb = `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`;
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, "rgba(255,250,235,1)");
    grd.addColorStop(0.18, `rgba(${rgb},0.9)`);
    grd.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  flare.scale.setScalar(Math.max(14, big * 0.035));
  scene.add(flare);
  let lensPos = new THREE.Vector3();
  /** a galvo's column and arm: the view needn't fit them */
  const tower: THREE.Object3D[] = [];

  if (!galvo) {
    const railY = 30;
    box(16, 26, H + 80, metal, -W / 2 - 30, railY, 0);
    box(16, 26, H + 80, metal, W / 2 + 30, railY, 0);
    gantryBeam = box(W + 90, 22, 30, metal, 0, railY + 22, 0);
    box(W + 76, 26, 16, metal, 0, railY, -H / 2 - 48);
    const frontDepth = 64;
    box(W + 76, 26, frontDepth, metal, 0, railY, H / 2 + 40 + frontDepth / 2);
    addLogo(Math.min(W * 0.62, (frontDepth - 18) * 7.4), railY + 13.2, H / 2 + 40 + frontDepth / 2);
    const body = new THREE.Mesh(new THREE.BoxGeometry(36, 48, 40), accent);
    body.position.set(0, 44, 18);
    head.add(body);
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(4, 8, 14, 16), metal);
    nozzle.position.set(0, 14, 0);
    head.add(nozzle);
  } else {
    // the lens as far above the work as a real field lens sits: about 1.5 × its field (a 110 mm field: some 165 mm)
    const lensY = surfaceY + Math.max(100, big * 1.5);
    // the head and column in proportion, so they don't dwarf a small field
    const k = Math.min(1, Math.max(0.5, big / 175));
    const armY = lensY + 124 * k;
    const backZ = -H / 2 - margin * 0.55;
    const colH = armY + 60 * k;
    tower.push(
      box(70 * k, colH, 70 * k, metal, 0, colH / 2 - 10, backZ),
      box(70 * k, 60 * k, -backZ, metal, 0, armY, backZ / 2),
    );
    const g = box(110 * k, 80 * k, 110 * k, accent, 0, armY - 60 * k, 0);
    g.name = "galvo";
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(30 * k, 30 * k, 24 * k, 32), metal);
    lens.position.set(0, lensY + 12 * k, 0);
    scene.add(lens);
    lensPos = new THREE.Vector3(0, lensY, 0);
    addLogo(Math.min(W * 1.1, margin * 0.6 * 7.4), -mat.thickness + 0.2, H / 2 + margin * 0.55);
    // marking-field outline
    const pts = [[0, 0], [W, 0], [W, H], [0, H], [0, 0]].map(([x, y]) => new THREE.Vector3(wx(x), 0.05, wz(y)));
    scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x6da7ec })));
  }

  const beamY0 = gantryBeam ? (gantryBeam as THREE.Mesh).position.y : 0;

  // ---- frame the machine in view on start
  {
    const bb = new THREE.Box3();
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh && !tower.includes(o)) bb.expandByObject(o); });
    const sphere = bb.getBoundingSphere(new THREE.Sphere());
    const vfov = THREE.MathUtils.degToRad(camera.fov);
    const hfov = 2 * Math.atan(Math.tan(vfov / 2) * camera.aspect);
    const dist = (sphere.radius / Math.sin(Math.min(vfov, hfov) / 2)) * 0.92;
    const dir = new THREE.Vector3(0.12, galvo ? 0.8 : 0.85, galvo ? 0.85 : 0.75).normalize();
    const target = new THREE.Vector3(0, galvo ? sphere.center.y * 0.6 : 0, sphere.center.z * 0.5);
    camera.position.copy(target).addScaledVector(dir, dist);
    camera.near = dist / 50;
    camera.far = dist * 10;
    camera.updateProjectionMatrix();
    controls.target.copy(target);
    controls.update();
  }

  // ---- travel overlay
  const travelGroup = new THREE.Group();
  // rotary: travel lies on the cylinder and turns with it
  (cyl ?? scene).add(travelGroup);

  // ---- state
  const cur = new THREE.Vector2();
  const target = new THREE.Vector2();
  {
    const st = src.status;
    const [ox, oy] = m.origin === "frontLeft" ? [0, H] : m.origin === "center" ? [W / 2, H / 2] : m.origin === "rearRight" ? [W, 0] : [0, 0];
    cur.set(st?.x ?? ox, st?.y ?? oy);
    target.copy(cur);
  }
  let lastBurn = 0;
  let dirty = false;
  let lastUpload = 0;

  const fluence = (power: number, feedMmMin: number) => {
    const v = Math.max(feedMmMin / 60, 0.01);
    return (power * m.watts) / v / Math.max(m.spot, 0.02);
  };

  // the mark's color, for blending pixels by their energy
  const markRgb = (() => { const h = parseInt(mat.mark.slice(1), 16); return [(h >> 16) & 255, (h >> 8) & 255, h & 255]; })();
  // one canvas pixel's area in mm² (rotary: round the cylinder × along it)
  const pxArea = rot ? (C / cw) * (AL / ch) : 1 / (pxPerMm * pxPerMm);
  // flat: canvas = bed (x, y). rotary: canvas columns = round the cylinder (s), rows = along X
  const toC = (x: number, y: number): [number, number] =>
    rot ? [aroundFraction(m, y) * cw, (1 - x / AL) * ch] : [x * pxPerMm, y * pxPerMm];
  // a galvo rotary's job as planned → the design's own way (Rust plan::turned_for_rotary turned an object lying front to
  // back a quarter turn: (x, y) → (y, bed height − x)); the way round is then its Y, as on a gantry
  const unturn = (x: number, y: number): [number, number] => (galvoRot && m.rotary.frontToBack ? [H - y, x] : [x, y]);
  const unturnSeg = (g: number[]): number[] => {
    if (!galvoRot) return g;
    const [a, b] = unturn(g[0], g[1]), [c, d] = unturn(g[2], g[3]);
    return [a, b, c, d, ...g.slice(4)];
  };

  // engraving (a line below the halo's strength) adds its energy (J) to the pixels it crosses, shared out along it;
  // returns false for a strong line (drawn as a stroke instead)
  const dirtyBox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const deposit = (arr: Float32Array, s: number[], feed: number): boolean => {
    const p = s[4];
    if (fluence(p, feed) > mat.e0 * 4) return false;
    const v = Math.max(feed / 60, 0.01);
    const len = Math.hypot(s[2] - s[0], s[3] - s[1]);
    const [ax, ay] = toC(s[0], s[1]);
    let [bx, by] = toC(s[2], s[3]);
    if (rot && Math.abs(bx - ax) > cw / 2) bx += bx > ax ? -cw : cw; // crosses the seam: unwrap
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
    const per = (p * m.watts * Math.max(len, 1e-3)) / v / n / pxArea;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      let px = Math.floor(ax + (bx - ax) * t);
      const py = Math.floor(ay + (by - ay) * t);
      if (py < 0 || py >= ch) continue;
      if (rot) px = ((px % cw) + cw) % cw;
      else if (px < 0 || px >= cw) continue;
      arr[py * cw + px] += per;
      if (px < dirtyBox.x0) dirtyBox.x0 = px; if (px > dirtyBox.x1) dirtyBox.x1 = px;
      if (py < dirtyBox.y0) dirtyBox.y0 = py; if (py > dirtyBox.y1) dirtyBox.y1 = py;
    }
    return true;
  };
  // Burn model. Engraving (weak lines, below the halo's strength) goes into the energy map; strong lines (cuts,
  // scoring) keep a dark core the width of the beam plus a char / heat-affected halo that widens with delivered
  // energy (strong cuts on wood look charred).
  const drawSegs = (segs: number[][], feedOf: (s: number[]) => number) => {
    type B = { alpha: number; core: number; halo: number; cut: boolean; list: number[][] };
    const buckets = new Map<number, B>();
    const core = Math.max(m.spot, 0.12);
    dirtyBox.x0 = dirtyBox.y0 = Infinity; dirtyBox.x1 = dirtyBox.y1 = -Infinity;
    for (const s of segs) {
      const p = s[4];
      if (p <= 0) continue;
      const f = fluence(p, feedOf(s));
      if (deposit(energy, s, feedOf(s))) continue;
      const a = 1 - Math.exp(-f / mat.e0);
      const ai = Math.round(a * 31);
      if (ai === 0) continue;
      const cut = !!mat.cut && f >= mat.cut * 0.9;
      // halo only for strong burns, so raster fills don't smear together
      const hi = f > mat.e0 * 4 ? Math.min(8, Math.round(Math.log1p(f / mat.e0) * 1.6)) : 0;
      const key = ai + hi * 32 + (cut ? 1000 : 0);
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { alpha: ai / 31, core: cut ? core * 1.6 : core, halo: hi * 0.08, cut, list: [] }));
      b.list.push(s);
    }
    // the engraved pixels: bare material blended toward the mark by their energy
    const { x0, y0, x1, y1 } = dirtyBox;
    if (base && x1 >= x0) {
      const w = x1 - x0 + 1, h = y1 - y0 + 1;
      const img = bctx.createImageData(w, h);
      const [mr, mg, mb] = markRgb;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const e = energy[(y0 + y) * cw + x0 + x];
          const o = (y * w + x) * 4, bi = ((y0 + y) * cw + x0 + x) * 4;
          const a = e > 0 ? 1 - Math.exp(-e / mat.e0) : 0;
          img.data[o] = base.data[bi] + (mr - base.data[bi]) * a;
          img.data[o + 1] = base.data[bi + 1] + (mg - base.data[bi + 1]) * a;
          img.data[o + 2] = base.data[bi + 2] + (mb - base.data[bi + 2]) * a;
          img.data[o + 3] = 255;
        }
      }
      bctx.putImageData(img, x0, y0);
    }
    const stroke = (b: B, width: number, alpha: number, color: string) => {
      bctx.globalAlpha = alpha;
      bctx.strokeStyle = color;
      bctx.lineWidth = Math.max(1, width * pxPerMm);
      bctx.beginPath();
      for (const s of b.list) {
        const [ax, ay] = toC(s[0], s[1]);
        const [bx, by] = toC(s[2], s[3]);
        if (rot && Math.abs(bx - ax) > cw / 2) {
          // crosses the texture seam: draw it on both sides
          const shift = bx > ax ? -cw : cw;
          bctx.moveTo(ax, ay); bctx.lineTo(bx + shift, by);
          bctx.moveTo(ax - shift, ay); bctx.lineTo(bx, by);
        } else {
          bctx.moveTo(ax, ay);
          bctx.lineTo(bx, by);
        }
      }
      bctx.stroke();
    };
    bctx.lineCap = "round";
    bctx.lineJoin = "round";
    for (const b of buckets.values()) {
      if (b.halo > 0) stroke(b, b.core + b.halo * 2, 0.35 * b.alpha, mat.mark);
      if (b.halo > 0.2) stroke(b, b.core + b.halo, 0.5 * b.alpha, mat.mark);
      stroke(b, b.core, b.cut ? 1 : b.alpha, b.cut ? "#050302" : mat.mark);
    }
    bctx.globalAlpha = 1;
    dirty = true;
  };

  // rotary: the job's top edge, so live burns and Instant preview line up on the cylinder
  let y0Cache: { out: unknown; y0: number } = { out: null, y0: 0 };
  const jobTop = () => {
    const out = src.output;
    if (!out) return 0;
    if (y0Cache.out !== out) {
      let mn = Infinity;
      for (const sg of out.preview) if (sg[3] < mn) mn = sg[3];
      y0Cache = { out, y0: isFinite(mn) ? mn : 0 };
    }
    return y0Cache.y0;
  };
  const onBurns = (raw: number[][]) => {
    // rotary: turn machine Y / A back into position along the surface
    const segs = galvoRot
      ? raw.map(unturnSeg)
      : rot
      ? raw.map((g) => {
          const y0 = jobTop();
          return [g[0], surfaceFrom(m, g[1], g[6] ?? 0, y0), g[2], surfaceFrom(m, g[3], g[7] ?? 0, y0), g[4], g[5]];
        })
      : raw;
    drawSegs(segs, (s) => s[5]);
    const last = segs[segs.length - 1];
    if (last) target.set(last[2], last[3]);
    lastBurn = performance.now();
  };
  src.onBurns.add(onBurns);

  const clear = () => {
    paintBase();
    dirty = true;
  };

  const preview = async () => {
    const out = (await requestPreview(src.tab)) ? src.output : null;
    if (!out) return;
    // each Instant preview shows the job on fresh material (drawing over the last one only made it darker)
    paintBase();
    const { layers } = src;
    const feeds = out.layerIds.map((id) => (findLayer(layers, id)?.speed ?? 10) * 60);
    const segs = galvoRot ? out.preview.map(unturnSeg) : out.preview;
    drawSegs(segs, (s) => feeds[s[5]] ?? 600);
    buildTravel(segs);
    // rotary: turn the cylinder so the middle of what was drawn faces the camera (otherwise it can sit round the
    // back); held until the head moves
    if (rot) {
      let lo = Infinity, hi = -Infinity;
      for (const sg of segs) if (sg[4] > 0) { lo = Math.min(lo, sg[1], sg[3]); hi = Math.max(hi, sg[1], sg[3]); }
      if (isFinite(lo)) {
        const st = src.status;
        shown = { y: (lo + hi) / 2, headX: st?.x ?? NaN, headY: st?.y ?? NaN };
        target.set(target.x, shown.y);
      }
    }
  };
  let shown: { y: number; headX: number; headY: number } | null = null;

  let travelOn = false;
  let travelSegs: number[][] | null = null;
  const buildTravel = (segs: number[][]) => {
    travelSegs = segs;
    travelGroup.clear();
    if (!travelOn) return;
    const pos: number[] = [];
    if (rot) {
      // on the cylinder, in its own frame (before it turns): around = the texture's u, along = X;
      // long moves round it are cut into short pieces so they follow the curve
      const r = m.rotary.objectDiameter / 2 + 0.4;
      const at = (x: number, sAt: number) => {
        const th = aroundFraction(m, sAt) * Math.PI * 2;
        return [x - AL / 2, -r * Math.sin(th), r * Math.cos(th)];
      };
      for (const g of segs) {
        if (g[4] >= 0) continue;
        const n = Math.max(1, Math.ceil(Math.abs(g[3] - g[1]) / 2));
        let a = at(g[0], g[1]);
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const b = at(g[0] + (g[2] - g[0]) * t, g[1] + (g[3] - g[1]) * t);
          pos.push(...a, ...b);
          a = b;
        }
      }
    } else {
      for (const g of segs) if (g[4] < 0) pos.push(wx(g[0]), 0.3, wz(g[1]), wx(g[2]), 0.3, wz(g[3]));
    }
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    travelGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x36d1ff, transparent: true, opacity: 0.85 })));
  };
  const setTravel = (b: boolean) => {
    travelOn = b;
    const out = src.output;
    buildTravel(out ? (galvoRot ? out.preview.map(unturnSeg) : out.preview) : travelSegs ?? []);
  };
  // follow the current job: a newly generated one replaces the travel shown
  let lastOut = src.output;
  const follow = () => {
    const out = src.output;
    if (out === lastOut) return;
    lastOut = out;
    if (out) buildTravel(galvoRot ? out.preview.map(unturnSeg) : out.preview);
  };
  src.onOutput.add(follow);

  // ---- loop
  let raf = 0;
  let prev = performance.now();
  const up = new THREE.Vector3(0, 1, 0);
  let inView = true;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    if (!inView) return; // its burns still go on the material (onBurns)
    const now = performance.now();
    const dt = (now - prev) / 1000;
    prev = now;
    const st = src.status;
    if (shown && st && (st.x !== shown.headX || st.y !== shown.headY)) shown = null;
    if (st && now - lastBurn > 250 && !shown) {
      if (galvoRot) target.set(...unturn(st.x, st.y));
      else target.set(st.x, rot ? surfaceFrom(m, st.y, st.mz ?? 0, jobTop()) : st.y);
    }
    cur.lerp(target, galvo ? 1 : Math.min(1, dt * 18));
    // rotary: the head only moves along X over the top of the cylinder, which turns
    const hx = rot ? cur.x - AL / 2 : wx(cur.x), hz = rot ? 0 : wz(cur.y);
    if (cyl) cyl.rotation.x = angleFor(m, cur.y);
    const firing = now - lastBurn < 120 || (!!st && st.s > 0 && st.state === "Run");

    if (!galvo) {
      head.position.set(hx, surfaceY, hz);
      if (gantryBeam) {
        gantryBeam.position.z = hz + 18;
        gantryBeam.position.y = beamY0 + surfaceY;
      }
      beam.position.set(hx, surfaceY + 3.5, hz);
      beam.scale.set(1, 7, 1);
      beam.quaternion.identity();
    } else {
      const from = lensPos, to = new THREE.Vector3(hx, 0, hz);
      const dir = new THREE.Vector3().subVectors(to, from);
      beam.position.copy(from).addScaledVector(dir, 0.5);
      beam.scale.set(1, dir.length(), 1);
      beam.quaternion.setFromUnitVectors(up, dir.clone().normalize());
    }
    beam.visible = firing;
    spark.visible = firing;
    spark.position.set(hx, surfaceY + 0.4, hz);
    flare.visible = firing;
    flare.position.set(hx, surfaceY + 1.5, hz);
    if (firing) flare.material.opacity = 0.75 + Math.random() * 0.25;
    glow.position.set(hx, surfaceY + 6, hz);
    glow.intensity = firing ? big * 6 : 0;

    if (dirty && now - lastUpload > 80) {
      tex.needsUpdate = true;
      dirty = false;
      lastUpload = now;
    }
    controls.update();
    renderer.render(scene, camera);
  };
  tick();

  const ro = new ResizeObserver(() => {
    renderer.setSize(el.clientWidth, el.clientHeight);
    camera.aspect = el.clientWidth / Math.max(1, el.clientHeight);
    camera.updateProjectionMatrix();
  });
  ro.observe(el);

  return {
    clear,
    preview,
    setTravel,
    setBackdrop,
    setShown: (b: boolean) => { inView = b; },
    dispose: () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      src.onBurns.delete(onBurns);
      src.onOutput.delete(follow);
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

/** PiLight badge: the app icon, then "PiLight" ("Pi" in the icon's blue, "Light" yellow outlined dark, as the
 *  toolbar's word mark in the light theme), on a white plate. */
async function drawLogo(g: CanvasRenderingContext2D, w: number, h: number) {
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.roundRect(0, 0, w, h, 36);
  g.fill();
  const icon = new Image();
  icon.src = appIcon;
  await icon.decode().catch(() => {});
  const side = h * 0.82, size = h * 0.62, gap = h * 0.16;
  g.font = `800 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif`;
  const pw = g.measureText("Pi").width, lw = g.measureText("Light").width;
  let x = (w - (side + gap + pw + lw)) / 2;
  if (icon.naturalWidth) g.drawImage(icon, x, (h - side) / 2, side, side);
  x += side + gap;
  const base = h / 2 + size * 0.36;
  g.fillStyle = ICON_BLUE;
  g.fillText("Pi", x, base);
  g.lineJoin = "round";
  g.lineWidth = size * 0.045;
  g.strokeStyle = "#1c2226";
  g.strokeText("Light", x + pw, base);
  g.fillStyle = "#ffd97d";
  g.fillText("Light", x + pw, base);
}
