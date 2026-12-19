#!/usr/bin/env python3
"""Turn the user guide's Markdown pages (docs/help/NN-slug.md) into the website's help pages (site/help/).

Run from the repo root:  python3 scripts/make-help.py
Edit the Markdown, never the HTML: every page in site/help/ is written again on each run. No libraries needed: a
small Markdown reader for what the guide uses (headings, paragraphs, lists, bold / italic / code, links, images,
quotes with Tip / Note / Warning, tables, code blocks, rules; HTML comments are dropped), plus {{file.new}} for one of
the app's button icons (see docs/help/README.md).
"""
import posixpath
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs" / "help"
OUT = ROOT / "site" / "help"
# the website's own address (the user registered it 2026-12-15): canonical links and the sitemap
SITE_URL = "https://pilight.app"


def load_icons() -> dict[str, str]:
    """Icon id → its <svg>. The toolbar and menu icons are the app's own (src/lib/icons.json); the ones the app draws
    beside their buttons are copied in docs/help/icons.json, and each copy is checked against the app's source."""
    icons = {}

    def svg(body, box="0 0 24 24", attrs=""):
        base = {"fill": "none", "stroke": "currentColor", "stroke-width": "1.6"}
        base.update(re.findall(r'([\w-]+)="([^"]*)"', attrs))
        at = " ".join(f'{k}="{v}"' for k, v in base.items())
        return (f'<span class="ic" aria-hidden="true"><svg width="18" height="18" viewBox="{box}" {at} stroke-linecap="round" '
                f'stroke-linejoin="round">{body}</svg></span>')

    shared = (ROOT / "src" / "lib" / "icons.json").read_text(encoding="utf-8")
    for name, i in json.loads(shared).items():
        body = f'<path d="{i["d"]}"/>' if i.get("d") else ""
        if i.get("dash"):
            body += f'<path d="{i["dash"]}" stroke-dasharray="2 2.5"/>'
        if i.get("fill"):
            body += f'<path d="{i["fill"]}" fill="currentColor" stroke="none"/>'
        body += i.get("svg", "")
        n = i.get("box", 24)
        icons[name] = svg(body, f"0 0 {n} {n}", f'stroke-width="{i.get("w", 1.6)}"')
    # icons the app draws from icons.json count as drawn by the app (its markup is JSON-escaped there)
    app = "".join(p.read_text(encoding="utf-8") for p in [ROOT / "src" / "App.tsx", *(ROOT / "src" / "ui").glob("*.tsx")]) + shared.replace('\\"', '"')
    library = re.findall(r'type: "(\w+)"', (ROOT / "src" / "lib" / "shapeLibrary.ts").read_text(encoding="utf-8"))
    for name, i in json.loads((SRC / "icons.json").read_text(encoding="utf-8")).items():
        if name.split(".", 1)[1] not in library:  # the library's shapes are worked out in code, so there's no path to find
            for d in re.findall(r' d="([^"]+)"', i["svg"]):
                if d not in app:
                    raise SystemExit(f"docs/help/icons.json: the app no longer draws {name} this way; copy its new icon")
        icons[name] = svg(i["svg"], i.get("box", "0 0 24 24"), i.get("attrs", ""))
    return icons


ICONS = load_icons()


def icon(m) -> str:
    """{{file.new}} → the icon, kept on the same line as the word after it."""
    if m.group(1) not in ICONS:
        raise SystemExit(f"No icon called {m.group(1)} (src/lib/icons.json, docs/help/icons.json)")
    return f'<span class="ic-keep">{ICONS[m.group(1)]}&nbsp;</span>' if m.group(2) else ICONS[m.group(1)]


def slugify(text: str) -> str:
    """A heading's anchor: lowercase, spaces as hyphens, other punctuation dropped (as GitHub does)."""
    t = re.sub(r"<[^>]+>", "", text).strip().lower()
    t = re.sub(r"[^\w\s-]", "", t)
    return re.sub(r"\s", "-", t)


