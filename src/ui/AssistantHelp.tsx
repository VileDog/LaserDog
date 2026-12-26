// Help ▸ Using an AI Assistant: what an assistant (Claude…) can do in PiLight, switching it on,
// connecting it, and what it can never do (start the laser). The machinery: src/lib/mcp.ts, mcp.rs.
import { t } from "../lib/i18n";
import { useEffect, useState } from "react";
import { api, inTauri, type McpInfo } from "../lib/api";
import { mcpSetup } from "../lib/mcp";
import { usePrefs } from "../lib/prefs";
import { setState, toast, useStore } from "../lib/store";

export function AssistantHelp() {
  const open = useStore((s) => s.helpOpen === "assistant");
  const prefs = usePrefs();
  const [info, setInfo] = useState<McpInfo | null>(null);
  useEffect(() => {
    if (!open || !inTauri) return;
    api.mcpConfig(prefs.mcpEnabled, prefs.mcpAllowMotion).then(setInfo).catch(() => {});
  }, [open, prefs.mcpEnabled, prefs.mcpAllowMotion]);
  if (!open) return null;
  const close = () => setState({ helpOpen: null });
  const exe = info?.exe ?? "";
  const { desktop, code } = mcpSetup(exe);
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(t("{what} copied.", { what: String(what) }))).catch(() => toast(t("Couldn't copy."), "error"));
  const status = !prefs.mcpEnabled
    ? t("Off. Switch it on in Preferences first.")
    : info?.error
      ? t("Switched on, but not running: {error}", { error: String(info.error) })
      : info?.running
        ? t("On, and listening on this computer only.{v}", { v: String(prefs.mcpAllowMotion ? (" " + t("Assistants may move the laser (laser off).")) : (" " + t("Moving the laser is off."))) })
        : "Starting…";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal gs-dialog assistant-help" role="dialog" aria-label={t("Using an AI Assistant")}>
        <header>
          <h2>{t("Using an AI Assistant")}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="gs-body">
          <section>
            <p>{t("An AI assistant such as")}{" "}<b>{t("Claude")}</b>{" "}{t("can work in LaserDog with you: you describe what you want, and it draws it on the open design, sets up the layers and prepares the job. You watch every change appear on the canvas, and")}<b>{" "}{t("Undo")}</b>{" "}{t("takes back anything you don't like. It works with any assistant that supports MCP (the Model Context Protocol), such as Claude Desktop and Claude Code.")}</p>
            <div className="muted-text">{t("Try asking:")}</div>
            <ul>
              <li>{t("“Make a 100 mm round coaster with ‘Steve's Workshop’ round the edge and a star in the middle. Cut the outline, engrave the rest.”")}</li>
              <li>{t("“Nest these parts as tightly as you can with 2 mm between them.”")}</li>
              <li>{t("“Set the cut layer to my 3 mm basswood setting and tell me how long the job will take.”")}</li>
              <li>{t("“Put the names in this list on 12 name tags, 60 × 20 mm, in a grid.”")}</li>
            </ul>
          </section>

          <section>
            <h3>{t("1 · Switch it on")}</h3>
            <p>{t("LaserDog ▸ Preferences ▸ Assistant: turn on")}{" "}<b>{t("Let AI assistants work in LaserDog")}</b>.</p>
            <div className={`assistant-status ${prefs.mcpEnabled && info?.running ? "on" : ""}`}>{status}</div>
            <div className="row">
              <button className="btn small" onClick={() => setState({ helpOpen: null, prefsOpen: true })}>{t("Open Preferences…")}</button>
            </div>
          </section>

          <section>
            <h3>{t("2 · Connect your assistant")}</h3>
            <p>
              <b>{t("Claude Desktop:")}</b>{" "}{t("Settings ▸ Developer ▸ Edit Config. Paste this into the file (or add the “pilight” part to the")}{" "}<code>mcpServers</code>{" "}{t("already there), save, and quit and reopen Claude Desktop.")}</p>
            {exe && <pre className="mcp-snippet">{desktop}</pre>}
            <p><b>{t("Claude Code:")}</b>{" "}{t("run this once in a terminal; LaserDog is then there in every session.")}</p>
            {exe && <pre className="mcp-snippet">{code}</pre>}
            <p><b>{t("Other assistants:")}</b>{" "}{t("add an MCP server that runs")}{" "}<code>{exe || "LaserDog"}</code>{" "}{t("with the argument")}{" "}<code>--mcp</code>.</p>
            <div className="row">
              <button className="btn small" disabled={!exe} onClick={() => copy(desktop, t("Claude Desktop settings"))}>{t("Copy for Claude Desktop")}</button>
              <button className="btn small" disabled={!exe} onClick={() => copy(code, t("Claude Code command"))}>{t("Copy Claude Code command")}</button>
            </div>
            <div className="muted-text">{t("These point at this copy of LaserDog. If you move it or install it somewhere else, copy them again.")}</div>
          </section>

          <section>
            <h3>{t("What it can do")}</h3>
            <ul>
              <li>{t("See the design, its layers and their settings, your material library, the laser's status, and a picture of the design to check its own work.")}</li>
              <li>{t("Add artwork, pictures, shapes and text; move, size, turn, group, weld, offset, array and nest them; delete them.")}</li>
              <li>{t("Add layers and change their settings, or apply a material from your library.")}</li>
              <li>{t("Prepare the job: running time, size and any warnings. Save the project.")}</li>
              <li>{t("If you allow it: home the laser, jog the head, frame the job and turn the rotary, all with the laser off.")}</li>
            </ul>
          </section>

          <section className="assistant-safety">
            <h3>{t("What it can never do")}</h3>
            <p>
              <b>{t("Start the laser.")}</b>{" "}{t("Only you can, with")}{" "}<b>{t("Start")}</b>{t(". LaserDog gives the assistant no way to start a job, fire the beam or send its own commands to the laser, and while it's working LaserDog refuses anything that could turn the laser on. When a job is ready it asks you to check it and press Start.")}</p>
            <p className="muted-text">{t("If you press Start at the moment the assistant is doing something, LaserDog asks you to press it again in a moment. Moving the laser is a separate switch, off until you turn it on: leave it off whenever someone might have their hands in the machine.")}</p>
          </section>

          <section>
            <h3>{t("Good to know")}</h3>
            <ul>
              <li>{t("LaserDog must be open with the switch on. If it isn't, the assistant says so and asks you to open it.")}</li>
              <li>{t("The assistant works in millimeters, whatever units you see.")}</li>
              <li>{t("Each change is one step of Undo (⌘Z / Ctrl+Z), just like your own.")}</li>
              <li>{t("The connection stays on this computer and needs a secret key that only your assistant's settings know. What the assistant reads from LaserDog (your design, layers, materials and pictures of the design) goes to the assistant's service, like anything you share in a chat with it.")}</li>
            </ul>
          </section>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn primary" onClick={close}>{t("Close")}</button>
        </footer>
      </div>
    </div>
  );
}
