// The board's PR watcher. It runs in an invisible board instance that the layout keeps alive
// (layouts/canopy.json: floating { mod: "board", props: { watch: true } }), so it keeps
// listening while the board itself is closed. Every WATCH_MS it:
//   1. finds each folder's GitHub repo (one local `git config` read, cached),
//   2. reads the screen of every agent that is working or changed since its last read
//      (`hc read`), plus its title and pane name, and remembers the PRs it mentions,
//   3. asks GitHub (`gh`) about the PRs some card shows: each repo's recent PRs for branch
//      PRs, `gh pr view` for an older or other-repo PR someone mentioned,
// and writes the result to shared "board.prs" (see prs.js) only when something changed.

import { agents, panes, spaces, hc, exec, home, shared, setShared } from "herdr";
import { findPrRefs, rememberRefs, compactPr, branchPrs, repoFromGitConfig, folderKey, prKey } from "./prs.js";

export const PRS_KEY = "board.prs";
export const WATCH_MS = 20000;
const LIST_MS = 90000;          // a repo's recent PRs
const VIEW_MS = 10 * 60000;     // one PR outside them
const FOLDER_MS = 10 * 60000;   // a folder's repo (it rarely changes)
const KEEP_MS = 24 * 3600000;   // what a finished agent talked about
const VIEWS_PER_TICK = 5;
const SCREEN_LINES = "300";     // scrollback above the screen, for agents that keep one
const FIELDS = "number,title,state,isDraft,headRefName,url,statusCheckRollup,reviewDecision";

const firstLine = (s) => String(s ?? "").trim().split("\n")[0] || "unknown error";

export class PrWatch {
  constructor() {
    this.seq = new Map();     // agent address -> seq when its screen was last read
    this.folders = new Map(); // folderKey -> { repo, at }
    this.lists = new Map();   // repo -> { at, list, error }
    this.views = new Map();   // pr key -> { at, pr, error }
    this.busy = false;
  }

  async tick() {
    if (this.busy) return; // a slow gh call outlasted the interval
    this.busy = true;
    try { await this.run(Date.now()); } catch { /* next tick tries again */ } finally { this.busy = false; }
  }

  // Where gh is: on PATH, else where Homebrew and installers put it. The app's PATH often lacks
  // Homebrew, which is usually only set up in an interactive shell's rc file.
  async ghBin(now) {
    if (this.bin && (this.bin.path || now - this.bin.at < FOLDER_MS)) return this.bin.path;
    const spots = ["gh", "/home/linuxbrew/.linuxbrew/bin/gh", "/opt/homebrew/bin/gh", "/usr/local/bin/gh", `${home()}/.local/bin/gh`, `${home()}/bin/gh`];
    let path = null;
    for (const spot of spots) {
      try { if ((await exec(spot, ["--version"], { timeout: 10000 })).code === 0) { path = spot; break; } } catch { /* not there */ }
    }
    this.bin = { path, at: now };
    return path;
  }

  async gh(args) {
    const bin = await this.ghBin(Date.now());
    if (!bin) return { error: "Install the GitHub CLI (gh) to see pull request details" };
    try {
      const r = await exec(bin, args, { timeout: 30000 });
      return r.code === 0 ? { out: r.stdout } : { error: firstLine(r.stderr || r.stdout) };
    } catch (e) {
      return { error: firstLine(e?.message ?? e) };
    }
  }

  async repoOf(machine, cwd, now) {
    const key = folderKey(machine, cwd);
    const had = this.folders.get(key);
    if (had && now - had.at < FOLDER_MS) return had.repo;
    let repo = null;
    try {
      const r = await exec("git", ["config", "--get-regexp", "^remote\\."], { cwd, on: machine, timeout: 10000 });
      repo = r.code === 0 ? repoFromGitConfig(r.stdout) : null;
    } catch { /* not reachable now: keep what we had */ repo = had?.repo ?? null; }
    this.folders.set(key, { repo, at: now });
    return repo;
  }