def inline(text: str) -> str:
    """Bold, italic, code, links and images inside a line."""
    codes: list[str] = []

    def keep(m):
        codes.append("<code>" + html.escape(m.group(1)) + "</code>")
        return f"\x00{len(codes) - 1}\x00"

    text = re.sub(r"`([^`]+)`", keep, text)
    text = html.escape(text, quote=False)
    text = re.sub(r"!\[([^\]]*)\]\(([^)\s]+)\)", lambda m: f'<img src="{link(m.group(2))}" alt="{m.group(1)}">', text)
    text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", lambda m: f'<a href="{link(m.group(2))}">{m.group(1)}</a>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<em>\1</em>", text)
    text = re.sub(r"(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)", r"<em>\1</em>", text)
    text = re.sub(r"\{\{([\w.]+)\}\}(\s?)", icon, text)
    return re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], text)


def link(href: str) -> str:
    """Links between guide pages point at the HTML pages."""
    return re.sub(r"^(\d\d-[\w-]+)\.md(#.*)?$", lambda m: m.group(1) + ".html" + (m.group(2) or ""), href)


def convert(md: str):
    """Markdown → (title, body HTML, [(anchor, heading)] of the ## sections, plain text per section for search)."""
    md = re.sub(r"<!--.*?-->", "", md, flags=re.S)
    lines = md.split("\n")
    out: list[str] = []
    toc: list[tuple[str, str]] = []
    search: list[dict] = []
    title = ""
    section = {"anchor": "", "heading": "", "text": []}
    i = 0

    def flush_section():
        if section["text"] or section["heading"]:
            search.append({"anchor": section["anchor"], "heading": section["heading"],
                           "text": re.sub(r"\s+", " ", " ".join(section["text"])).strip()})

    def plain(s: str) -> str:
        return re.sub(r"<[^>]+>", "", inline(s)).replace("&nbsp;", " ")

    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        # fenced code
        if line.startswith("```"):
            j = i + 1
            while j < len(lines) and not lines[j].startswith("```"):
                j += 1
            out.append("<pre><code>" + html.escape("\n".join(lines[i + 1:j])) + "</code></pre>")
            i = j + 1
            continue
        # headings
        m = re.match(r"^(#{1,4})\s+(.*)$", line)
        if m:
            level, text = len(m.group(1)), m.group(2).strip()
            if level == 1:
                title = text
            else:
                anchor = slugify(text)
                out.append(f'<h{level} id="{anchor}">{inline(text)}<a class="anchor" href="#{anchor}" aria-label="Link to this section"></a></h{level}>')
                if level == 2:
                    toc.append((anchor, plain(text)))
                    flush_section()
                    section = {"anchor": anchor, "heading": plain(text), "text": []}
                else:
                    section["text"].append(plain(text))
            i += 1
            continue
        if re.match(r"^(-{3,}|\*{3,})\s*$", line):
            out.append("<hr>")
            i += 1
            continue
        # quotes (Tip / Note / Warning)
        if line.startswith(">"):
            j = i
            body = []
            while j < len(lines) and lines[j].startswith(">"):
                body.append(lines[j][1:].lstrip())
                j += 1
            text = " ".join(b for b in body)
            kind = "note"
            km = re.match(r"\*\*(Tip|Note|Warning):?\*\*:?", text)
            if km:
                kind = km.group(1).lower()
            out.append(f'<div class="callout {kind}"><p>{inline(text)}</p></div>')
            section["text"].append(plain(text))
            i = j
            continue
        # tables
        if line.lstrip().startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-{2,}", lines[i + 1]):
            def cells(row):
                row = row.strip().strip("|")
                return [c.strip() for c in row.split("|")]
            head = cells(line)
            j = i + 2
            rows = []
            while j < len(lines) and lines[j].lstrip().startswith("|"):
                rows.append(cells(lines[j]))
                j += 1
            t = ["<table><thead><tr>" + "".join(f"<th>{inline(c)}</th>" for c in head) + "</tr></thead><tbody>"]
            for r in rows:
                t.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>")
                section["text"].append(" ".join(plain(c) for c in r))
            t.append("</tbody></table>")
            out.append('<div class="table">' + "".join(t) + "</div>")
            i = j
            continue
        # lists (nested by indent)
        if re.match(r"^\s*([-*+]|\d+[.)])\s+", line):
            j = i
            items = []
            while j < len(lines):
                l = lines[j]
                lm = re.match(r"^(\s*)([-*+]|\d+[.)])\s+(.*)$", l)
                if lm:
                    items.append([len(lm.group(1).expandtabs(4)), not lm.group(2)[0].isdigit(), lm.group(3)])
                elif l.strip() and items and (l.startswith("  ") or l.startswith("\t")):
                    items[-1][2] += " " + l.strip()
                elif not l.strip() and j + 1 < len(lines) and re.match(r"^\s*([-*+]|\d+[.)])\s+", lines[j + 1]):
                    pass
                else:
                    break
                j += 1
            out.append(render_list(items))
            for it in items:
                section["text"].append(plain(it[2]))
            i = j
            continue
        # paragraph
        j = i
        para = []
        while j < len(lines) and lines[j].strip() and not re.match(r"^(#{1,4}\s|>|```|\s*([-*+]|\d+[.)])\s+|\|)", lines[j]):
            para.append(lines[j].strip())
            j += 1
        if not para:  # a line that matched nothing else
            para = [line.strip()]
            j = i + 1
        text = " ".join(para)
        out.append(f"<p>{inline(text)}</p>")
        section["text"].append(plain(text))
        i = j
    flush_section()
    return title, "\n".join(out), toc, search


