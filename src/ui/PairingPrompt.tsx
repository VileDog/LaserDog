// "Allow PiLight on your laser": shown while an xTool waits for the user to accept the connection (a button on
// the laser, or a prompt on its screen). People don't watch the Console, and the laser only waits 2 minutes.
import { t as tr } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, events } from "../lib/api";
import { connectLaser, disconnectLaser, stopLaser } from "../lib/actions";
import { getState, setState, useStore } from "../lib/store";

type Pairing = { state: "waiting" | "done" | "failed"; text: string; seconds: number };

type Ask = { id: string; title: string; text: string };

/** "Open the laser's lid" and the like: the laser waits for the user; closes by itself when the laser sees it done. */
function LaserAsk() {
  const [a, setA] = useState<Ask | null>(null);
  useEffect(() => {
    const un = events.prompt((e) => setA(e.state === "waiting" ? { id: e.id, title: e.title ?? tr("The laser needs you"), text: e.text ?? "" } : null));
    return () => { un.then((f) => f()); };
  }, []);
  if (!a) return null;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={a.title}>
        <h2>{a.title}</h2>
        <p>{a.text}</p>
        <div className="row">
          <span className="spacer" />
          <button className="btn" onClick={() => { setA(null); stopLaser(); }}>{tr("Cancel")}</button>
          {a.id === "lid" && <button className="btn primary" onClick={() => { setA(null); api.laserPromptOk(getState().session); }}>{tr("It's already open")}</button>}
        </div>
      </div>
    </div>
  );
}

/** "Sending the job to the laser…": from Start until the laser has the file. Uploads take a few
 * seconds with no sign of life on the laser, and people pressed Start again (the user, 2026-12-02). */
function UploadNote() {
  const up = useStore((s) => s.upload);
  const name = useStore((s) => s.machine?.name);
  useEffect(() => {
    if (!up) return;
    // never stuck on screen: give up after 3 minutes (the Console has the details)
    const t = setTimeout(() => getState().upload?.since === up.since && setState({ upload: null }), 180_000);
    return () => clearTimeout(t);
  }, [up]);
  if (!up) return null;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={tr("Sending the job to the laser")} aria-live="polite">
        <h2><span className="spinner" /> {up.state === "preparing" ? tr("Preparing the job…") : tr("Sending the job to the laser…")}</h2>
        <p>
          {up.state === "sending" && up.kb != null ? (tr("{v} to {v2}.", { v: String(up.kb < 1024 ? tr("{v} KB", { v: String(up.kb.toFixed(0)) }) : tr("{v} MB", { v: String((up.kb / 1024).toFixed(1)) })), v2: String(name ?? tr("your laser")) }) + " ") : ""}{tr("This usually takes a few seconds.")}</p>
        <p className="muted-text">{tr("LaserDog will say when the laser is ready.")}</p>
      </div>
    </div>
  );
}

export function PairingPrompt() {
  return <><PairingAsk /><LaserAsk /><UploadNote /></>;
}

function PairingAsk() {
  const machine = useStore((s) => s.machine);
  const [p, setP] = useState<Pairing | null>(null);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const un = events.pairing((e) => {
      if (e.state === "done") return setP(null);
      setP(e);
      setLeft(e.seconds);
    });
    return () => { un.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (p?.state !== "waiting") return;
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [p]);
  if (!p) return null;
  const galvo = machine?.motion === "galvo";
  const cancel = () => { setP(null); disconnectLaser(); };
  const retry = async () => { setP(null); await disconnectLaser(); connectLaser(); };
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label={tr("Allow LaserDog on your laser")}>
        {p.state === "waiting" ? (
          <>
            <div className="pairing-icon" aria-hidden>🔗</div>
            <h2>{tr("Allow LaserDog on your laser")}</h2>
            <p>
              {machine?.name ?? tr("Your laser")}{" "}{tr("is asking whether to let LaserDog connect.")}{" "}
              {galvo ? tr("Accept it on the laser's screen, or press its button.") : tr("Press the button on the laser, or accept it on its screen.")}
            </p>
            <p className="muted-text">{tr("This only happens the first time. Waiting")}{" "}{time}…</p>
            <div className="row"><span className="spacer" /><button className="btn" onClick={cancel}>{tr("Cancel")}</button></div>
          </>
        ) : (
          <>
            <h2>{tr("The laser didn't allow LaserDog")}</h2>
            <p>{/timed out|timeout|no answer/i.test(p.text) ? tr("Nobody accepted it on the laser in time.") : p.text}</p>
            <p className="muted-text">{tr("Try again, and accept it on the laser when it asks (its button, or its screen).")}</p>
            <div className="row">
              <span className="spacer" />
              <button className="btn" onClick={() => setP(null)}>{tr("Close")}</button>
              <button className="btn primary" autoFocus onClick={retry}>{tr("Try again")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
