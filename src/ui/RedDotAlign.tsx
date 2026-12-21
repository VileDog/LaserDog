// Red dot alignment (Tools ▸ Calibrate Laser… ▸ Red dot): burn a square with a cross in the middle, frame the
// same square with the red pointer, and nudge the pointer's offset and scale until it sits on the burn. Each nudge is
// saved to the laser straight away. Framing restarts after
// each nudge: Stop, wait for Idle, Frame again (the paths used on the B4), since a frame loops until stopped.
import { flat } from "../lib/galvoCal";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { jog, stopLaser } from "../lib/actions";
import { isGrbl } from "../lib/macros";
import { saveMachine } from "../lib/machineSettings";
import { getState, makeLayer, toast, useStore } from "../lib/store";
import type { Doc, GalvoSettings, Machine, Path } from "../lib/types";
import { Num } from "./fields";
import { CalSteps, type CalStep } from "./CalSteps";
import { t } from "../lib/i18n";

let lastBurn = { power: 20, speed: 500 };

type RedDot = Pick<GalvoSettings, "redDotOffsetX" | "redDotOffsetY" | "redDotScaleX" | "redDotScaleY">;

/** The target: a square half the field wide in the middle, and a small cross at its center (design mm). */
function target(m: Machine): { burn: Path[]; frame: [number, number][] } {
  const cx = m.bedW / 2, cy = m.bedH / 2;
  const h = Math.min(m.bedW, m.bedH) / 4;
  const arm = Math.max(2, h / 6);
  const sq: [number, number][] = [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h], [cx - h, cy - h]];
  const pts = (p: [number, number][]) => p.map(([x, y]) => ({ x, y }));
  return {
    burn: [
      { pts: pts(sq.slice(0, 4)), closed: true },
      { pts: pts([[cx - arm, cy], [cx + arm, cy]]), closed: false },
      { pts: pts([[cx, cy - arm], [cx, cy + arm]]), closed: false },
    ],
    frame: sq,
  };
}

const waitIdle = async () => {
  for (let i = 0; i < 30 && getState().status?.state === "Run"; i++) await new Promise((r) => setTimeout(r, 100));
};

