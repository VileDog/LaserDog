#!/usr/bin/env node
// Removes scams from PiLight's issues and comments as soon as they're posted (.github/workflows/scam-comments.yml).
// In December 2026 new accounts answered genuine issues with a made-up explanation and a command to paste into
// PowerShell that downloads and runs a hidden script.
//
//   node scripts/scam-comments.mjs --try posts.json   say which comments and issues it would remove, remove nothing
//   npm run test-scam                                 its tests
//
// What it removes:
//   - a comment or a new issue with a command that downloads and runs code
//   - a comment by a new account, on someone else's issue, offering a "fix" to download from another site
//   - anything more from a new account it caught before, unless that account has opened an issue here
// It only looks at what the author wrote: quoted replies and warnings about a scam stay. It never runs or opens anything.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Commands that fetch code from the internet and run it. */
const RUNS_A_DOWNLOAD = [
  /\b(iex|invoke-expression)\b[\s\S]{0,80}\b(irm|iwr|curl|wget|invoke-restmethod|invoke-webrequest|downloadstring)\b/i,
  /\b(irm|iwr|curl|wget|invoke-restmethod|invoke-webrequest|downloadstring)\b[^\n]{0,200}\|\s*(iex|invoke-expression|(sudo\s+)?(ba|z)?sh|python3?)\b/i,
  /\b(ba|z)?sh\s+(-c\s+)?["']?(\$\(|<\()\s*(curl|wget)\b/i,
  /\bmshta(\.exe)?\s+["']?https?:/i,
  /\bmsiexec(\.exe)?\s[^\n]{0,40}https?:/i,
  /\bpowershell(\.exe)?\b[^\n]{0,80}\s-e(nc|ncodedcommand)?\s+[a-z0-9+/=]{20,}/i,
];

/** Words that only look like a warning: "this is not malware", "a false positive". */
const REASSURANCE = /\b(not|isn['’]?t|no|never|without)\s+(an?\s+|any\s+)?(scam|malware|malicious|virus|phishing)\b/gi;
/** Someone warning others about a scam. */
const WARNING = [
  /\b(scam|scammers?|phishing|(password|info|session)[ -]?stealers?)\b/i,
  /\b(do(n['’]?t| not)|never) (run|paste|use|execute) (it|this|that|these|those|them|any|commands?|(the|this|that) (command|script|code))\b(?! (as|in|with|until|before|unless|without|while|if|from)\b)/i,
  /\b(is|was|looks like|contains|installs|downloads) (a )?(malware|malicious|virus)\b/i,
  /\btreat\b[^.\n]{0,40}\bcompromised\b/i,
];
const warns = (text) => {
  const t = text.replace(REASSURANCE, "");
  return WARNING.some((r) => r.test(t));
};

/** Links to a program, script or archive, and to places that hide what is behind them. */
const PROGRAM = /\.(exe|msi|msix|scr|bat|cmd|ps1|vbs|js|jar|iso|img|dmg|pkg|zip|rar|7z|tar|gz|deb|rpm|appimage|apk)$/i;
const HIDDEN = /(^|\.)(mediafire\.com|mega\.nz|gofile\.io|anonfiles\.com|pixeldrain\.com|transfer\.sh|bit\.ly|tinyurl\.com|cutt\.ly|is\.gd|t\.ly|rb\.gy)$/i;
/** Offering it as the cure. */
const OFFER = /\b(download|install|run|try|use|grab|get)\b[^\n]{0,80}\b(fix|patch|hotfix|update|tool|driver|version|build|installer|solution|archive)\b|\b(fix|patch|hotfix|solution|password)\s*(:|here|is|can be)/i;

const ours = (u) => {
  const host = u.hostname.toLowerCase(), path = u.pathname.toLowerCase();
  return host === "pilight.app" || host.endsWith(".pilight.app")
    || (host === "github.com" && (path.startsWith("/stevemakeseverything/") || path.startsWith("/user-attachments/")));
};

/** Whether the text offers a "fix" to download from somewhere that isn't PiLight's. */
export function offersDownload(text) {
  const links = (text.match(/https?:\/\/[^\s<>"'`)\]]+/gi) ?? []).flatMap((l) => {
    try { return [new URL(l.replace(/[.,;:!?*_]+$/, ""))]; } catch { return []; }
  });
  return links.some((u) => !ours(u) && (PROGRAM.test(u.pathname) || HIDDEN.test(u.hostname)))
    && OFFER.test(text.replace(/https?:\/\/\S+/gi, " "));
}

/** What the author wrote: without quoted lines, or the message an email reply carries below the new text. */
export const written = (body) =>
  (body ?? "").split(/^\s*(?:-{3,}\s*Original Message|On .{5,200}wrote:)/im)[0].split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");

const trusted = (post) =>
  post.user?.type === "Bot" || ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"].includes(post.author_association);

/** Whether a comment or issue tells people to run a downloaded script. */
export function hasCommand(post) {
  if (trusted(post)) return false;
  const text = written([post.title, post.body].filter(Boolean).join("\n"));
  return RUNS_A_DOWNLOAD.some((r) => r.test(text)) && !warns(text);
}

/** Whether a comment offers a download. Only for new accounts on someone else's issue: others link drivers and their own files. */
export const hasDownload = (post) => !trusted(post) && offersDownload(written(post.body)) && !warns(written(post.body));

const NEW_ACCOUNT_DAYS = 30;
const DAY = 86_400_000;
const NOTICE = /^⚠️ (?:A comment|An issue) by `([^`]+)` was (?:deleted|removed) here/;

function github(token, api) {
  return async (method, url, body) => {
    const r = await fetch(url.startsWith("http") ? url : `${api}${url}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
      body: body && JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`GitHub answered ${r.status} to ${method} ${new URL(r.url).pathname}`);
    return r.status === 204 ? null : r.json();
  };
}

/** Whether this check removed something by the account before. Only its own notices count. */
async function caughtBefore(call, repo, login) {
  const since = new Date(Date.now() - NEW_ACCOUNT_DAYS * DAY).toISOString();
  for (let page = 1; page <= 20; page++) {
    const list = await call("GET", `/repos/${repo}/issues/comments?since=${since}&per_page=100&page=${page}`);
    if (list.some((c) => c.user?.login === "github-actions[bot]" && NOTICE.exec(c.body ?? "")?.[1].toLowerCase() === login.toLowerCase())) return true;
    if (list.length < 100) return false;
  }
  return false;
}

/** Why a post is to be removed: "command", "download", "repeat", or null. */
async function reason(call, repo, post, isComment, issueAuthor) {
  if (trusted(post) || !post.user) return null;
  if (hasCommand(post)) return "command";
  if (!isComment) return null;
  const login = post.user.login;
  const account = await call("GET", `/users/${encodeURIComponent(login)}`);
  if (Date.now() - Date.parse(account.created_at) > NEW_ACCOUNT_DAYS * DAY) return null;
  if (login !== issueAuthor && hasDownload(post)) return "download";
  // someone with an issue of their own here is a user who was caught by mistake, or a victim
  const own = await call("GET", `/repos/${repo}/issues?creator=${encodeURIComponent(login)}&state=all&per_page=1`);
  return own.length === 0 && (await caughtBefore(call, repo, login)) ? "repeat" : null;
}

const WHY = {
  command: "it told people to run a command that downloads and runs a script. **If you got it by email, please don't run it.**",
  download: "it offered a download from another website. **If you got it by email, please don't open it.** PiLight only comes from https://pilight.app and this repository.",
};

async function handle(event, env) {
  const call = github(env.GITHUB_TOKEN, env.GITHUB_API_URL ?? "https://api.github.com");
  const repo = event.repository.full_name;
  const { comment, issue, pull_request } = event;
  const post = comment ?? issue;
  if (!post) return "Nothing to check.";
  const why = await reason(call, repo, post, !!comment, (issue ?? pull_request)?.user?.login);
  if (!why) return "Not a scam.";
  const login = post.user.login;
  if (comment) await call("DELETE", comment.url);
  else await call("PATCH", issue.url, {
    title: "[Removed: scam]", body: "_This issue was removed because it told people to run a command that downloads and runs a script._",
    state: "closed", state_reason: "not_planned",
  });
  // nothing dangerous in it, so no need to write to everyone again
  if (why === "repeat") return `Deleted another comment by ${login}.`;
  // everyone following the issue got the scam by email: warn them the same way (the owner hears of it too)
  const body = `⚠️ ${comment ? "A comment" : "An issue"} by \`${login}\` was ${comment ? "deleted" : "removed"} here because ${WHY[why]} `
    + "If you already did, see the pinned scam warning in this repository's issues.\n\n"
    + "_This is an automatic check. If it got this wrong, sorry: please open a new issue and leave out the command or link._";
  await call("POST", `/repos/${repo}/issues/${(issue ?? pull_request).number}/comments`, { body });
  return `Removed ${comment ? "a comment" : "an issue"} by ${login} (${why}).`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--try") {
    const all = JSON.parse(readFileSync(process.argv[3], "utf8"));
    let hits = 0;
    for (const p of all) {
      // as if every account were new and on someone else's issue, the strictest case
      const why = hasCommand(p) ? "command" : p.issue_url && hasDownload(p) ? "download" : null;
      if (why) { hits++; console.log(`would remove (${why}): ${p.html_url} by ${p.user?.login}`); }
    }
    console.log(`${hits} of ${all.length} posts`);
  } else if (process.env.GITHUB_EVENT_PATH) {
    console.log(await handle(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")), process.env));
  }
}