def render_list(items) -> str:
    """Items [indent, unordered, text] → nested <ul> / <ol>."""
    html_out: list[str] = []
    stack: list[tuple[int, str]] = []
    for indent, unordered, text in items:
        tag = "ul" if unordered else "ol"
        while stack and indent < stack[-1][0]:
            html_out.append(f"</li></{stack.pop()[1]}>")
        if not stack or indent > stack[-1][0]:
            html_out.append(f"<{tag}>")
            stack.append((indent, tag))
        else:
            html_out.append("</li>")
        html_out.append(f"<li>{inline(text)}")
    while stack:
        html_out.append(f"</li></{stack.pop()[1]}>")
    return "".join(html_out)


STYLE = """
  :root {
    --bg: hsl(212 28% 97%); --panel: #fff; --ink: hsl(212 30% 16%); --weak: hsl(212 14% 40%);
    --line: hsl(212 22% 86%); --accent: hsl(208 68% 42%); --accent-ink: #fff; --soft: hsl(208 60% 94%);
    --tip: hsl(145 45% 93%); --tip-line: hsl(145 45% 40%); --warn: hsl(30 90% 93%); --warn-line: hsl(25 80% 45%);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: hsl(212 24% 11%); --panel: hsl(212 22% 15%); --ink: hsl(212 20% 92%); --weak: hsl(212 12% 70%);
      --line: hsl(212 18% 26%); --accent: hsl(208 72% 66%); --accent-ink: hsl(212 40% 10%); --soft: hsl(208 30% 20%);
      --tip: hsl(145 25% 17%); --tip-line: hsl(145 40% 55%); --warn: hsl(28 35% 18%); --warn-line: hsl(28 80% 60%);
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 17px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Ubuntu, sans-serif;
    background: var(--bg); color: var(--ink); }
  a { color: var(--accent); }
  .top { background: linear-gradient(#0a1a36, #1c4a92); color: #fff; }
  .top .in { max-width: 1200px; margin: 0 auto; padding: 12px 24px; display: flex; align-items: center; gap: 16px; }
  .top a.home { color: #fff; text-decoration: none; font-weight: 700; font-size: 20px; display: flex; gap: 10px;
    align-items: center; }
  .top a.home img { width: 32px; height: 32px; }
  .top a.home span { font-weight: 400; opacity: 0.8; }
  .top input { margin-left: auto; width: min(320px, 45vw); padding: 8px 12px; border-radius: 8px; border: 0;
    font: inherit; font-size: 15px; }
  .layout { max-width: 1200px; margin: 0 auto; padding: 24px; display: grid; grid-template-columns: 250px 1fr;
    gap: 40px; align-items: start; }
  nav.pages { position: sticky; top: 16px; font-size: 15px; }
  nav.pages ol { list-style: none; margin: 0; padding: 0; }
  nav.pages li a { display: block; padding: 6px 10px; border-radius: 8px; color: var(--ink); text-decoration: none; }
  nav.pages li a:hover { background: var(--soft); }
  nav.pages li a.on { background: var(--soft); color: var(--accent); font-weight: 600; }
  nav.pages .toc { margin: 4px 0 8px 10px; padding-left: 10px; border-left: 2px solid var(--line); }
  nav.pages .toc a { padding: 3px 8px; color: var(--weak); font-size: 14px; }
  main { min-width: 0; max-width: 760px; }
  main h1 { font-size: 34px; margin: 4px 0 20px; line-height: 1.2; }
  main h2 { font-size: 25px; margin: 40px 0 12px; padding-top: 12px; border-top: 1px solid var(--line); }
  main h3 { font-size: 19px; margin: 28px 0 8px; }
  main h4 { font-size: 17px; margin: 20px 0 6px; }
  h2 .anchor, h3 .anchor, h4 .anchor { margin-left: 8px; color: var(--line); text-decoration: none; opacity: 0; }
  h2:hover .anchor, h3:hover .anchor, h4:hover .anchor { opacity: 1; }
  .anchor::after { content: "#"; }
  main li { margin: 4px 0; }
  code { font: 0.9em ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--soft);
    padding: 1px 5px; border-radius: 4px; }
  pre { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px;
    overflow-x: auto; }
  pre code { background: none; padding: 0; }
  .callout { border-left: 4px solid var(--accent); background: var(--soft); border-radius: 8px; padding: 2px 16px;
    margin: 16px 0; }
  .callout.tip { border-color: var(--tip-line); background: var(--tip); }
  .callout.warning { border-color: var(--warn-line); background: var(--warn); }
  .table { overflow-x: auto; margin: 16px 0; }
  table { border-collapse: collapse; width: 100%; font-size: 15.5px; background: var(--panel); }
  th, td { text-align: left; padding: 8px 12px; border: 1px solid var(--line); vertical-align: top; }
  th { background: var(--soft); }
  img { max-width: 100%; }
  /* one of the app's buttons, small enough to sit in a line of text */
  .ic { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; margin: 1px 0;
    vertical-align: middle; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; }
  .ic-keep { white-space: nowrap; }
  .ic svg { width: 18px; height: 18px; }
  .pager { display: flex; justify-content: space-between; gap: 16px; margin: 48px 0 24px; padding-top: 20px;
    border-top: 1px solid var(--line); }
  .pager a { text-decoration: none; }
  .crumbs { margin: 0 0 6px; font-size: 14px; color: var(--weak); }
  .crumbs a { text-decoration: none; color: var(--weak); }
  .crumbs a:hover { color: var(--accent); }
  /* a list of headings and paragraphs, so the cards still read as separate entries without the styles (Safari Reader) */
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr)); gap: 14px;
    list-style: none; margin: 0; padding: 0; }
  .cards li { margin: 0; }
  .cards a { display: block; height: 100%; box-sizing: border-box; background: var(--panel); border: 1px solid var(--line); border-radius: 12px;
    padding: 16px 18px; text-decoration: none; color: var(--ink); }
  .cards a:hover { border-color: var(--accent); }
  main .cards h2 { font-size: 17px; margin: 0 0 4px; padding: 0; border: 0; color: var(--accent); }
  .cards p { margin: 0; color: var(--weak); font-size: 15px; }
  #results { display: none; }
  #results.on { display: block; }
  #results a { display: block; padding: 10px 0; border-bottom: 1px solid var(--line); text-decoration: none; }
  #results small { display: block; color: var(--weak); }
  footer { max-width: 1200px; margin: 0 auto; padding: 24px; color: var(--weak); font-size: 14px; }
  @media (max-width: 820px) {
    .layout { grid-template-columns: 1fr; }
    nav.pages { position: static; }
    nav.pages .toc { display: none; }
  }
"""

