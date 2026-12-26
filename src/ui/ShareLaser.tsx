// Device Settings ▸ Share This Laser…: send a configured laser's settings to PiLight so it can join the
// Manufacturer / Model list (or save them as a file). Only the maker, model and type go public; the settings
// and the email stay in PiLight's private reports (`sharedLasers.ts` says what's left out).
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, type UsbLaser } from "../lib/api";
import { shareLaser, shareMaterials } from "../lib/sharedLasers";
import { setState, toast, useStore } from "../lib/store";
import { sharePackage } from "./LaserDeviceEditor";
import { Toggle } from "./fields";
import type { Machine } from "../lib/types";
import { driverOf } from "../lib/pidev/drivers";

export function ShareLaserDialog({ m, close }: { m: Machine; close: () => void }) {
  const [maker, setMaker] = useState(m.maker ?? "");
  const [model, setModel] = useState(m.model ?? "");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [usb, setUsb] = useState<UsbLaser | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState("");
  // this laser's material settings (the library is kept per laser): offered, on by default
  const library = useStore((s) => s.library.entries);
  const materials = shareMaterials(library, m);
  const [withMaterials, setWithMaterials] = useState(true);
  // a galvo card on USB: its numbers let Find My Laser recognize this model
  useEffect(() => {
    if (!driverOf(m)?.galvoCard) return;
    api.findUsbLasers().then((l) => setUsb(l.find((u) => u.controller === m.controller) ?? null)).catch(() => {});
  }, [m.controller]);
  const ready = maker.trim() !== "" && model.trim() !== "";
  const profile = () => shareLaser(m, maker, model, usb ? { vid: usb.vid, pid: usb.pid, maker: usb.maker, product: usb.product } : undefined, withMaterials ? materials : undefined);
  const report = () => ({ profile: profile(), contact: email.trim() || null, note: note.trim() || null });
  const send = async () => {
    setBusy(true);
    try {
      setSent(await api.sendLaserShare(report()));
    } catch (e) {
      toast(String(e), "error");
    }
    setBusy(false);
  };
  // the laser as a laser device file (.pidev) anyone can import, or to finish in the Laser Device Editor
  const pkg = () => sharePackage(m, maker, model, { usb: usb ?? undefined, materials: withMaterials ? materials : undefined });
  const saveFile = async () => {
    try {
      const p = pkg();
      const { saveDeviceFile } = await import("../lib/pidev/installed");
      if (await saveDeviceFile(p.json, p.files)) {
        toast(t("Saved. Anyone with LaserDog can import it (drop it on the LaserDog window)."));
        close();
      }
    } catch (e) {
      toast(String(e), "error");
    }
  };
  const editAsDevice = () => {
    setState({ deviceEditor: { start: pkg() } });
    close();
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal share-laser">
        <header>
          <h2>{t("Share This Laser")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        {sent ? (
          <div className="share-body">
            <p>{t("Sent ✓ Thank you! Once it's checked, this laser will be in PiLight's list for everyone who has one.")}</p>
            <div className="row">
              <button className="btn" onClick={() => void api.openUrl(sent)}>{t("See it on GitHub")}</button>
              <span className="spacer" />
              <button className="btn primary" onClick={close}>{t("Done")}</button>
            </div>
          </div>
        ) : (
          <div className="share-body">
            <p className="muted-text">{t("Got a laser working that isn't in PiLight's list? Send its settings, and PiLight can add it, so the next person who has one just picks it from the list.")}</p>
            <div className="grid2">
              <label className="field">
                <span className="field-label">{t("Manufacturer")}</span>
                <input value={maker} placeholder={t("e.g. ComMarker")} onChange={(e) => setMaker(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">{t("Model")}</span>
                <input value={model} placeholder={t("e.g. Omni 1 (150 mm lens)")} onChange={(e) => setModel(e.target.value)} />
              </label>
            </div>
            <label className="field">
              <span className="field-label">{t("Anything to know? (optional)")}</span>
              <textarea rows={3} value={note} placeholder={t("Where the settings came from, what you've tried, what doesn't work yet…")} onChange={(e) => setNote(e.target.value)} />
            </label>
            <label className="field">
              <span className="field-label">{t("Your email (optional, kept private)")}</span>
              <input type="email" value={email} placeholder={t("Only if LaserDog may ask you about it")} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {materials.length > 0 && (
              <Toggle
                label={t("Include my material settings for this laser ({length})", { length: String(materials.length) })}
                value={withMaterials}
                onChange={setWithMaterials}
                hint={t("Speeds, powers and frequencies you've saved in the Material Library for this laser. They come with it for the next person, with a note to check them on a scrap first")}
              />
            )}
            <div className="share-what muted-text">
              <b>{t("What's sent:")}</b>{" "}{t("the work area, speeds, controller and connection type")}{m.motion === "galvo" ? t(", the scan head settings") : ""}{t(", the Device Settings pages and macros")}{usb ? t(", the USB card's name ({maker} {product})", { maker: String(usb.maker), product: String(usb.product) }) : ""}
              {withMaterials && materials.length ? t(", and your {length} material setting{s}", { length: String(materials.length), s: String(materials.length === 1 ? "" : "s") }) : ""}.{" "}
              {m.galvo?.cor ? (t("Its lens corrections and any field calibration you made are included, so the next person's laser comes ready to burn.") + " ") : ""}{t("Not sent: your computer's connection details or the laser's name. Only the manufacturer, model and type appear in public.")}</div>
            <div className="row">
              <button className="btn" disabled={!ready} onClick={saveFile} title={t("Save it as a laser device file (.pidev) to share yourself")}>{t("Save as File…")}</button>
              <button className="btn" disabled={!ready} onClick={editAsDevice} title={t("Open it in the Laser Device Editor: add versions, pictures, materials, then save or share the file")}>{t("Edit as a Device…")}</button>
              <span className="spacer" />
              <button className="btn" onClick={close}>{t("Cancel")}</button>
              <button className="btn primary" disabled={!ready || busy} onClick={send}>{busy ? <><span className="spinner" />{t("Sending…")}</> : t("Send to PiLight")}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