  async run(now) {
    const old = shared(PRS_KEY) ?? {};
    const ps = panes().filter((p) => p.terminal && p.cwd);
    const machineOf = new Map(spaces().flatMap((s) => s.tabs.map((t) => [t.id, s.machine ?? null])));
    const paneOf = new Map(ps.map((p) => [p.pane, p]));

    // 1. Every folder a terminal is in, and its repo.
    const folders = {};
    await Promise.all([...new Map(ps.map((p) => [folderKey(machineOf.get(p.tab), p.cwd), p])).entries()].map(async ([key, p]) => {
      folders[key] = await this.repoOf(machineOf.get(p.tab) ?? null, p.cwd, now);
    }));

    // 2. What each agent is talking about.
    const live = agents();
    const mentions = {};
    await Promise.all(live.map(async (a) => {
      const pane = paneOf.get(a.pane);
      const own = pane ? folders[folderKey(machineOf.get(pane.tab), pane.cwd)] : null;
      let text = `${a.title ?? ""}\n${a.pane_name ?? ""}`;
      if (a.status === "working" || this.seq.get(a.address) !== a.seq) {
        try {
          const r = await hc(["read", a.address, "--lines", SCREEN_LINES]);
          if (r.code === 0) text += `\n${r.stdout}`;
          this.seq.set(a.address, a.seq);
        } catch { /* read it next time */ }
      }
      const found = findPrRefs(text).map((r) => ({ repo: r.repo ?? own, n: r.n })).filter((r) => r.repo);
      mentions[a.address] = rememberRefs(old.mentions?.[a.address], found, now);
    }));
    for (const [address, list] of Object.entries(old.mentions ?? {})) {
      if (!(address in mentions) && list?.[0]?.at > now - KEEP_MS) mentions[address] = list;
    }
    const liveSet = new Set(live.map((a) => a.address));
    for (const address of this.seq.keys()) if (!liveSet.has(address)) this.seq.delete(address);

    // 3. GitHub: branch PRs for branches in use, details for every PR a card shows.
    const wanted = new Map(); // repo -> Set(branch)
    for (const p of ps) {
      const repo = folders[folderKey(machineOf.get(p.tab), p.cwd)];
      if (repo && p.branch) (wanted.get(repo) ?? wanted.set(repo, new Set()).get(repo)).add(p.branch);
    }
    const errors = {}, missing = [];
    await Promise.all([...wanted.keys()].map(async (repo) => {
      const had = this.lists.get(repo);
      if (had && now - had.at < LIST_MS) return;
      const r = await this.gh(["pr", "list", "-R", repo, "--state", "all", "--limit", "100", "--json", FIELDS]);
      let list = had?.list ?? [];
      if (!r.error) { try { list = JSON.parse(r.out); } catch { /* keep the last good list */ } }
      this.lists.set(repo, { at: now, list, error: r.error ?? null });
    }));
    const branches = {}, prs = {};
    const show = (repo, n) => { prs[prKey(repo, n)] ??= null; };
    for (const [repo, names] of wanted) {
      branches[repo] = branchPrs(this.lists.get(repo)?.list, names);
      for (const n of Object.values(branches[repo])) show(repo, n);
      const e = this.lists.get(repo)?.error;
      if (e) errors[repo] = e;
    }
    for (const [address, list] of Object.entries(mentions)) if (liveSet.has(address)) for (const r of list) show(r.repo, r.n);

    let fetches = 0;
    for (const key of Object.keys(prs)) {
      const [repo, num] = [key.slice(0, key.lastIndexOf("#")), Number(key.slice(key.lastIndexOf("#") + 1))];
      const listed = this.lists.get(repo)?.list?.find((p) => p.number === num);
      if (listed) { prs[key] = compactPr(listed); continue; }
      let v = this.views.get(key);
      if ((!v || now - v.at >= VIEW_MS) && fetches < VIEWS_PER_TICK) {
        fetches++;
        const r = await this.gh(["pr", "view", String(num), "-R", repo, "--json", FIELDS]);
        let pr = v?.pr ?? null;
        if (!r.error) { try { pr = compactPr(JSON.parse(r.out)); } catch { /* keep the last */ } }
        v = { at: now, pr, error: r.error ?? null };
        this.views.set(key, v);
      }
      // A bare "PR 12" counts as the agent's own repo; when GitHub has no such PR there, it was
      // about another repo, so the pill goes rather than showing a PR that isn't one.
      if (v?.error && /could not resolve to a pullrequest/i.test(v.error)) missing.push(key);
      else if (v?.error) errors[key] = v.error;
      if (v?.pr) prs[key] = v.pr; else delete prs[key];
    }

    const next = { mentions, folders, branches, prs, errors, missing };
    const { at: _at, ...was } = old;
    if (JSON.stringify(was) !== JSON.stringify(next)) setShared(PRS_KEY, { ...next, at: now });
  }
}