SCRIPT = """
// search across every page of the guide (help-index.json, made with the pages)
(() => {
  const box = document.getElementById("q"), results = document.getElementById("results"), body = document.getElementById("body");
  let index = null;
  const show = async () => {
    const q = box.value.trim().toLowerCase();
    if (!q) { results.classList.remove("on"); body.style.display = ""; return; }
    if (!index) index = await fetch("help-index.json").then((r) => r.json()).catch(() => []);
    const words = q.split(/\\s+/);
    const hits = [];
    for (const p of index) for (const s of p.sections) {
      const hay = (p.title + " " + s.heading + " " + s.text).toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      const score = words.reduce((n, w) => n + (s.heading.toLowerCase().includes(w) ? 3 : 0) + (p.title.toLowerCase().includes(w) ? 2 : 0), 0);
      const at = s.text.toLowerCase().indexOf(words[0]);
      const snip = at < 0 ? s.text.slice(0, 140) : (at > 60 ? "…" : "") + s.text.slice(Math.max(0, at - 60), at + 100) + "…";
      hits.push({ score, href: p.file + (s.anchor ? "#" + s.anchor : ""), title: s.heading ? p.title + " ▸ " + s.heading : p.title, snip });
    }
    hits.sort((a, b) => b.score - a.score);
    results.innerHTML = "<h1>Search</h1>" + (hits.length ? "" : "<p>Nothing found. Try fewer or other words.</p>");
    for (const h of hits.slice(0, 40)) {
      const a = document.createElement("a");
      a.href = h.href;
      a.textContent = h.title;
      const s = document.createElement("small");
      s.textContent = h.snip;
      a.appendChild(s);
      results.appendChild(a);
    }
    results.classList.add("on");
    body.style.display = "none";
  };
  box.addEventListener("input", show);
  const q = new URLSearchParams(location.search).get("q");
  if (q) { box.value = q; show(); }
})();
"""


