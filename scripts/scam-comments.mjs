#!/usr/bin/env node
// Deletes scam comments from PiLight's issues and pull requests as soon as they're posted (.github/workflows/scam-comments.yml).
// In December 2026 new accounts answered genuine issues with a made-up explanation and a command to paste into
// PowerShell that downloads and runs a hidden script.
//
//   node scripts/scam-comments.mjs --try comments.json   say which comments it would delete, delete nothing
//
// It only looks at what the author wrote: quoted replies and warnings about a scam stay. It never runs or opens anything.
import { readFileSync } from "node:fs";

/** Commands that fetch code from the internet and run it. */
const RUNS_A_DOWNLOAD = [
  /\b(iex|invoke-expression)\b[\s\S]{0,80}\b(irm|iwr|curl|wget|invoke-restmethod|invoke-webrequest|downloadstring)\b/i,
  /\b(irm|iwr|curl|wget|invoke-restmethod|invoke-webrequest|downloadstring)\b[^\n]{0,200}\|\s*(iex|invoke-expression|(sudo\s+)?(ba|z)?sh|python3?)\b/i,
  /\b(ba|z)?sh\s+(-c\s+)?["']?(\$\(|<\()\s*(curl|wget)\b/i,
  /\bmshta(\.exe)?\s+["']?https?:/i,
  /\bpowershell(\.exe)?\b[^\n]{0,80}\s-e(nc|ncodedcommand)?\s+[a-z0-9+/=]{20,}/i,
];
const WARNING = /\b(scam|malware|malicious|phishing|do(n't| not) (run|paste)|never (run|paste)|compromised)\b/i;

/** What the author wrote: without quoted lines, or the message an email reply carries below the new text. */
export const written = (body) =>
  (body ?? "").split(/^\s*(?:-{3,}\s*Original Message|On .{5,200}wrote:)/im)[0].split("\n").filter((l) => !/^\s*>/.test(l)).join("\n");

/** Whether a comment is to be deleted. `association`: how GitHub says the author relates to the repository. */
export function isScam({ body, association, bot }) {
  if (bot || ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR"].includes(association)) return false;
  const text = written(body);
  return RUNS_A_DOWNLOAD.some((r) => r.test(text)) && !WARNING.test(text);
}

const of = (c) => ({ body: c.body, association: c.author_association, bot: c.user?.type === "Bot" });

if (process.argv[2] === "--try") {
  const all = JSON.parse(readFileSync(process.argv[3], "utf8"));
  const hits = all.filter((c) => isScam(of(c)));
  for (const c of hits) console.log(`would delete: ${c.html_url} by ${c.user.login}`);
  console.log(`${hits.length} of ${all.length} comments`);
} else if (process.env.GITHUB_EVENT_PATH) {
  const { comment, issue, pull_request } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  if (comment && isScam(of(comment))) {
    const headers = { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" };
    const gone = await fetch(comment.url, { method: "DELETE", headers });
    if (!gone.ok) throw new Error(`GitHub didn't delete the comment: ${gone.status}`);
    // everyone following the issue got the scam by email: warn them the same way (the owner hears of it too)
    const body = `⚠️ A comment by \`${comment.user.login}\` was deleted here because it told people to run a command that downloads and runs a script. `
      + "**If you got it by email, please don't run it.** If you already did, see the pinned scam warning in this repository's issues.\n\n"
      + "_This is an automatic check. If it got your comment wrong, sorry: please post it again without the command._";
    const said = await fetch(`${(issue ?? pull_request).url.replace("/pulls/", "/issues/")}/comments`, { method: "POST", headers, body: JSON.stringify({ body }) });
    if (!said.ok) throw new Error(`The comment is deleted, but the warning wasn't posted: ${said.status}`);
    console.log(`Deleted a comment by ${comment.user.login}.`);
    process.exit(0);
  }
  console.log("Not a scam comment.");
}
