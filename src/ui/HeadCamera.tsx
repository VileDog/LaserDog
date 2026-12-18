import { t } from "../lib/i18n";
import { useState } from "react";
import { headCamSnap } from "../lib/cameraRuntime";
import { setState, toast, useStore } from "../lib/store";
import { linkCaps } from "../lib/caps";

/**
 * The xTool X1's head camera ("near"): a small floating window with the latest close-up.
 * Take a photo where the head is, or pick a spot on the design for the head to go and look
 * (laser off). Not modal, so the design stays clickable for picking.
 */
export function HeadCamera() {
  const cam = useStore((s) => s.headCam);
  const connected = useStore((s) => s.connected && linkCaps(s).tools);
  const busyJob = useStore((s) => !!s.progress?.running);
  const [zoom, setZoom] = useState(false);
  if (!cam.open) return null;
  const set = (patch: Partial<typeof cam>) => setState((s) => ({ headCam: { ...s.headCam, ...patch } }));
  const can = connected && !busyJob && !cam.busy;
  return (
    <div className={`modal head-cam${zoom ? " zoomed" : ""}`} role="dialog" aria-label={t("Head camera")}>
      <header>
        <h2>{t("Head camera")}</h2>
        <span className="muted-text">{cam.busy ? "" : cam.src ? t("Close-up {at}", { at: String(cam.at) }) : ""}</span>
        <button className="icon-btn" title={t("Close")} onClick={() => set({ open: false, picking: false })}>✕</button>
      </header>
      <div className="head-cam-view" onClick={() => cam.src && setZoom(!zoom)} title={cam.src ? (zoom ? t("Click to fit") : t("Click for full size")) : undefined}>
        {cam.busy ? (
          <div className="muted-text busy-line"><span className="spinner" />{t("Taking a close-up — keep the lid closed…")}</div>
        ) : cam.src ? (
          <img src={cam.src} alt={t("Close-up from the laser's head camera")} />
        ) : (
          <div className="muted-text">{t("The camera on the laser head looks straight down. Take a photo where the head is, or pick a spot to look at.")}</div>
        )}
      </div>
      <footer>
        <button className="btn" disabled={!can} onClick={() => headCamSnap().catch((e) => toast(String(e), "error"))}>{t("Take photo")}</button>
        <button className={cam.picking ? "btn primary" : "btn"} disabled={!can} onClick={() => set({ picking: !cam.picking })}
          title={t("Then click on the design: the head moves there (laser off) and takes a close-up. Esc to cancel")}>{t("Look at a spot")}</button>
        {cam.picking && <span className="muted-text">{t("Click on the design…")}</span>}
      </footer>
    </div>
  );
}
