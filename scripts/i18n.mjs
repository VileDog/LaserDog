#!/usr/bin/env node
// Collects every piece of interface text into the language files (docs/TRANSLATING.md):
//   t("…") in src/**/*.ts(x), tr("…") in src-tauri/src/**/*.rs
// - src/locales/_keys.json: every English text, sorted (the Pseudo test language is made from it)
// - src/locales/<code>.json: each text → its translation ("" = not translated yet, shows English). Translations
//   already there are kept; text no longer used is dropped (and counted).
// - src/locales/progress.json: how much of each language is translated (the Language list shows it).
// `--check`: change nothing, exit 1 if the files are out of date (text added or removed since the last run).
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LOCALES = join(ROOT, "src/locales");
const CODES = ["cs", "de", "es", "fr", "it", "pl", "uk", "zh-CN"];
const check = process.argv.includes("--check");

function walk(dir, exts, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => p.endsWith(e))) out.push(p);
  }
  return out;
}

// a string literal right after t( / tr( : "…", '…' or `…` without ${}
const unescape = (s, q) => s.replace(new RegExp(`\\\\([\\\\${q}nt])`, "g"), (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
const keys = new Set();
const bad = [];
const scan = (file, re, quotes) => {
  let src = readFileSync(file, "utf8");
  // i18n.ts explains t("…") in its comments: read only its code
  if (file.replaceAll("\\", "/").endsWith("/lib/i18n.ts")) src = src.split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n");
  for (const m of src.matchAll(re)) {
    const q = m[1], body = m[2];
    if (!quotes.includes(q)) continue;
    if (q === "`" && body.includes("${")) {
      bad.push(`${relative(ROOT, file)}: t(\`…\${…}…\`) can't be translated; use t("… {name} …", { name })`);
      continue;
    }
    keys.add(unescape(body, q));
  }
};
for (const f of walk(join(ROOT, "src"), [".ts", ".tsx"])) {
  if (f.includes("/locales/")) continue;
  scan(f, /(?<![\w.$])(?:t|tr)\(\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/g, `"'\``);
}
for (const f of walk(join(ROOT, "src-tauri/src"), [".rs"])) scan(f, /(?<![\w.])tr\(\s*(")((?:\\.|[^"\\])*)"/g, `"`);

const sorted = [...keys].sort((a, b) => a.localeCompare(b, "en"));
const out = { "_keys.json": JSON.stringify(sorted, null, 1) + "\n" };
const progress = {};
const report = [];
for (const code of CODES) {
  const path = join(LOCALES, `${code}.json`);
  const old = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  const next = Object.fromEntries(sorted.map((k) => [k, typeof old[k] === "string" ? old[k] : ""]));
  const done = sorted.filter((k) => next[k]).length;
  const dropped = Object.keys(old).filter((k) => !keys.has(k) && old[k]).length;
  progress[code] = sorted.length ? Math.round((done / sorted.length) * 1000) / 1000 : 0;
  out[`${code}.json`] = JSON.stringify(next, null, 1) + "\n";
  report.push(`${code}: ${done} of ${sorted.length} translated${dropped ? `, ${dropped} no longer used (dropped)` : ""}`);
}
out["progress.json"] = JSON.stringify(progress, null, 1) + "\n";

let stale = false;
for (const [f, text] of Object.entries(out)) {
  const p = join(LOCALES, f);
  const same = existsSync(p) && readFileSync(p, "utf8") === text;
  if (!same) stale = true;
  if (!check && !same) writeFileSync(p, text);
}
console.log(`${sorted.length} texts to translate.`);
for (const r of report) console.log("  " + r);
for (const b of bad) console.log("! " + b);
if (check && stale) {
  console.log("The language files are out of date: run npm run i18n.");
  process.exit(1);
}
if (bad.length) process.exit(1);
