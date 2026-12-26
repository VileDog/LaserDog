import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { curvedCenterline, makeCurvedBox, type CurvedBoxParams } from "../lib/curvedBox";
import { t } from "../lib/i18n";

export default function CurvedBox3D({ params }: { params: CurvedBoxParams }) {
  const host = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false }); }
    catch { setUnavailable(true); return; }
    setUnavailable(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0xe9e5e3);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe9e5e3);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 5000);
    camera.up.set(0, 0, 1);
    const model = makeCurvedBox(params);
    const { w, d, h } = model.outer;
    const size = Math.max(w, d, h);
    const target = new THREE.Vector3(w / 2, d / 2, h / 2);
    camera.position.set(w * 1.55, -d * 1.8, h * 1.65);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(target);
    controls.enableDamping = true;
    controls.minDistance = size * 0.7;
    controls.maxDistance = size * 6;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8c8175, 2.1));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    sun.position.set(w, -d, h * 2.5);
    scene.add(sun);
    const wood = new THREE.MeshStandardMaterial({ color: 0xc8925d, roughness: 0.78, metalness: 0 });
    const side = new THREE.MeshStandardMaterial({ color: 0xd7a873, roughness: 0.8, metalness: 0 });
    const shape = new THREE.Shape();
    const floor = model.panels[0].paths[0].pts;
    shape.moveTo(floor[0].x, floor[0].y);
    for (const p of floor.slice(1)) shape.lineTo(p.x, p.y);
    shape.closePath();
    const floorGeo = new THREE.ExtrudeGeometry(shape, { depth: params.thickness, bevelEnabled: false });
    scene.add(new THREE.Mesh(floorGeo, wood));
    const outline = curvedCenterline(params);
    const outlineLength = outline.reduce((sum, p, i) => {
      const q = outline[(i + 1) % outline.length];
      return sum + Math.hypot(q.x - p.x, q.y - p.y);
    }, 0);
    const wallHeight = model.outer.h - (params.inside ? params.thickness * (params.closedTop ? 2 : 1) : 0);
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      if (len < 0.01) continue;
      const wall = new THREE.Mesh(new THREE.BoxGeometry(len + 0.15, params.thickness, wallHeight), side);
      wall.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, params.thickness + wallHeight / 2);
      wall.rotation.z = Math.atan2(dy, dx);
      scene.add(wall);
    }
    const pointOnLoop = (distance: number) => {
      let left = ((distance % outlineLength) + outlineLength) % outlineLength;
      for (let i = 0; i < outline.length; i++) {
        const a = outline[i], b = outline[(i + 1) % outline.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (left <= len) return { x: a.x + (b.x - a.x) * left / Math.max(len, 1e-9), y: a.y + (b.y - a.y) * left / Math.max(len, 1e-9), angle: Math.atan2(b.y - a.y, b.x - a.x) };
        left -= len;
      }
      return { x: outline[0].x, y: outline[0].y, angle: 0 };
    };
    const t = Math.max(0.1, params.thickness);
    const seam = w / 2;
    // Reuse the exact flattened wall outline generated for the 2D layout.
    // This keeps 3D finger joints in the same intervals as the floor and lid.
    const wallPath = model.panels[1].paths[0].pts;
    const wallBottom = t + wallHeight;
    const addTab = (x0: number, x1: number, z: number) => {
      const lo = Math.min(x0, x1), hi = Math.max(x0, x1);
      if (hi - lo < 0.05) return;
      const q0 = pointOnLoop(lo + seam), q1 = pointOnLoop(hi + seam);
      const len = Math.hypot(q1.x - q0.x, q1.y - q0.y);
      if (len < 0.05) return;
      const tab = new THREE.Mesh(new THREE.BoxGeometry(len, t, t), side);
      tab.position.set((q0.x + q1.x) / 2, (q0.y + q1.y) / 2, z);
      tab.rotation.z = Math.atan2(q1.y - q0.y, q1.x - q0.x);
      scene.add(tab);
    };
    for (let i = 0; i + 1 < wallPath.length; i++) {
      const a = wallPath[i], b = wallPath[i + 1];
      if (Math.abs(a.y - b.y) > 1e-5) continue;
      if (params.closedTop && Math.abs(a.y) < 1e-5 && Math.abs(b.y) < 1e-5) {
        addTab(a.x, b.x, t + wallHeight + t / 2);
      }
      if (Math.abs(a.y - (wallBottom + t)) < 1e-5 && Math.abs(b.y - (wallBottom + t)) < 1e-5) {
        addTab(a.x, b.x, t / 2);
      }
    }
    if (params.closedTop) {
      const lidGeo = new THREE.ExtrudeGeometry(shape, { depth: params.thickness, bevelEnabled: false });
      const lid = new THREE.Mesh(lidGeo, wood);
      lid.position.z = params.thickness + wallHeight;
      scene.add(lid);
    }
    const ground = new THREE.GridHelper(size * 3, 30, 0xaaa4a0, 0xc9c3bf);
    ground.position.set(w / 2, d / 2, -0.5);
    ground.rotation.x = Math.PI / 2;
    scene.add(ground);
    const resize = () => {
      const width = Math.max(el.clientWidth, 1), height = Math.max(el.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    let raf = 0;
    const draw = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(draw); };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) { obj.geometry.dispose(); const materials = Array.isArray(obj.material) ? obj.material : [obj.material]; materials.forEach((m) => m.dispose()); }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [params]);
  return <div ref={host} className="curved-box-3d" title={t("Drag to rotate, scroll to zoom")}>{unavailable && <div className="muted-text">{t("3D preview is not available on this computer.")}</div>}</div>;
}
