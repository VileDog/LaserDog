// QR code / barcode: a dialog to add one, and the same fields to edit one.
import { t } from "../lib/i18n";
import { useState } from "react";
import { setState, useStore } from "../lib/store";
import { addBarcode, BAR_NAMES, defaultBarcode, editBarcode, is2dBarcode } from "../lib/actions";
import { defaultVars, expand, hasTokens } from "../lib/variableText";
import type { BarKind, BarcodeSpec, VectorItem } from "../lib/types";
import { Num, Select, Toggle } from "./fields";

const EXAMPLES: Record<BarKind, string> = {
  qr: "https://… · WIFI:T:WPA;S:name;P:password;; · SN-{n:4}",
  microqr: t("A short label — up to 35 digits or about 15 letters, e.g. SN-{n:4}"),
  datamatrix: t("A part number, serial or link — e.g. PN-1042 SN-{n:6}"),
  code128: t("Letters, digits, punctuation — e.g. SME-{n:5}"),
  code39: t("A–Z, 0–9, spaces and - . $ / + % — e.g. ASSET-{n:4}"),
  code93: t("A–Z, 0–9, spaces and - . $ / + % — e.g. BIN 42"),
  codabar: t("Digits and - $ : / . + — e.g. 40156"),
  itf: t("Digits — e.g. 1234567890 (an odd count gets a check digit)"),
  ean13: t("12 digits (the check digit is added) — e.g. 400638133393"),
  ean8: t("7 digits (the check digit is added) — e.g. 9638507"),
  upca: t("11 digits (the check digit is added) — e.g. 03600029145"),
};

// grouped the way people look for them: square codes, shop barcodes, the rest
const KINDS: BarKind[] = ["qr", "microqr", "datamatrix", "ean13", "upca", "ean8", "code128", "code39", "code93", "itf", "codabar"];
const KIND_NOTES: Partial<Record<BarKind, string>> = {
  microqr: "small parts",
  datamatrix: "part marking",
  ean13: "retail",
  upca: t("US / Canada retail"),
  ean8: "small packs",
  itf: "cartons",
};

function BarcodeFields({ spec, onChange }: { spec: BarcodeSpec; onChange: (s: BarcodeSpec) => void }) {
  const vars = useStore((s) => s.doc.vars) ?? defaultVars();
  const [data, setData] = useState(spec.data);
  const up = (p: Partial<BarcodeSpec>) => onChange({ ...spec, ...p });
  const is1d = !is2dBarcode(spec.kind);
  const hasEc = spec.kind === "qr" || spec.kind === "microqr";
  return (
    <>
      <Select<BarKind>
        label={t("Type")}
        value={spec.kind}
        onChange={(kind) => up({ kind, module: is2dBarcode(kind) ? (is1d ? Math.max(spec.module, 0.5) : spec.module) : Math.min(spec.module, 0.4) })}
        options={KINDS.map((k): [BarKind, string] => [k, KIND_NOTES[k] ? `${BAR_NAMES[k]} — ${KIND_NOTES[k]}` : BAR_NAMES[k]])}
      />
      <label className="field">
        <span className="field-label">{t("Data")}</span>
        <textarea rows={2} value={data} placeholder={EXAMPLES[spec.kind]} onChange={(e) => setData(e.target.value)} onBlur={() => data !== spec.data && up({ data })} />
      </label>
      {hasTokens(data) && <div className="muted-text">{t("Next job encodes:")}{" "}<b>{expand(data, vars)}</b></div>}
      <div className="grid2">
        <Num label={is1d ? t("Narrowest bar") : t("Module size")} unit="mm" pick="code.module" value={spec.module} min={0.05} step={0.1} onChange={(module) => up({ module })} hint={is1d ? t("Width of the thinnest bar — 0.25–0.4 mm suits most scanners") : spec.kind === "qr" ? t("Size of one QR square — about 0.5 mm and up for phones") : t("Size of one square — 0.2–0.3 mm for a fiber laser and a handheld scanner, 0.5 mm and up for phones")} />
        {is1d ? (
          <Num label={t("Bar height")} unit="mm" pick="code.height" value={spec.height} min={1} step={1} onChange={(height) => up({ height })} />
        ) : hasEc ? (
          <Select
            label={t("Error correction")}
            value={spec.kind === "microqr" && spec.ec === "H" ? "Q" : spec.ec}
            onChange={(ec) => up({ ec })}
            options={spec.kind === "microqr" ? [["L", t("Low (7 %)")], ["M", t("Medium (15 %)")], ["Q", t("Quartile (25 %)")]] : [["L", t("Low (7 %)")], ["M", t("Medium (15 %)")], ["Q", t("Quartile (25 %)")], ["H", t("High (30 %) — survives scuffs")]]}
          />
        ) : (
          <span />
        )}
      </div>
      <Toggle label={t("Invert (burn the light parts)")} value={spec.invert} onChange={(invert) => up({ invert })} hint={t("For materials whose burn shows light: slate, anodized aluminum, painted surfaces")} />
      {spec.invert && <Toggle label={t("Include quiet zone")} value={spec.quiet} onChange={(quiet) => up({ quiet })} hint={t("Burn the blank margin scanners need, so the code reads against any background")} />}
    </>
  );
}

/** Object panel: edit the selected code. */
export function BarcodeEditor({ item }: { item: VectorItem }) {
  return (
    <div className="sub-box">
      <div className="mini-title">{t("Code")}</div>
      <BarcodeFields key={item.id} spec={item.barcode!} onChange={(s) => editBarcode(item.id, s)} />
    </div>
  );
}

let remembered: BarcodeSpec = defaultBarcode();

/** Tools ▸ QR Code / Barcode… */
export function BarcodeDialog() {
  const open = useStore((s) => s.barcodeOpen);
  const [spec, setSpec] = useState<BarcodeSpec>(remembered);
  if (!open) return null;
  const close = () => setState({ barcodeOpen: false });
  const set = (s: BarcodeSpec) => setSpec((remembered = s));
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal barcode-dialog">
        <header>
          <h2>{t("QR Code / Barcode")}</h2>
          <span className="muted-text">{t("Stays editable · works with variable text")}</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="barcode-body">
          <BarcodeFields spec={spec} onChange={set} />
          <div className="row">
            <span className="spacer" />
            <button className="btn" onClick={close}>{t("Cancel")}</button>
            <button
              className="btn primary"
              disabled={!spec.data.trim()}
              onClick={async () => {
                await addBarcode(spec);
                close();
              }}
            >{t("Add to design")}</button>
          </div>
          <div className="muted-text">{t("Put it on a Fill layer. Engrave a test first: scanners need crisp edges, so dial in power so modules don't bleed together.")}</div>
        </div>
      </div>
    </div>
  );
}
