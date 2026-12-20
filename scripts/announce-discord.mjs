#!/usr/bin/env node
// Announce a release in the #announcements channel of PiLight's Discord.
//
//   npm run announce                  make the picture and show the message, post nothing
//   npm run announce -- --post        post it (run after `npm run release-vms`)
//
// Options: --version X.Y.Z (default: tauri.conf.json), --headline "…" (default: the first item's title),
//          --shot file.png (a screenshot of the headline feature in PiLight's window; without it the card shows the
//          app icon), --crop x,y,w,h (the part of the screenshot to show, in its pixels), --no-everyone (don't notify everyone),
//          --thanks "…" (the thank-you line in your own words, in place of the one made from the pull requests).
// Everyone whose pull request was merged since the last X.Y.0 release is thanked by name (the user, 2026-12-19).
// The items are the bold titles of README.md ▸ "## What's new" ▸ "### X.Y.Z". The picture (1600×900 PNG) is drawn by
// Google Chrome without a window. The webhook address is secret: it's read from $PILIGHT_DISCORD_WEBHOOK or from
// ~/.config/pilight/discord-webhook, never from the repo.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
// it notifies everyone, so it posts only when told to, and an option it doesn't know stops it
const KNOWN = ["--post", "--dry-run", "--no-everyone", "--version", "--headline", "--shot", "--crop", "--thanks"];
const unknown = args.find((a) => a.startsWith("--") && !KNOWN.includes(a));
if (unknown) { console.error(`Unknown option ${unknown}. Options: ${KNOWN.join(" ")}. Nothing was posted.`); process.exit(1); }
const dry = !args.includes("--post") || args.includes("--dry-run");
const everyone = !args.includes("--no-everyone");
const version = opt("--version") ?? JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const SITE = "https://pilight.app/";

// ---- what's new
function whatsNew(v) {
  const lines = readFileSync(join(root, "README.md"), "utf8").split("\n");
  let inside = false, take = false;
  const items = [];
  for (const l of lines) {
    if (l.startsWith("## ")) { inside = l === "## What's new"; take = false; continue; }
    if (inside && l.startsWith("### ")) { take = l === `### ${v}`; continue; }
    if (!take) continue;
    const m = l.match(/^- \*\*(.+?)\*\*/);
    if (m && m[1] !== "Also:") items.push(m[1].replace(/[:.,]\s*$/, "").trim());
  }
  return items;
}
const items = whatsNew(version);
if (!items.length) { console.error(`README.md has no "### ${version}" list with **bold** titles under "## What's new".`); process.exit(1); }
const headline = opt("--headline") ?? items[0];
const rest = items.filter((x) => x !== headline);

