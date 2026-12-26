// About LaserDog: opened from the menu or by clicking the logo in the toolbar.
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { setState, useStore } from "../lib/store";
import { api } from "../lib/api";
import laserDogLogo from "../assets/laserdog-logo.png";

const LASERDOG_REPO = "https://github.com/VileDog/LaserDog";
const PILIGHT_REPO = "https://github.com/stevemakeseverything/PiLight";

export function AboutDialog() {
  const open = useStore((s) => s.aboutOpen);
  const [version, setVersion] = useState("");
  useEffect(() => { if (open) getVersion().then(setVersion).catch(() => {}); }, [open]);
  if (!open) return null;
  const close = () => setState({ aboutOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal about-dialog" role="dialog" aria-label={t("About LaserDog")}>
        <button className="icon-btn about-x" onClick={close} autoFocus>✕</button>
        <img className="about-logo" src={laserDogLogo} alt="" />
        <div className="about-text">
          <div className="brand about-name"><span className="brand-laser">Laser</span><span className="brand-dog">Dog</span></div>
          {version && <div className="about-version">{t("Version")}{" "}{version}</div>}
          <div className="about-legal">
            {t("Copyright © 2026 PiLight Developers")}<br />
            {t("LaserDog by VileDog Labs")}<br />
            {t("Licensed under MIT or Apache-2.0.")}
          </div>
          <div className="about-links">
            <button className="link-btn" onClick={() => void api.openUrl(LASERDOG_REPO)}>{t("LaserDog on GitHub")}</button>
            <button className="link-btn" onClick={() => void api.openUrl(PILIGHT_REPO)}>{t("Original PiLight project")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
