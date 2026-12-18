// Galvo delay test (Tools ▸ Calibrate Laser… ▸ Laser timing): a grid of small squares, one row per delay
// (laser on — JCZ cards only; BSL doesn't send one —, laser off, corner), five values per row around the laser's own,
// each square its own layer with `galvoDelays` (the encoders send that layer's delays; everything else is the laser's).
// The user clicks the cleanest square in each row; Use These saves them to the laser.
import { flat } from "../lib/galvoCal";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { stopLaser } from "../lib/actions";
import { getState, makeLayer, toast, useStore } from "../lib/store";
import { t } from "../lib/i18n";
import type { Doc, GalvoSettings, Item, Layer, Machine, Path } from "../lib/types";
import { Num } from "./fields";
import { CalSteps, type CalStep } from "./CalSteps";

let lastBurn = { power: 30, speed: 1000 };

type Kind = "laserOn" | "laserOff" | "polygon";
const FIELD: Record<Kind, keyof GalvoSettings> = { laserOn: "laserOnDelay", laserOff: "laserOffDelay", polygon: "polygonDelay" };
const ROWS: { kind: Kind; label: () => string; look: () => string }[] = [
  { kind: "laserOn", label: () => t("Laser on delay"), look: () => t("Too short: a blob or hook where each line starts. Too long: the start is missing.") },
  { kind: "laserOff", label: () => t("Laser off delay"), look: () => t("Too short: lines stop short. Too long: a dot where each line ends.") },
  { kind: "polygon", label: () => t("Corner delay"), look: () => t("Too short: rounded corners. Too long: a burned dot in each corner.") },
];
const STEP = 50;
const CELL = 8;
const PITCH = 12;

/** Five values with the laser's own (to 10 µs) in the middle, 50 µs apart; near 0 it moves left, none below 0. */
export function delaySteps(cur: number): number[] {
  const c = Math.max(0, Math.round(cur / 10) * 10);
  const all = [...new Set([c - 100, c - 50, c, c + 50, c + 100, c + 150, c + 200].filter((v) => v >= 0).concat(c < 100 ? [0] : []))].sort((x, y) => x - y);
  const i = all.indexOf(c);
  const from = Math.max(0, Math.min(i - 2, all.length - 5));
  return all.slice(from, from + 5);
}

/** One square: its outline (four corners) and three lines across (three starts, three ends), design mm. */
function cell(x: number, y: number): Path[] {
  const pts = (p: [number, number][]) => p.map(([a, b]) => ({ x: a, y: b }));
  return [
    { pts: pts([[x, y], [x + CELL, y], [x + CELL, y + CELL], [x, y + CELL]]), closed: true },
    ...[2, 4, 6].map((d) => ({ pts: pts([[x + 1.5, y + d], [x + CELL - 1.5, y + d]]), closed: false })),
  ];
}

