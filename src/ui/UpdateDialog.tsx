// Help ▸ Check for Updates: the newest PiLight on GitHub, what's new in it, and Install and Restart.
// Releases are on the public website repo, so it needs no GitHub account (Rust: updater.rs).
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { api, inTauri, type UpdateInfo } from "../lib/api";
import { getPrefs } from "../lib/prefs";
import { getState, setState, useStore } from "../lib/store";
import { Markdown } from "./Markdown";

/** what a start-up check found, so the dialog opens on it without asking GitHub again */
let found: UpdateInfo | null = null;
// LaserDog has no release feed yet. Do not offer PiLight installers to this app.
const LASERDOG_RELEASES_CONFIGURED = false;

/** At start-up (if that's switched on): quietly ask GitHub, and open the dialog only for a newer PiLight. */
export function checkAtStart() {
  if (!inTauri || !LASERDOG_RELEASES_CONFIGURED) return;
  // the last update couldn't swap the app (macOS refused): say how to finish it by hand
  api.updateFailed().then((mnt) => {
    if (mnt == null) return;
    void message(
      mnt
        ? t("LaserDog couldn't replace itself in Applications: macOS didn't allow it. The new version is open in a Finder window: drag LaserDog onto the Applications folder there, choose Replace, then open LaserDog again.")
        : t("LaserDog couldn't replace itself in Applications: macOS didn't allow it. Download the new version from the release page and drag LaserDog onto Applications, choosing Replace."),
      { title: t("Update not finished"), kind: "warning" },
    );
  }).catch(() => {});
  if (!getPrefs().checkUpdatesOnStart) return;
  setTimeout(async () => {
    try {
      const info = await api.updateCheck();
      if (info.newer) {
        found = info;
        setState({ updateOpen: true });
      }
    } catch {
      // offline: say nothing at start-up
    }
  }, 4000);
}

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export function UpdateDialog() {
  const open = useStore((s) => s.updateOpen);
  if (LASERDOG_RELEASES_CONFIGURED) return <ReleaseUpdateDialog />;
  if (!open) return null;
  const close = () => setState({ updateOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal update-dialog" role="dialog" aria-label={t("LaserDog Updates")}>
        <header><h2>{t("LaserDog Updates")}</h2><button className="icon-btn" onClick={close} autoFocus>✕</button></header>
        <div className="update-body"><p>{t("LaserDog releases are not configured yet.")}</p></div>
      </div>
    </div>
  );
}

function ReleaseUpdateDialog() {
  const open = useStore((s) => s.updateOpen);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<"" | "checking" | "downloading">("");
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);

  const check = async () => {
    setErr("");
    setBusy("checking");
    try {
      setInfo(await api.updateCheck());
    } catch (e) {
      setInfo(null);
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    if (!open) return;
    setProg(null);
    if (found) {
      setInfo(found);
      found = null;
    } else check();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const un = api.onUpdateProgress(setProg);
    return () => { un.then((f) => f()); };
  }, [open]);

  if (!open) return null;
  const close = () => busy !== "downloading" && setState({ updateOpen: false });

  const install = async () => {
    if (!info?.assetId || !info.assetName) return;
    if (getState().dirty && !(await ask(t("LaserDog restarts to update. Unsaved changes will be lost unless autosave has kept them. Update anyway?"), { title: t("Update LaserDog"), kind: "warning" }))) return;
    setErr("");
    setBusy("downloading");
    try {
      await api.updateInstall(info.assetId, info.assetName);
      // PiLight quits from here; the installer takes over
    } catch (e) {
      setErr(String(e));
      setBusy("");
    }
  };

  const linux = !info?.assetId && info?.newer;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal update-dialog" role="dialog" aria-label={t("Check for Updates")}>
        <header>
          <h2>{t("LaserDog Updates")}</h2>
          <button className="icon-btn" onClick={close} disabled={busy === "downloading"}>✕</button>
        </header>
        <div className="update-body">
          {busy === "checking" && <p>{t("Looking for a newer LaserDog…")}</p>}
          {info && !busy && !info.newer && <p>{t("You have the newest LaserDog, version")}{" "}{info.current}.</p>}
          {info?.newer && (
            <>
              <p><b>LaserDog {info.latest}</b>{" "}{t("is out. You have")}{" "}{info.current}.</p>
              {info.notes && <Markdown className="update-notes" text={info.notes} />}
              {linux && <p className="muted-text">{t("Download the new Linux package from the release page.")}</p>}
            </>
          )}
          {busy === "downloading" && (
            <div className="update-progress">
              <progress value={prog?.done ?? 0} max={prog?.total || info?.assetSize || 1} />
              <span className="muted-text">
                {prog ? t("{v} of {v2}", { v: String(mb(prog.done)), v2: String(mb(prog.total || info?.assetSize || 0)) }) : t("Starting the download…")}{" "}{t("· LaserDog restarts when it's in place")}</span>
            </div>
          )}
          {err && <p className="update-error">{err}</p>}
        </div>
        <footer>
          {info?.page && <button className="btn small" onClick={() => api.openUrl(info.page)}>{t("Release page")}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={check} disabled={!!busy}>{t("Check again")}</button>
          {info?.newer && info.assetId && (
            <button className="btn primary" onClick={install} disabled={!!busy}>{t("Install and Restart")}</button>
          )}
        </footer>
      </div>
    </div>
  );
}