def page(title: str, file: str, body: str, pages, toc, current: str, prev=None, nxt=None) -> str:
    items = []
    for p in pages:
        on = ' class="on"' if p["file"] == current else ""
        items.append(f'<li><a href="{p["file"]}"{on}>{html.escape(p["title"])}</a>')
        if p["file"] == current and toc:
            items.append('<ol class="toc">' + "".join(f'<li><a href="#{a}">{html.escape(t)}</a></li>' for a, t in toc) + "</ol>")
        items.append("</li>")
    pager = ""
    if prev or nxt:
        left = f'<a href="{prev["file"]}">‹ {html.escape(prev["title"])}</a>' if prev else "<span></span>"
        right = f'<a href="{nxt["file"]}">{html.escape(nxt["title"])} ›</a>' if nxt else "<span></span>"
        mid = '<a href="index.html">All help pages</a>' if current != "index.html" else ""
        pager = f'<div class="pager">{left}{mid}{right}</div>'
    # the way home and back to the contents, inside the page so Safari Reader keeps it
    crumbs = ('<p class="crumbs"><a href="../index.html">PiLight</a> › <a href="index.html">Help</a></p>\n'
              if current != "index.html" else '<p class="crumbs"><a href="../index.html">‹ PiLight home</a></p>\n')
    head_title = f"{html.escape(title)} · PiLight Help" if current != "index.html" else "PiLight Help"
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{head_title}</title>
<link rel="canonical" href="{SITE_URL}/help/{'' if file == 'index.html' else file}">
<link rel="icon" href="../img/favicon.png">
<!-- made by scripts/make-help.py from docs/help/: edit the Markdown there, not this file -->
<style>{STYLE}</style>
</head>
<body>
<div class="top"><div class="in">
  <a class="home" href="index.html"><img src="../img/favicon.png" alt="">PiLight <span>Help</span></a>
  <input id="q" type="search" placeholder="Search the help" aria-label="Search the help">
</div></div>
<div class="layout">
  <nav class="pages" aria-label="Guide"><ol>{"".join(items)}</ol><p><a href="../index.html">‹ PiLight home</a></p></nav>
  <main><div id="results"></div><div id="body">
{crumbs}{body}
{pager}
  </div></main>
