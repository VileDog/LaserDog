// Connect didn't work: why, with the choice to simulate the laser instead or try again. PiLight never simulates by
// itself: it can't tell a laser that isn't there from one switched off, and nobody should wait for a burn that won't come.
import { useState } from "react";
import { connectOrOffer, simulateLaser } from "../lib/actions";
import { t } from "../lib/i18n";
import { maybeNoLocalNetwork } from "../lib/shortcuts";
import { setState, useStore } from "../lib/store";

export function ConnectFailed() {
  const failed = useStore((s) => s.connectFailed);
  const [busy, setBusy] = useState(false);
  if (!failed) return null;
  const close = () => setState({ connectFailed: null });
  const again = async () => {
    setBusy(true);
    try {
      await connectOrOffer(); // closes this once connected, or says the new reason
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-back" onKeyDown={(e) => { if (e.key === "Escape" && !busy) close(); }}>
      <div className="modal pairing-dialog" role="dialog" aria-label={t("Couldn't connect to {laser}", { laser: failed.laser })}>
        <h2>{t("Couldn't connect to {laser}", { laser: failed.laser })}</h2>
        <p>{failed.why}</p>
        {maybeNoLocalNetwork(failed.why) && (
          <p>{t("If the laser is on and its address is right, macOS may be keeping LaserDog off your network. Open System Settings ▸ Privacy & Security ▸ Local Network and turn LaserDog on. If it's already on, select it and remove it with – (macOS 27.2 and later), then quit and reopen LaserDog and allow it when asked.")}</p>
        )}
        <p className="muted-text">{t("You can simulate it instead: jobs run in the Virtual Laser window and nothing burns.")}</p>
        <div className="row">
          <button className="btn" disabled={busy} onClick={close}>{t("Cancel")}</button>
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={() => { close(); void simulateLaser(); }}>{t("Simulate")}</button>
          <button className="btn primary" autoFocus disabled={busy} onClick={again}>{busy ? t("Connecting…") : t("Try Again")}</button>
        </div>
      </div>
    </div>
  );
}
