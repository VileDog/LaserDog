// The photos of a Material Library setting: the strip in its details, one opened large, and taking one with a USB camera.
import { useEffect, useRef, useState } from "react";
import { ask, open as openFile } from "@tauri-apps/plugin-dialog";
import { t } from "../lib/i18n";
import { toast, useStore } from "../lib/store";
import { summary, type MaterialEntry } from "../lib/library";
import { addPhotos, deletePhoto, updatePhoto } from "../lib/libraryActions";
import { changedSince, photoUrl, PHOTO_EXTENSIONS, readPicture, storePhoto, type MaterialPhoto } from "../lib/materialPhotos";
import { listCameras } from "../lib/cameraRuntime";
import { takeDrops } from "../lib/dropTarget";
import { PopSelect, useSpeedUnit } from "./fields";

const say = (e: unknown) => toast(e instanceof Error ? e.message : String(e), "error");

export function PhotoImg({ id, className, alt = "" }: { id: string; className?: string; alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    let on = true;
    setUrl(null);
    setLost(false);
    photoUrl(id).then((u) => on && setUrl(u), () => on && setLost(true));
    return () => { on = false; };
  }, [id]);
  return url ? <img className={className} src={url} alt={alt} draggable={false} /> : <span className={className} title={lost ? t("This photo's file is missing") : undefined}>{lost ? "?" : ""}</span>;
}

export function MaterialPhotos({ entry }: { entry: MaterialEntry }) {
  const [shown, setShown] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const photos = entry.photos ?? [];

  const addFiles = async (paths: string[]) => {
    setBusy(true);
    try {
      for (const p of paths) addPhotos(entry.id, [await storePhoto(await readPicture(p), entry.settings)]);
    } catch (e) {
      say(e);
    } finally {
      setBusy(false);
    }
  };
  // photos dropped on the window go to this setting instead of the design
  const latest = useRef(addFiles);
  latest.current = addFiles;
  useEffect(() => takeDrops((paths) => void latest.current(paths)), []);

  const choose = async () => {
    const f = await openFile({ multiple: true, filters: [{ name: t("Photo"), extensions: PHOTO_EXTENSIONS }] });
    if (f) addFiles(Array.isArray(f) ? f : [f]);
  };
  const at = photos.findIndex((p) => p.id === shown);
  return (
    <div className="field lib-photos">
      <span className="field-label">{t("Photos")}</span>
      <div className="lib-photo-strip">
        {photos.map((p) => (
          <button key={p.id} className="lib-photo" onClick={() => setShown(p.id)} title={p.note || t("Open the photo")}>
            <PhotoImg id={p.id} alt={p.note || t("Photo of the result")} />
          </button>
        ))}
        <div className="lib-photo-add">
          <button className="btn small" disabled={busy} onClick={choose} title={t("Photos of what this setting did. You can also drop them on the window.")}>{t("Add photo…")}</button>
          <button className="btn small" disabled={busy} onClick={() => setCamera(true)} title={t("With a camera on this computer")}>{t("Take photo…")}</button>
        </div>
      </div>
      {at >= 0 && <Viewer entry={entry} photos={photos} at={at} go={(i) => setShown(photos[i].id)} close={() => setShown(null)} />}
      {camera && <TakePhoto entry={entry} close={() => setCamera(false)} />}
    </div>
  );
}