</div>
<footer>PiLight is free, now and forever. Something missing or wrong here? Use <b>Help ▸ Report a Problem…</b> in PiLight.</footer>
<script>{SCRIPT}</script>
</body>
</html>
"""


GUIDE = "driver-guide.html"
# files the guide links to aren't on the site: those links go to PiLight's repo
REPO = "https://github.com/stevemakeseverything/PiLight"
GUIDE_NOTE = (f"> **PiLight's code and the finished example are on [GitHub]({REPO}).** Questions? Use **Help ▸ Send "
              "Feedback…** in PiLight.")


def repo_link(m):
    path, _, anchor = m[2].partition("#")
    full = posixpath.normpath(posixpath.join("docs", path))
    kind = "tree" if (ROOT / full).is_dir() else "blob"
    if not (ROOT / full).exists():
        raise SystemExit(f"The driver guide links to {full}, which doesn't exist")
    return f"[{m[1]}]({REPO}/{kind}/main/{full}{'#' + anchor if anchor else ''})"


def make_driver_guide(pages):
    md = (ROOT / "docs" / "DRIVER-TUTORIAL.md").read_text()
    md = re.sub(r"\[([^\]]+)\]\((?!https?:|#)([^)\s]+)\)", repo_link, md)
    head, _, rest = md.partition("\n\n")
    first, _, rest = rest.partition("\n\n")
    md = f"{head}\n\n{first}\n\n{GUIDE_NOTE}\n\n{rest}"
    title, body, toc, _ = convert(md)
    body = f"<h1>{html.escape(title)}</h1>\n" + body
    (OUT / GUIDE).write_text(page(title, GUIDE, body, pages, toc, GUIDE))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    srcs = sorted(p for p in SRC.glob("[0-9][0-9]-*.md"))
    pages = []
    for p in srcs:
        title, body, toc, search = convert(p.read_text())
        pages.append({"file": p.stem + ".html", "title": title or p.stem, "body": body, "toc": toc, "search": search,
                      "intro": next((s["text"] for s in search if not s["anchor"]), "")})
    for old in OUT.glob("*.html"):
        old.unlink()
    for n, p in enumerate(pages):
        prev = pages[n - 1] if n > 0 else None
        nxt = pages[n + 1] if n + 1 < len(pages) else None
        body = f"<h1>{html.escape(p['title'])}</h1>\n" + p["body"]
        (OUT / p["file"]).write_text(page(p["title"], p["file"], body, pages, p["toc"], p["file"], prev, nxt))
    # the front page: a card per page with its first sentence
    cards = []
    for p in pages:
        first = re.split(r"(?<=[.!?])\s", p["intro"], maxsplit=1)[0] if p["intro"] else ""
        cards.append(f'<li><a href="{p["file"]}"><h2>{html.escape(p["title"])}</h2><p>{html.escape(first)}</p></a></li>')
    front = ("<h1>PiLight Help</h1>\n<p>Everything about setting up your laser, designing, layers and running jobs. "
             "Pick a page, or search above.</p>\n" f'<ul class="cards">{"".join(cards)}</ul>')
    (OUT / "index.html").write_text(page("PiLight Help", "index.html", front, pages, [], "index.html", None, pages[0] if pages else None))
    make_driver_guide(pages)
    index = [{"file": p["file"], "title": p["title"], "sections": p["search"]} for p in pages]
    (OUT / "help-index.json").write_text(json.dumps(index, ensure_ascii=False))
    # the site's sitemap (its own pages and every help page) and the device-file schema at the address its $id
    # gives, kept in step with the app's copy
    urls = [f"{SITE_URL}/", f"{SITE_URL}/mission.html", f"{SITE_URL}/privacy.html", f"{SITE_URL}/help/"] + [f"{SITE_URL}/help/{p['file']}" for p in pages] + [f"{SITE_URL}/help/{GUIDE}"]
    (ROOT / "site" / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                               + "".join(f"  <url><loc>{u}</loc></url>\n" for u in urls) + "</urlset>\n")
    schema = ROOT / "site" / "schema" / "pidev-1.json"
    schema.parent.mkdir(exist_ok=True)
    schema.write_text((ROOT / "src" / "lib" / "pidev" / "pidev.schema.json").read_text())
    print(f"{len(pages)} pages → {OUT.relative_to(ROOT)}/, sitemap.xml, schema/pidev-1.json")


if __name__ == "__main__":
    main()
