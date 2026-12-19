// Shown when a laser backup (.pilaser) is opened: what's in it, then put it back (actions/backup.ts).
import { t } from "../lib/i18n";
import { restoreLaser } from "../lib/actions";
import { backupHolds } from "../lib/laserBackup";
import { setState, useStore } from "../lib/store";

export function RestoreLaserDialog() {
  const b = useStore((s) => s.restoreLaser);
  const here = useStore((s) => s.machines.find((m) => m.id === s.restoreLaser?.machine.id));
  if (!b) return null;
  const close = () => setState({ restoreLaser: null });
  const when = b.saved && !isNaN(Date.parse(b.saved)) ? new Date(b.saved).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal share-laser">
        <header>
          <h2>{t("Restore a Laser")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="share-body">
          <p><b>{b.machine.name}</b>{when && <span className="muted-text">{" "}{t("· backed up")}{" "}{when}</span>}</p>
          <p>{t("In this backup:")}{" "}{backupHolds(b).join(", ")}.</p>
          {here && (
            <p>
              {here.name === b.machine.name ? t("This laser is on your list.") : t("This laser is on your list as “{name}”.", { name: String(here.name) })}{" "}{t("Replace its settings and calibration with the ones in the backup, or add the backup as a second laser?")}</p>
          )}
          <p className="muted-text">{t("Material settings already in your Material Library stay as they are.")}{b.machine.controller === "xtool" ? (" " + t("On another computer, an xTool may ask to be paired again.")) : ""}
          </p>
          <div className="row">
            <span className="spacer" />
            <button className="btn" onClick={close}>{t("Cancel")}</button>
            {here && <button className="btn" onClick={() => restoreLaser(b, true)}>{t("Add as a Copy")}</button>}
            <button autoFocus className="btn primary" onClick={() => restoreLaser(b, false)}>{here ? t("Replace") : t("Add Laser")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
