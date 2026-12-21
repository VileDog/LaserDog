// Unverified lasers: catalog models nobody has confirmed with PiLight yet. After a job finishes on one, PiLight asks
// once (a note, and a banner in Device Settings) whether it works; "It works" sends a one-line report to PiLight's
// report service (maker, model, PiLight version, system, connection: nothing personal, no settings).
import { t } from "./i18n";
import { api } from "./api";
import { getState, setState, toast } from "./store";
import { rememberMachine } from "./machineSettings";
import { onJobEnd } from "./jobLog";
import { unverifiedModel } from "./laserCatalog";
import { realLink, simulating } from "./connKinds";
import type { Machine } from "./types";

/** store a change to a saved laser without touching the planned job */
function keep(next: Machine) {
  setState((s) => ({ machine: s.machine?.id === next.id ? next : s.machine, machines: s.machines.map((x) => (x.id === next.id ? next : x)) }));
  rememberMachine(next);
}

/** Watch for the first finished job on an unverified laser (called once at start). */
export function watchFirstJobs() {
  return onJobEnd((r) => {
    if (r !== "finished") return;
    const m = getState().machine;
    // a simulated job says nothing about the laser
    if (!m || m.jobDone || simulating(getState())) return;
    keep({ ...m, jobDone: true });
    if (unverifiedModel(m) && !m.worksSent)
      toast(t("First job done on the {maker} {model}. This model isn't verified with PiLight yet: if it went well, say so in Device Settings.", { maker: String(m.maker), model: String(m.model) }));
  });
}

/** The user says this laser works (Test OK…): tell PiLight's developer, and stop asking. Their comments and
 *  email, if any, are filed privately by the report service. */
export async function sendWorks(m: Machine, extra: { comment?: string; contact?: string } = {}): Promise<Machine> {
  const s = getState();
  await api.sendWorksReport({
    maker: m.maker, model: m.model, kind: m.kind, controller: m.controller,
    connection: m.id === s.machine?.id ? realLink(s).connKind : m.connKind, link: m.link,
    ...(extra.comment?.trim() ? { comment: extra.comment.trim() } : {}),
    ...(extra.contact?.trim() ? { contact: extra.contact.trim() } : {}),
  });
  const next = { ...m, worksSent: true };
  if (s.machines.some((x) => x.id === m.id)) keep(next);
  // a laser from the user's own device file: the file now says it works (docs/PIDEV.md §11.4)
  if (m.device) {
    const { markDeviceVerified } = await import("./pidev/installed");
    if (await markDeviceVerified(m.device.id).catch(() => false)) toast(t("Your {maker} {model} device file now says it works.", { maker: String(m.maker), model: String(m.model) }));
  }
  return next;
}