/** Calibrate Laser…'s Laser timing tab; Use These saves straight away. */
export function DelayTest({ m, set }: { m: Machine; set: (p: Partial<GalvoSettings>) => void }) {
  const g = m.galvo!;
  // on a BSL card only fiber and MOPA lasers get a laser-on delay: elsewhere that row would show nothing
  const rows = ROWS.filter((r) => r.kind !== "laserOn" || m.controller === "bjjcz" || m.kind === "fiber" || m.kind === "mopa");
  const [v, setV] = useState(lastBurn);
  const setBurn = (p: Partial<typeof v>) => setV((o) => (lastBurn = { ...o, ...p }));
  const connected = useStore((s) => s.connected);
  const id = useStore((s) => s.machine?.id);
  const running = useStore((s) => !!s.progress?.running);
  const ready = connected && id === m.id;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [picked, setPicked] = useState<Partial<Record<Kind, number>>>({});
  const [saved, setSaved] = useState(false);
  // the burn has finished
  const [burned, setBurned] = useState(false);
  const burning = useRef<"" | "asked" | "running">("");
  useEffect(() => {
    if (running && burning.current === "asked") burning.current = "running";
    else if (!running && burning.current === "running") { burning.current = ""; setBurned(true); }
  }, [running]);

  const steps = Object.fromEntries(rows.map((r) => [r.kind, delaySteps(g[FIELD[r.kind]] as number)])) as Record<Kind, number[]>;
  const w = 4 * PITCH + CELL, h = (rows.length - 1) * PITCH + CELL;
  const x0 = m.bedW / 2 - w / 2, y0 = m.bedH / 2 - h / 2;

  const burn = async () => {
    setErr("");
    setBusy(true);
    burning.current = "asked";
    try {
      const layers: Layer[] = [];
      const items: Item[] = [];
      rows.forEach((r, j) =>
        steps[r.kind].forEach((val, i) => {
          const layer = makeLayer(layers.length, { name: `${r.label()} ${val} µs`, powerMax: v.power, speed: v.speed, airAssist: false, galvoDelays: { [r.kind]: val } });
          layers.push(layer);
          const paths = cell(x0 + i * PITCH, y0 + j * PITCH);
          // which way up: a short line over the top-left square
          if (i === 0 && j === 0) paths.push({ pts: [{ x: x0, y: y0 - 2 }, { x: x0 + 3, y: y0 - 2 }], closed: false });
          items.push({ kind: "vector", id: `delay-${r.kind}-${i}`, layerId: layer.id, name: layer.name, paths });
        }),
      );
      const doc: Doc = { layers, items };
      await api.sendXtoolV2Job(getState().session, doc, flat(m), 0);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  const use = () => {
    const p: Partial<GalvoSettings> = {};
    for (const [k, val] of Object.entries(picked) as [Kind, number][]) (p as Record<string, number>)[FIELD[k]] = val;
    set(p);
    setSaved(true);
    toast(t("Laser timing saved."));
  };

  // the map: the grid as burned, a value under each square; click to pick
  const S = 5; // px per mm
  const map = (
    <svg className="delay-map" viewBox={`-30 -14 ${w * S + 60} ${h * S + 40}`}>
      <line className="delay-mark" x1={0} y1={-10} x2={3 * S} y2={-10} />
      {rows.map((r, j) =>
        steps[r.kind].map((val, i) => {
          const x = i * PITCH * S, y = j * PITCH * S;
          const cur = val === Math.round((g[FIELD[r.kind]] as number) / 10) * 10;
          const on = picked[r.kind] === val;
          return (
            <g key={`${r.kind}-${i}`} className={`delay-cell${on ? " on" : ""}${cur ? " cur" : ""}`} onClick={() => { setSaved(false); setPicked((o) => ({ ...o, [r.kind]: val })); }}>
              <rect className="hit" x={x - 6} y={y - 6} width={CELL * S + 12} height={CELL * S + 22} rx={4} />
              <rect x={x} y={y} width={CELL * S} height={CELL * S} />
              {[2, 4, 6].map((d) => <line key={d} x1={x + 1.5 * S} y1={y + d * S} x2={x + (CELL - 1.5) * S} y2={y + d * S} />)}
              <text x={x + (CELL * S) / 2} y={y + CELL * S + 12}>{val}</text>
            </g>
          );
        }),
      )}
    </svg>
  );

  const all = rows.every((r) => picked[r.kind] != null);
  const calSteps: CalStep[] = [
    {
      done: burned,
      title: t("Put something that shows fine detail under the lens (anodized aluminum, card), focus, and burn the grid: a small square for each value, one row per delay"),
      body: (
        <>
          <div className="row">
            <button className="btn small go" disabled={!ready || busy || running} onClick={burn}>{t("Burn")}</button>
            {running && <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>}
          </div>
          <div className="calibrate-settings">
            <Num label={t("Power")} unit="%" value={v.power} min={1} max={100} step={1} onChange={(power) => setBurn({ power })} />
            <Num label={t("Speed")} unit="mm/s" value={v.speed} min={1} step={50} onChange={(speed) => setBurn({ speed })} />
          </div>
        </>
      ),
    },
    {
      done: all,
      title: t("Click the cleanest square in each row of the picture (µs; the laser's own value is in bold)"),
      body: (
        <div className="delay-rows">
          {rows.map((r) => (
            <div key={r.kind}>
              <b>{r.label()}</b>{picked[r.kind] != null && <span className="muted-text"> → {picked[r.kind]} µs</span>}
              <div className="muted-text">{r.look()}</div>
            </div>
          ))}
        </div>
      ),
    },
    {
      done: saved,
      title: t("Save the picked values"),
      body: <button className="btn small primary" disabled={!Object.keys(picked).length || saved} onClick={use}>{saved ? t("Saved ✓") : t("Use These")}</button>,
    },
  ];
  return (
    <div className="calibrate-position">
      <div className="calibrate-bed delay-pic">{map}</div>
      <CalSteps steps={calSteps}>
        {!ready && <p className="muted-text">{t("Connect to this laser first (Laser panel), then come back here.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </CalSteps>
    </div>
  );
}