function Viewer({ entry, photos, at, go, close }: { entry: MaterialEntry; photos: MaterialPhoto[]; at: number; go: (i: number) => void; close: () => void }) {
  const units = useStore((s) => s.units);
  const su = useSpeedUnit();
  const p = photos[at];
  const remove = async () => {
    if (!(await ask(t("Delete this photo?"), { title: t("Delete photo"), kind: "warning" }))) return;
    close();
    deletePhoto(entry.id, p.id);
  };
  return (
    <div className="modal-back" style={{ zIndex: 60 }} onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
      if (e.key === "ArrowLeft" && at > 0) go(at - 1);
      if (e.key === "ArrowRight" && at < photos.length - 1) go(at + 1);
    }}>
      <div className="modal photo-view" role="dialog" aria-label={t("Photo")}>
        <header>
          <h2>{entry.material}</h2>
          {photos.length > 1 && <span className="muted-text">{t("{n} of {total}", { n: at + 1, total: photos.length })}</span>}
          <button className="icon-btn" autoFocus onClick={close}>✕</button>
        </header>
        <div className="photo-stage">
          {at > 0 && <button className="photo-go left" aria-label={t("Previous photo")} onClick={() => go(at - 1)}>‹</button>}
          <PhotoImg id={p.id} alt={p.note || t("Photo of the result")} />
          {at < photos.length - 1 && <button className="photo-go right" aria-label={t("Next photo")} onClick={() => go(at + 1)}>›</button>}
        </div>
        <div className="photo-foot">
          <div className="muted-text">
            {[p.shows ? summary(p.shows, units, su) : "", p.taken && !isNaN(Date.parse(p.taken)) ? new Date(p.taken).toLocaleDateString() : ""].filter(Boolean).join(" · ")}
            {changedSince(p, entry.settings) && <span className="photo-changed"> · {t("this setting was changed after the photo")}</span>}
          </div>
          <div className="row">
            <textarea className="grow" rows={2} value={p.note} onChange={(e) => updatePhoto(entry.id, p.id, { note: e.target.value })} placeholder={t("What the photo shows, e.g. after sanding, 2 coats of oil…")} />
            <button className="btn danger" onClick={remove}>{t("Delete")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A live picture from a camera on this computer. Its own stream: the camera over the bed keeps running. */
function TakePhoto({ entry, close }: { entry: MaterialEntry; close: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [cams, setCams] = useState<{ id: string; label: string }[]>([]);
  const [cam, setCam] = useState("");
  const [live, setLive] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let on = true;
    let stream: MediaStream | null = null;
    setLive(false);
    setErr("");
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error(t("Camera access isn't available in this window."));
        const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: cam ? { exact: cam } : undefined, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
        if (!on) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.current!.srcObject = s;
        await video.current!.play();
        if (!on) return;
        setLive(true);
        // the cameras' names are only told once one is allowed
        const list = await listCameras();
        if (on) setCams(list);
      } catch (e) {
        const name = (e as Error)?.name;
        if (on) setErr(name === "NotFoundError" ? t("No camera found on this computer.") : name === "NotAllowedError" ? t("LaserDog isn't allowed to use the camera. You can allow it in your system's privacy settings.") : t("Could not open the camera: {e}", { e: String((e as Error)?.message ?? e) }));
      }
    })();
    return () => { on = false; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cam]);
  const snap = async () => {
    try {
      addPhotos(entry.id, [await storePhoto(video.current!, entry.settings)]);
      close();
    } catch (e) {
      say(e);
    }
  };
  const current = cam || (video.current?.srcObject as MediaStream | null)?.getVideoTracks()[0]?.getSettings().deviceId || "";
  return (
    <div className="modal-back" style={{ zIndex: 60 }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } }}>
      <div className="modal photo-view" role="dialog" aria-label={t("Take a photo")}>
        <header>
          <h2>{t("Take a Photo")}</h2>
          <button className="icon-btn" autoFocus onClick={close}>✕</button>
        </header>
        <div className="photo-stage">
          <video ref={video} muted playsInline />
          {err ? <div className="photo-wait">{err}</div> : !live && <div className="photo-wait">{t("Opening the camera…")}</div>}
        </div>
        <div className="photo-foot">
          <div className="row">
            {cams.length > 1 && <PopSelect value={current} onChange={setCam} options={cams.map((c) => ({ value: c.id, label: c.label }))} />}
            <span className="spacer" />
            <button className="btn" onClick={close}>{t("Cancel")}</button>
            <button className="btn primary" disabled={!live} onClick={snap}>{t("Take Photo")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
