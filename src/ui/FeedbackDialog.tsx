// Help ▸ Send Feedback: a note to PiLight's developer that isn't a bug report or a feature request. No account
// needed: it goes through PiLight's report service (relay/) into a private issue, with the PiLight version, the
// system and the current laser's name. The email is optional, for a reply.
import { t } from "../lib/i18n";
import { useState } from "react";
import { api } from "../lib/api";
import { setState, toast, useStore } from "../lib/store";

export function FeedbackDialog() {
  const open = useStore((s) => s.helpOpen === "feedback");
  const machine = useStore((s) => s.machine);
  const [message, setMessage] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return null;
  const close = () => setState({ helpOpen: null });
  const laser = machine ? [machine.maker, machine.model].filter(Boolean).join(" ") || machine.name : "";
  const send = async () => {
    setBusy(true);
    try {
      await api.sendFeedback({ message: message.trim(), ...(contact.trim() ? { contact: contact.trim() } : {}), ...(laser ? { laser } : {}) });
      toast(t("Thanks! Your feedback has been sent to PiLight's developer."));
      setMessage("");
      close();
    } catch (e) {
      toast(t("Couldn't send the feedback: {e}", { e: String(e) }), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal gs-dialog feedback-dialog" role="dialog" aria-label={t("Send Feedback")}>
        <header>
          <h2>{t("Send Feedback")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="gs-body">
          <p>{t("What do you like, what's awkward, what would make LaserDog better for you? For something that's broken, use")}{" "}<b>{t("Help ▸ Report a Problem…")}</b>{" "}{t("instead.")}</p>
          <textarea autoFocus value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("Your feedback")} />
          <input type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder={t("Your email, if you'd like a reply (optional)")} />
          <div className="muted-text">{t("Sent privately to PiLight's developer, with the PiLight version, your system")}{laser ? (" " + t("and your laser ({laser})", { laser: String(laser) })) : ""}{t(". Nothing else.")}</div>
          <div className="row">
            <span className="spacer" />
            <button className="btn" onClick={close}>{t("Cancel")}</button>
            <button className="btn primary" disabled={busy || !message.trim()} onClick={send}>{busy ? t("Sending…") : t("Send")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
