import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Panel, RectBoxResult } from "../lib/boxMaker";
import { hexVertices, type HexResult } from "../lib/hexBox";
import { t } from "../lib/i18n";

function extrudePanel(panel: Panel, thickness: number) {
  const [outline, ...holes] = panel.paths.map((path) =>
    path.pts.map(({ x, y }) => new THREE.Vector2(x, y))
  );
  const shape = new THREE.Shape(outline);
  shape.holes = holes.map((points) => new THREE.Path(points));
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
}

type Props = { model: HexResult | RectBoxResult; thickness: number; hideLid?: boolean };

export default function Box3D({ model, thickness, hideLid = false }: Props) {
  const lid = useRef<THREE.Mesh | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true }); }
    catch { setUnavailable(true); return; }
    setUnavailable(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe9e5e3);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 5000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8c8175, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 2.4);
    scene.add(sun);
    const wood = new THREE.MeshStandardMaterial({ color: 0xc8925d, roughness: 0.78 });
    const side = new THREE.MeshStandardMaterial({ color: 0xd7a873, roughness: 0.8 });
    const { w, d, h } = "xs" in model ? model.outer : {
      w: model.outer.corners, d: model.outer.across, h: model.outer.height,
    };
    const addPanel = (panel: Panel, horizontal: boolean) => {
      const mesh = new THREE.Mesh(extrudePanel(panel, thickness), horizontal ? wood : side);
      scene.add(mesh);
      return mesh;
    };
    const upright = (panel: Panel, x: number, y: number, angle: number) => {
      // Local Y runs down the drawing. Extrude towards the inside of the box.
      const mesh = addPanel(panel, false);
      mesh.rotation.set(-Math.PI / 2, 0, angle, "ZXY");
      mesh.position.set(x, y, panel.h);
    };
    if ("xs" in model) {
      for (const panel of model.panels) {
        const pose = panel.placement;
        if ("angle" in pose) {
          upright(panel, pose.x, pose.y, pose.angle);
        } else {
          const mesh = addPanel(panel, true);
          mesh.position.set(pose.x ?? 0, 0, pose.z);
          if (pose.lid) lid.current = mesh;
        }
      }
    } else {
      const vertices = hexVertices(w / 2);
      const wallStart = model.panels.length - vertices.length;
      model.panels.forEach((panel, index) => {
        const wall = index - wallStart;
        if (wall < 0) {
          addPanel(panel, true).position.z = index === 0 ? 0 : h - thickness;
        } else {
          const a = vertices[wall], b = vertices[(wall + 1) % vertices.length];
          upright(panel, w / 2 + a.x, d / 2 + a.y, Math.atan2(b.y - a.y, b.x - a.x));
        }
      });
    }

    const size = Math.max(w, d, h);
    const radius = Math.hypot(w, d, h) / 2;
    controls.target.set(w / 2, d / 2, h / 2);
    controls.minDistance = size * 0.5;
    sun.position.set(w, -d, h * 2.5);
    const ground = new THREE.GridHelper(size * 3, 30, 0xaaa4a0, 0xc9c3bf);
    ground.position.set(w / 2, d / 2, -0.5);
    ground.rotation.x = Math.PI / 2;
    scene.add(ground);

    const resize = () => {
      const width = Math.max(el.clientWidth, 1), height = Math.max(el.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
      const distance = radius * 1.05 / Math.sin(Math.min(halfFov, Math.atan(camera.aspect * Math.tan(halfFov))));
      camera.position.set(1, -1.6, 1.2).setLength(distance).add(controls.target);
      controls.maxDistance = distance * 4;
      camera.far = distance * 6;
      camera.updateProjectionMatrix();
    };
    el.appendChild(renderer.domElement);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    let raf = 0;
    const draw = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      lid.current = null;
      observer.disconnect();
      controls.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      });
      ground.geometry.dispose();
      ground.material.dispose();
      wood.dispose();
      side.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [model, thickness]);
  useEffect(() => {
    if (lid.current) lid.current.visible = !hideLid;
  }, [model, thickness, hideLid]);
  return <div ref={host} className="curved-box-3d" title={t("Drag to rotate, scroll to zoom")}>{unavailable && <div className="muted-text">{t("3D preview is not available on this computer.")}</div>}</div>;
}