// ---- thanks: other people's pull requests merged since the last X.Y.0 (bug-fix releases aren't announced)
function contributors() {
  const run = (cmd, ...a) => execFileSync(cmd, a, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  const tags = run("git", "tag", "--list", "v*").split("\n").filter(Boolean);
  const num = (t) => t.replace(/^v/, "").split(".").map(Number);
  const before = (a, b) => { const [x, y] = [num(a), num(b)]; const i = [0, 1, 2].find((n) => x[n] !== y[n]); return i !== undefined && x[i] < y[i]; };
  const last = tags.filter((t) => /^v\d+\.\d+\.0$/.test(t) && before(t, version)).sort((a, b) => (before(a, b) ? 1 : -1))[0];
  const to = tags.includes(`v${version}`) ? `v${version}` : "HEAD";
  const commits = new Set(run("git", "rev-list", last ? `${last}..${to}` : to).split("\n"));
  const prs = JSON.parse(run("gh", "pr", "list", "--state", "merged", "--limit", "500", "--json", "number,title,author,mergeCommit"));
  const owner = JSON.parse(run("gh", "repo", "view", "--json", "owner")).owner.login;
  const people = new Map();
  for (const pr of prs.sort((a, b) => a.number - b.number)) {
    if (pr.author.is_bot || pr.author.login === owner || !commits.has(pr.mergeCommit?.oid)) continue;
    // a title is someone else's text: no mentions or formatting
    people.set(pr.author.login, [...(people.get(pr.author.login) ?? []), pr.title.replace(/[@*_`~|<>\[\]\\]/g, "").trim()]);
  }
  return [...people];
}
const people = opt("--thanks") ? [] : contributors();
const thanks = opt("--thanks") ?? (people.length
  ? `**Thank you** to ${people.length === 1 ? "our contributor" : "our contributors"} ❤️\n${people.map(([who, what]) => `- [${who}](<https://github.com/${who}>): ${what.join("; ")}`).join("\n")}`
  : "");

// ---- the message
const message = [
  everyone ? "@everyone\n" : "",
  `**PiLight ${version}** 🔦`,
  SITE,
  "",
  ...items.map((x) => `- ${x}`),
  "",
  ...(thanks ? [thanks, ""] : []),
  "Update with **Check for Updates…** in PiLight, or download it from the link above.",
].join("\n");

// ---- the picture
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const [maj, min, patch] = version.split(".");
const big = patch === "0" ? `${maj}.${min}` : version;
const icon = readFileSync(join(root, "src-tauri/icons/icon.png")).toString("base64");
// --shot: a screenshot of the new feature (a PNG of PiLight's window) shown on the right, in place of the big icon
const shotFile = opt("--shot");
const shotPng = shotFile ? readFileSync(shotFile) : null;
const shot = shotPng ? shotPng.toString("base64") : null;
// --crop x,y,w,h: the part of the screenshot to show, in its own pixels (default: all of it)
const shotW = shotPng ? shotPng.readUInt32BE(16) : 0, shotH = shotPng ? shotPng.readUInt32BE(20) : 0;
const [kx, ky, kw, kh] = (opt("--crop") ?? `0,0,${shotW},${shotH}`).split(",").map(Number);
// shown as large as fits in the right-hand area
const k = Math.min(810 / kw, 620 / kh);
const shotHtml = shot ? `<div class="shot" style="width:${kw * k}px;height:${kh * k}px;top:${470 - (kh * k) / 2}px"><img src="data:image/png;base64,${shot}" style="width:${shotW * k}px;left:${-kx * k}px;top:${-ky * k}px"></div>` : "";
const [cx, cy] = shot ? [1180, 470] : [1225, 533]; // where the light comes from
const MAX = shot ? (headline.length > 20 ? 4 : 5) : 6; // a headline on two lines leaves room for fewer
const shown = rest.slice(0, MAX);
const more = rest.length - shown.length;
// beams fanning out from the laser spot, drawn the same every time (no randomness)
const beams = Array.from({ length: 26 }, (_, i) => {
  const a = (-170 + i * 13.6) * (Math.PI / 180);
  const r1 = 60 + (i * 37) % 50, r2 = 260 + (i * 71) % 260;
  const x = cx, y = cy;
  return `<line x1="${x + Math.cos(a) * r1}" y1="${y + Math.sin(a) * r1 * 0.55}" x2="${x + Math.cos(a) * r2}" y2="${y + Math.sin(a) * r2 * 0.55}" stroke="url(#beam)" stroke-width="${1.5 + (i % 3)}" stroke-linecap="round" opacity="${0.25 + (i % 4) * 0.12}"/>`;
}).join("");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  body { width: 1600px; height: 900px; overflow: hidden; font-family: -apple-system, "SF Pro Display", "Segoe UI", Helvetica, Arial, sans-serif;
    background: radial-gradient(1100px 700px at ${cx}px ${cy}px, #2b64c4 0%, #163a7a 38%, #0b1d3e 70%, #060f22 100%); color: #fff; }
  .grid { position: absolute; inset: 0; background-image: linear-gradient(rgba(143,190,255,.07) 1px, transparent 1px),
    linear-gradient(90deg, rgba(143,190,255,.07) 1px, transparent 1px); background-size: 56px 56px;
    mask-image: radial-gradient(900px 600px at ${cx}px ${cy}px, #000 20%, transparent 80%); }
  svg.fx { position: absolute; inset: 0; }
  .icon { position: absolute; right: 95px; top: 120px; width: 560px; height: 560px; filter: drop-shadow(0 30px 60px rgba(0,0,0,.5)); }
  .shot { position: absolute; left: 690px; overflow: hidden; border-radius: 14px; border: 1px solid rgba(190,215,255,.35);
    transform: perspective(2200px) rotateY(-9deg) rotateX(2deg); transform-origin: left center;
    box-shadow: 0 40px 90px rgba(0,0,0,.6), 0 0 70px rgba(90,160,255,.35); }
  .shot img { position: absolute; max-width: none; }
  .left { position: absolute; left: 96px; top: 84px; width: ${shot ? 600 : 760}px; }
  .brand img { width: 52px; height: 52px; vertical-align: -10px; margin-right: 12px; }
  .brand { font-size: 46px; font-weight: 800; letter-spacing: .5px; }
  .brand .pi { color: #8ec5ff; } .brand .light { color: #ffd97d; }
  .ver { font-size: 236px; font-weight: 800; line-height: .95; letter-spacing: -6px; margin: 18px 0 10px;
    background: linear-gradient(180deg, #ffffff 0%, #d6e8ff 55%, #8ec5ff 100%); -webkit-background-clip: text; color: transparent;
    filter: drop-shadow(0 0 28px rgba(120,180,255,.55)); }
  .head { font-size: 54px; font-weight: 750; line-height: 1.1; margin-bottom: 26px; text-shadow: 0 2px 18px rgba(0,0,0,.4); }
  ul { list-style: none; padding: 0; }
  li { font-size: 30px; line-height: 1.5; color: #dbe7f7; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  li::before { content: "+ "; color: #ffb36b; font-weight: 700; }
  .site { position: absolute; left: 96px; bottom: 60px; font-size: 30px; font-weight: 650; color: #ffd97d; letter-spacing: .5px; }
</style></head><body>
  <div class="grid"></div>
  <svg class="fx" width="1600" height="900"><defs>
    <linearGradient id="beam" x1="0" x2="1"><stop offset="0" stop-color="#cfe6ff"/><stop offset="1" stop-color="#4f9bff" stop-opacity="0"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="#e9f4ff" stop-opacity=".9"/><stop offset=".35" stop-color="#6fb2ff" stop-opacity=".35"/><stop offset="1" stop-color="#2b64c4" stop-opacity="0"/></radialGradient>
  </defs>${beams}<ellipse cx="${cx}" cy="${cy}" rx="420" ry="230" fill="url(#glow)"/></svg>
  ${shot ? shotHtml : `<img class="icon" src="data:image/png;base64,${icon}">`}
  <div class="left">
    <div class="brand">${shot ? `<img src="data:image/png;base64,${icon}">` : ""}<span class="pi">Pi</span><span class="light">Light</span></div>
    <div class="ver">${esc(big)}</div>
    <div class="head">${esc(headline)}</div>
    <ul>${shown.map((x) => `<li>${esc(x)}</li>`).join("")}${more > 0 ? `<li>and ${more} more</li>` : ""}</ul>
  </div>
  <div class="site">pilight.app</div>
</body></html>`;

const work = join(tmpdir(), "pilight-announce");
mkdirSync(work, { recursive: true });
const htmlFile = join(work, "card.html");
const png = join(work, `pilight-${version}.png`);
writeFileSync(htmlFile, html);
const chrome = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "google-chrome", "chromium"].find((c) => !c.startsWith("/") || existsSync(c));
execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
  "--window-size=1600,900", `--screenshot=${png}`, `file://${htmlFile}`], { stdio: "ignore" });
if (!existsSync(png)) { console.error("Chrome didn't make the picture."); process.exit(1); }

console.log(message);
console.log(`\nPicture: ${png}`);
if (dry) { console.log("Nothing posted: add --post to post it."); process.exit(0); }

// ---- post
const file = join(homedir(), ".config/pilight/discord-webhook");
const hook = (process.env.PILIGHT_DISCORD_WEBHOOK ?? (existsSync(file) ? readFileSync(file, "utf8") : "")).trim();
if (!hook.startsWith("https://discord.com/api/webhooks/")) { console.error(`No Discord webhook: put its address in ${file}.`); process.exit(1); }
const form = new FormData();
form.append("payload_json", JSON.stringify({
  content: message,
  username: "PiLight",
  avatar_url: "https://pilight.app/img/favicon.png",
  allowed_mentions: { parse: everyone ? ["everyone"] : [] },
  flags: 4, // no link preview under the message: the picture says it
  attachments: [{ id: 0, filename: `pilight-${version}.png` }],
}));
form.append("files[0]", new Blob([readFileSync(png)], { type: "image/png" }), `pilight-${version}.png`);
const res = await fetch(`${hook}?wait=true`, { method: "POST", body: form });
if (!res.ok) { console.error(`Discord said ${res.status}: ${(await res.text()).slice(0, 300)}`); process.exit(1); }
console.log("Posted in #announcements.");