/** Calibrate Laser…'s Red dot tab; `set` saves straight away. */
export function RedDotAlign({ m, set }: { m: Machine; set: (p: Partial<RedDot>) => void }) {
  const g = m.galvo!;
  const [v, setV] = useState(lastBurn);
  const setBurn = (p: Partial<typeof v>) => setV((o) => (lastBurn = { ...o, ...p }));
  const connected = useStore((s) => s.connected);
  const id = useStore((s) => s.machine?.id);
  const running = useStore((s) => !!s.progress?.running);
  const ready = connected && id === m.id;
  const [framing, setFraming] = useState(false);
  const [nudged, setNudged] = useState(false);
  // the burn has finished (its job ran and stopped)
  const [burned, setBurned] = useState(false);
  const burning = useRef<"" | "asked" | "running">("");
  useEffect(() => {
    if (running && burning.current === "asked") burning.current = "running";
    else if (!running && burning.current === "running") { burning.current = ""; setBurned(true); }
  }, [running]);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const tg = target(m);
  const act = async (what: string, f: () => Promise<void>) => {
    setErr("");
    setBusy(what);
    try {
      await f();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };
  const burn = () =>
    act("burn", async () => {
      burning.current = "asked";
      const layer = makeLayer(0, { name: "Red dot target", powerMax: v.power, speed: v.speed, airAssist: false });
      const doc: Doc = { layers: [layer], items: [{ kind: "vector", id: "red-dot-target", layerId: layer.id, name: "Red dot target", paths: tg.burn }] };
      await api.sendXtoolV2Job(getState().session, doc, flat(m), 0);
    });
  const frame = () =>
    framing
      ? act("stop", async () => { await stopLaser(); setFraming(false); })
      : act("frame", async () => { await api.frameXtoolV2(getState().session, tg.frame, flat(m), 0); setFraming(true); });

  // a nudge while framing: frame again with the new values (after a pause, so a run of clicks restarts it once)
  const latest = useRef(m);
  latest.current = m;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!framing) return;
    const timer = setTimeout(() => act("frame", async () => {
      await stopLaser();
      await waitIdle();
      await api.frameXtoolV2(getState().session, target(latest.current).frame, flat(latest.current), 0);
    }), 400);
    return () => clearTimeout(timer);
  }, [g.redDotOffsetX, g.redDotOffsetY, g.redDotScaleX, g.redDotScaleY]);
  // closing stops the frame
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);

  const r = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
  const move = (dx: number, dy: number, big: boolean) => {
    const k = big ? 10 : 1;
    set({ redDotOffsetX: r(g.redDotOffsetX + dx * k, 2), redDotOffsetY: r(g.redDotOffsetY + dy * k, 2) });
  };
  const size = (dx: number, dy: number, big: boolean) => {
    const k = big ? 10 : 1;
    set({ redDotScaleX: r((g.redDotScaleX || 1) + dx * k, 4), redDotScaleY: r((g.redDotScaleY || 1) + dy * k, 4) });
  };
  const nb = (label: string, tip: string, f: (big: boolean) => void) => (
    <button className="btn small" title={t("{tip} (Shift: ten times as far)", { tip })} onClick={(e) => { setNudged(true); f(e.shiftKey); }}>{label}</button>
  );

  const steps: CalStep[] = [
    {
      done: burned,
      title: t("Put a piece of scrap (card, wood or anodized metal) under the lens, focus, and burn the target: a square half the field wide with a cross in the middle"),
      body: (
        <>
          <div className="row">
            <button className="btn small go" disabled={!ready || !!busy || running} onClick={burn}>{t("Burn")}</button>
            {running && !framing && <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>}
          </div>
          <div className="calibrate-settings">
            <Num label={t("Power")} unit="%" value={v.power} min={1} max={100} step={1} onChange={(power) => setBurn({ power })} />
            <Num label={t("Speed")} unit="mm/s" value={v.speed} min={1} step={50} onChange={(speed) => setBurn({ speed })} />
          </div>
        </>
      ),
    },
    {
      done: nudged && !framing,
      title: t("Frame it and, without moving the scrap, nudge the red square onto the burned one: the arrows move it, the other buttons size it. The frame starts again after each nudge; stop it when they match."),
      body: (
        <>
          <button className="btn small" disabled={!ready || !!busy || (running && !framing)} onClick={frame}>{framing ? t("Stop Frame") : t("Frame")}</button>
          <div className="red-dot-pad">
            <div className="red-dot-arrows">
              <span />{nb("↑", t("Move the red frame up 0.1 mm"), (b) => move(0, 0.1, b))}<span />
              {nb("←", t("Move the red frame left 0.1 mm"), (b) => move(-0.1, 0, b))}
              <button className="btn small" title={t("Back to no offset and no scale")} onClick={() => set({ redDotOffsetX: 0, redDotOffsetY: 0, redDotScaleX: 1, redDotScaleY: 1 })}>{t("Reset")}</button>
              {nb("→", t("Move the red frame right 0.1 mm"), (b) => move(0.1, 0, b))}
              <span />{nb("↓", t("Move the red frame down 0.1 mm"), (b) => move(0, -0.1, b))}<span />
            </div>
            <div className="red-dot-sizes">
              {nb(t("Wider"), t("Make the red frame 0.1 % wider"), (b) => size(0.001, 0, b))}
              {nb(t("Narrower"), t("Make the red frame 0.1 % narrower"), (b) => size(-0.001, 0, b))}
              {nb(t("Taller"), t("Make the red frame 0.1 % taller"), (b) => size(0, 0.001, b))}
              {nb(t("Shorter"), t("Make the red frame 0.1 % shorter"), (b) => size(0, -0.001, b))}
            </div>
          </div>
          <div className="muted-text">
            {t("Offset {x} × {y} mm, scale {sx} × {sy}.", { x: r(g.redDotOffsetX, 2), y: r(g.redDotOffsetY, 2), sx: r(g.redDotScaleX || 1, 4), sy: r(g.redDotScaleY || 1, 4) })}{" "}
            {t("Saved for this laser as you go.")}
          </div>
        </>
      ),
    },
  ];

  // the field, small: the burned target, and the red frame where the settings put it (drawn 10× off, so a nudge shows)
  const k = 10;
  const red = tg.frame.map(([x, y]) => {
    const cx = m.bedW / 2, cy = m.bedH / 2;
    return [cx + (x - cx) * (1 + ((g.redDotScaleX || 1) - 1) * k) + g.redDotOffsetX * k, cy + (y - cy) * (1 + ((g.redDotScaleY || 1) - 1) * k) - g.redDotOffsetY * k];
  });
  return (
    <div className="calibrate-position">
      <svg className="calibrate-bed" viewBox={`0 0 ${m.bedW} ${m.bedH}`} preserveAspectRatio="xMidYMid meet">
        <title>{t("The burned target, and the red frame (its offset drawn ten times larger so a nudge shows)")}</title>
        <rect x={0} y={0} width={m.bedW} height={m.bedH} className="bed" />
        {tg.burn.map((p, i) => <polyline key={i} className="target" points={(p.closed ? [...p.pts, p.pts[0]] : p.pts).map((q) => `${q.x},${q.y}`).join(" ")} />)}
        <polyline className="red-frame" points={red.map(([x, y]) => `${x},${y}`).join(" ")} />
      </svg>
      <CalSteps steps={steps}>
        {!ready && <p className="muted-text">{t("Connect to this laser first (Laser panel), then come back here.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </CalSteps>
    </div>
  );
}

let lastCross = { power: 20, speed: 10 };

/** Calibrate Laser…'s Red dot tab on a gantry laser (the user, 2026-12-20: the xTool D1, AlienCell X1…): engrave a small
 *  cross where the head is, jog until the dot or crosshair sits on it, and the head's move back is the dot's offset
 *  from the beam. */
export function HeadDotAlign({ m }: { m: Machine }) {
  const connected = useStore((s) => s.connected);
  const id = useStore((s) => s.machine?.id);
  const status = useStore((s) => s.status);
  const running = useStore((s) => !!s.progress?.running);
  const [v, setV] = useState(lastCross);
  const setBurn = (p: Partial<typeof v>) => setV((o) => (lastCross = { ...o, ...p }));
  const [cross, setCross] = useState<{ x: number; y: number } | null>(null);
  const [saved, setSaved] = useState(false);
  const [step, setStep] = useState(1);
  const [err, setErr] = useState("");
  const ready = connected && id === m.id && !!status?.hasPos;
  // PiLight engraves the cross and jogs the head itself on GRBL lasers; on others the dot is measured by hand
  if (!isGrbl(m)) {
    return (
      <p className="muted-text">
        {t("On this laser, measure it by hand: engrave a small cross, move the head until the dot sits on it, and type how far right and towards the front of the beam the dot is in Device Settings ▸ Machine ▸ Dot offset X / Y.")}
      </p>
    );
  }
  const engrave = async () => {
    setErr("");
    setSaved(false);
    const st = getState().status;
    if (!st?.hasPos) return setErr(t("The laser hasn't reported where the head is yet. Try again in a moment."));
    const s = Math.max(1, Math.round((m.sMax * v.power) / 100));
    const on = `${m.dynamicPower ? "M4" : "M3"} S${s}`, f = Math.round(v.speed * 60);
    // a 10 mm cross centered on the head, which ends where it began
    const lines = ["G91", "M5", "G0 X-5", on, `G1 X10 F${f}`, "M5", "G0 X-5 Y-5", on, `G1 Y10 F${f}`, "M5", "G0 Y-5", "G90"];
    try {
      await api.frameJob(getState().session, lines.join("\n"));
      setCross({ x: st.x, y: st.y });
    } catch (e) {
      setErr(String(e));
    }
  };
  const save = () => {
    const st = getState().status;
    const mm = getState().machine;
    if (!cross || !st?.hasPos || !mm) return;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    // the dot is on the cross the beam engraved: it shines that far from where the beam is now
    const x = r2(cross.x - st.x), y = r2(cross.y - st.y);
    saveMachine({ ...mm, redDot: { frame: true, ...mm.redDot, on: true, x, y } });
    setSaved(true);
    toast(t("Red dot saved: {x} mm across, {y} mm front to back from the beam.", { x: String(x), y: String(y) }));
  };
  const feed = Math.min(m.maxRate || 3000, 1200);
  const jb = (label: string, dx: number, dy: number) => (
    <button className="btn small" disabled={!ready || running} onClick={() => jog(dx, dy, step, feed)}>{label}</button>
  );
  const steps: CalStep[] = [
    {
      done: !!cross,
      title: t("Put a piece of scrap under the head, focus, and engrave a small cross where the head is"),
      body: (
        <>
          <div className="row">
            <button className="btn small go" disabled={!ready || running} onClick={engrave}>{t("Engrave the Cross")}</button>
          </div>
          <div className="calibrate-settings">
            <Num label={t("Power")} unit="%" value={v.power} min={1} max={100} step={1} onChange={(power) => setBurn({ power })} />
            <Num label={t("Speed")} unit="mm/s" value={v.speed} min={1} step={1} onChange={(speed) => setBurn({ speed })} />
          </div>
        </>
      ),
    },
    {
      done: saved,
      title: t("Turn on the red dot or crosshair, move the head until it sits right on the middle of the cross, and save"),
      body: (
        <>
          <div className="red-dot-pad">
            <div className="red-dot-arrows">
              <span />{jb("↑", 0, -1)}<span />
              {jb("←", -1, 0)}
              <select value={step} onChange={(e) => setStep(+e.target.value)} title={t("How far each arrow moves the head")}>
                {[0.1, 1, 10].map((d) => <option key={d} value={d}>{d} mm</option>)}
              </select>
              {jb("→", 1, 0)}
              <span />{jb("↓", 0, 1)}<span />
            </div>
          </div>
          <button className="btn small go" disabled={!ready || !cross || running} onClick={save}>{t("Save: the Dot Is on the Cross")}</button>
          {m.redDot && <div className="muted-text">{t("Now: {x} mm across, {y} mm front to back from the beam.", { x: String(m.redDot.x), y: String(m.redDot.y) })}</div>}
        </>
      ),
    },
  ];
  return (
    <div className="calibrate-position">
      <CalSteps steps={steps}>
        {!ready && <p className="muted-text">{t("Connect to this laser first (Laser panel), then come back here.")}</p>}
        {err && <div className="warning">⚠ {err}</div>}
      </CalSteps>
    </div>
  );
}
