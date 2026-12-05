// Pure pull request logic for the board: no GPUI, no Herdr, so it runs under plain Node.
//
// Two kinds of PR belong to a card:
//   - its branch's PR (GitHub's PR whose head is the branch the card's terminal is on), and
//   - PRs its agent talked about: references seen in the agent's title, pane name or screen,
//     remembered per agent by the watcher (watch.js) because a screen scrolls on.
//
// The watcher keeps everything in shared "board.prs":
//   { mentions: { [agentAddress]: [{ repo, n, at }] },   newest first
//     folders:  { [folderKey]: "owner/repo" | null },    a folder's GitHub repo (per machine)
//     branches: { [repo]: { [branch]: n } },             branch -> its PR, for branches in use
//     prs:      { ["owner/repo#n"]: Pr },                details of every PR some card shows
//     errors:   { [repo or pr key]: message },           why details are missing
//     missing:  ["owner/repo#n"],                        mentioned numbers GitHub has no PR for
//     at }
// Pr: { n, title, state: "open" | "draft" | "merged" | "closed", url, checks, review, branch }

export const MAX_MENTIONS = 12;

const URL_RE = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,7})/gi;
// "PR #262", "PR 262", "PR#262", "PR-262", "PRs #1", "pull request #12", "pull/12".
const WORD_RE = /(?:\bPRs?|\bpull[ -]requests?)[\s:#-]*#?(\d{1,7})\b|\bpull\/(\d{1,7})\b/gi;

// GitHub names are case-insensitive: keys and stored repos are lowercase.
export const prKey = (repo, n) => `${String(repo).toLowerCase()}#${n}`;

// Every PR reference in `text`, once each, ordered by where it last appears (latest last).
// `repo` is "owner/repo" for full URLs and null for bare numbers (they belong to the agent's repo).
export function findPrRefs(text) {
  const s = String(text ?? "");
  const hits = [];
  for (const m of s.matchAll(URL_RE)) hits.push({ repo: m[1].replace(/\.git$/, "").toLowerCase(), n: Number(m[2]), at: m.index, end: m.index + m[0].length });
  const inUrl = (i) => hits.some((h) => h.repo && i >= h.at && i < h.end);
  for (const m of s.matchAll(WORD_RE)) if (!inUrl(m.index)) hits.push({ repo: null, n: Number(m[1] ?? m[2]), at: m.index });
  hits.sort((a, b) => a.at - b.at);
  const last = new Map();
  for (const h of hits) if (h.n > 0) last.set(`${h.repo ?? ""}#${h.n}`, h);
  return [...last.values()].sort((a, b) => a.at - b.at).map(({ repo, n }) => ({ repo, n }));
}

// Adds `found` ({repo, n}, all with a repo) to an agent's remembered list: seen again moves to
// the front, later in the text counts as newer. Keeps at most `max`, newest first.
// When nothing would change order, the old list comes back as is, so a screen showing the same
// PRs every read doesn't rewrite the shared state.
export function rememberRefs(list, found, now, max = MAX_MENTIONS) {
  const old = (list ?? []).filter((r) => r?.repo && r.n > 0);
  const byKey = new Map(old.map((r) => [prKey(r.repo, r.n), r]));
  found.forEach((r, i) => { if (r.repo && r.n > 0) byKey.set(prKey(r.repo, r.n), { repo: r.repo.toLowerCase(), n: r.n, at: now + i }); });
  const next = [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, max);
  const order = (l) => l.map((r) => prKey(r.repo, r.n)).join(" ");
  return list && order(next) === order(old) ? list : next;
}

// "fail" | "pending" | "pass" | null, from a PR's check rollup (same rule as the Trees panel).
export function checksOf(rollup) {
  let pass = false, pending = false;
  for (const c of rollup ?? []) {
    const v = String(c.conclusion || c.state || c.status || "").toUpperCase();
    if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(v)) return "fail";
    if (v === "SUCCESS") pass = true;
    else if (!["SKIPPED", "NEUTRAL", "STALE"].includes(v)) pending = true;
  }
  return pending ? "pending" : pass ? "pass" : null;
}

// A `gh pr list/view --json` record, cut down to what a pill needs.
export function compactPr(pr) {
  const state = String(pr.state ?? "").toUpperCase();
  return {
    n: pr.number,
    title: pr.title ?? "",
    state: state === "OPEN" ? (pr.isDraft ? "draft" : "open") : state === "MERGED" ? "merged" : "closed",
    url: pr.url ?? null,
    checks: state === "OPEN" ? checksOf(pr.statusCheckRollup) : null,
    review: pr.reviewDecision === "APPROVED" ? "approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "changes requested" : null,
    branch: pr.headRefName ?? null,
  };
}

// Branch -> PR number for `wanted` branches, from `gh pr list` (newest first):
// an open PR wins over older merged or closed ones for the same branch.
export function branchPrs(list, wanted) {
  const map = {}, open = {};
  for (const pr of list ?? []) {
    const b = pr.headRefName;
    if (!wanted.has(b)) continue;
    const isOpen = String(pr.state).toUpperCase() === "OPEN";
    if (!(b in map) || (!open[b] && isOpen)) { map[b] = pr.number; open[b] = isOpen; }
  }
  return map;
}

// The GitHub repo ("owner/repo") a remote URL points at, or null.
export function repoFromRemote(url) {
  const m = /github\.com[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(String(url ?? "").trim());
  return m ? m[1].toLowerCase() : null;
}

// A folder's GitHub repo from `git config --get-regexp ^remote\.`: the remote `gh repo set-default`
// picked (gh-resolved = base, so a fork's PRs come from upstream), else origin, else any GitHub remote.
export function repoFromGitConfig(text) {
  const urls = {}, resolved = [];
  for (const line of String(text ?? "").split("\n")) {
    const m = /^remote\.(.+)\.(url|gh-resolved)\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    if (m[2] === "url") urls[m[1]] = m[3];
    else if (m[3] === "base") resolved.push(m[1]);
  }
  for (const name of [...resolved, "origin", ...Object.keys(urls)]) {
    const repo = repoFromRemote(urls[name]);
    if (repo) return repo;
  }
  return null;
}

// Folders are looked up per machine: the same path on two machines is two folders.
export const folderKey = (machine, cwd) => `${machine ?? ""}|${cwd ?? ""}`;

// The pills a card shows: its branch's PR first, then what its agents talked about, newest
// first. A PR that is both is one pill marked both ways.
// `card`: { folder: folderKey(...), branch, agents: [address] }. Returns [{ key, repo, n, pr, branch, chat }].
export function cardPrs(card, store) {
  const s = store ?? {};
  const repo = s.folders?.[card.folder] ?? null;
  const out = [];
  const n = repo && card.branch ? s.branches?.[repo]?.[card.branch] : null;
  if (n) out.push({ key: prKey(repo, n), repo, n, pr: s.prs?.[prKey(repo, n)] ?? null, branch: true, chat: false });
  const said = (card.agents ?? []).flatMap((a) => s.mentions?.[a] ?? []).sort((a, b) => b.at - a.at);
  const gone = new Set(s.missing ?? []);
  for (const r of said) {
    const key = prKey(r.repo, r.n);
    if (gone.has(key)) continue;
    const had = out.find((x) => x.key === key);
    if (had) had.chat = true;
    else out.push({ key, repo: r.repo, n: r.n, pr: s.prs?.[key] ?? null, branch: false, chat: true });
  }
  return out;
}
