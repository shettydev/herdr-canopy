// Trees: the git worktrees of the repo you're working in, drawn as a branch graph.
// Follows the focused terminal's folder. Each worktree shows its branch, where it
// lives, ahead/behind, uncommitted changes, the agents and terminals working in it,
// and its pull request (GitHub CLI). Remove asks inline and stops only what runs there.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { spaces, panes, terminals, focused, exec, theme, settings, window, layout, run, openOverlay, notify, home, checking } from "herdr";

const ICON = (n) => `mods/trees/${n}.svg`;
// Reads write nothing under .git, so watchers elsewhere don't wake on every poll.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const GIT_POLL = 10000;
const PR_POLL = 60000;
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const PR_FIELDS = "number,title,state,isDraft,headRefName,url,statusCheckRollup,reviewDecision,updatedAt";

const norm = (p) => (p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const inside = (p, dir) => Boolean(p && dir) && (p === dir || p.startsWith(dir + "/"));
const firstLine = (s) => (s ?? "").trim().split("\n")[0] || "Unknown error";
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function ago(sec) {
  if (!sec) return "";
  const m = Math.floor((Date.now() / 1000 - sec) / 60);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 60 ? `${d}d` : `${Math.floor(d / 30)}mo`;
}

// "fail" | "pending" | "pass" | null, from a PR's check rollup.
function ci(rollup) {
  let pass = false, pending = false;
  for (const c of rollup ?? []) {
    const v = String(c.conclusion || c.state || c.status || "").toUpperCase();
    if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(v)) return "fail";
    if (v === "SUCCESS") pass = true;
    else if (!["SKIPPED", "NEUTRAL", "STALE"].includes(v)) pending = true;
  }
  return pending ? "pending" : pass ? "pass" : null;
}

// Where the person is working: the focused terminal's folder, on its machine.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on, space };
}

async function git(cwd, args, on, timeout = 30000) {
  try {
    const r = await exec("git", args, { cwd, on, timeout });
    return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
  } catch (e) {
    return { ok: false, out: "", err: String(e?.message ?? e) };
  }
}

// The repo a folder belongs to: its top, main checkout and name. null outside git.
async function repoOf(folder, on) {
  const [top, common] = await Promise.all([
    git(folder, ["rev-parse", "--show-toplevel"], on, 10000),
    git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on, 10000),
  ]);
  if (!top.ok || !common.ok) return null;
  const main = norm(common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out);
  const parts = main.split("/"), name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
  return { top: norm(top.out), main, name };
}

function parseWorktrees(out) {
  const list = [];
  for (const block of out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.includes("bare")) continue;
    const field = (name) => lines.find((l) => l === name || l.startsWith(name + " "));
    const locked = field("locked"), prunable = field("prunable");
    list.push({
      path: norm(path),
      head: field("HEAD")?.slice(5) ?? "",
      branch: field("branch")?.slice(7).replace(/^refs\/heads\//, "") ?? null,
      locked: locked ? locked.slice(7) || true : false,
      prunable: Boolean(prunable),
    });
  }
  return list;
}

// One `git status` per checkout gives branch, upstream, ahead/behind and changes.
async function details(w, on) {
  if (w.prunable) return w;
  const [status, last, local] = await Promise.all([
    git(w.path, [...READ, "status", "--porcelain=v2", "--branch"], on),
    git(w.path, ["log", "-1", "--format=%ct%x00%s"], on),
    w.branch ? git(w.path, ["rev-list", "--count", "HEAD", "--not", "--remotes"], on) : Promise.resolve({ ok: false }),
  ]);
  if (status.ok) {
    w.changed = 0;
    for (const line of status.out.split("\n")) {
      if (line.startsWith("# branch.upstream ")) w.upstream = line.slice(18);
      else if (line.startsWith("# branch.ab ")) {
        const [a, b] = line.slice(12).split(" ");
        w.ahead = Math.abs(Number(a)) || 0;
        w.behind = Math.abs(Number(b)) || 0;
      } else if (line && !line.startsWith("#")) w.changed++;
    }
  } else w.error = firstLine(status.err);
  if (last.ok) {
    const [at, ...subject] = last.out.split("\0");
    w.at = Number(at) || 0;
    w.subject = subject.join("\0");
  }
  if (local.ok) w.unpushed = Number(local.out) || 0;
  return w;
}

export default class Trees extends View {
  init(_props, cx) {
    this.ctx = null; // { key, cwd, on }
    this.repo = undefined; // undefined: looking, null: not in git
    this.list = [];
    this.prs = {}; // repo key -> { map, error, at, loading }
    this.loading = false;
    this.at = 0;
    this.hovered = null;
    this.confirm = null;
    this.copied = null;
    this.userHome = home();
    this.wasVisible = false;
    cx.timer.every(2500, (cx) => {
      if (!this.visible()) return;
      if (Date.now() - this.at > GIT_POLL) this.refresh(cx);
      const pr = this.repo && this.prs[this.repoKey()];
      if (this.repo && (!pr || (!pr.loading && Date.now() - pr.at > PR_POLL))) this.loadPrs(cx);
    });
  }

  // Shown when its panel is open on this tab (or wherever else a layout puts it).
  visible() {
    if (window()?.visible === false) return false;
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    if (!panel || !body || !find(body, "trees")) return true;
    return !panel.hidden && body.active === "trees";
  }

  repoKey() {
    return `${this.ctx?.on ?? ""}|${this.repo?.main ?? ""}`;
  }

  tilde(p) {
    if (this.ctx?.on || !this.userHome) return p;
    const h = norm(this.userHome);
    return p.startsWith(h + "/") || p === h ? `~${p.slice(h.length)}` : p;
  }

  refresh(cx, force = false) {
    if (checking()) return;
    const loc = location(), key = `${loc.on ?? ""}|${loc.cwd ?? ""}`;
    if (key !== this.ctx?.key) {
      this.ctx = { key, cwd: loc.cwd, on: loc.on };
      this.repo = loc.cwd ? undefined : null;
      this.list = [];
      this.confirm = null;
      this.loading = false;
    }
    if (!loc.cwd || (this.loading && !force)) return;
    const ctx = this.ctx;
    this.loading = true;
    this.at = Date.now();
    cx.spawn(async (cx) => {
      try {
        const repo = await repoOf(ctx.cwd, ctx.on);
        if (this.ctx !== ctx) return;
        if (!repo) { this.repo = null; this.list = []; return; }
        const r = await git(repo.top, ["worktree", "list", "--porcelain"], ctx.on);
        if (!r.ok) throw new Error(r.err);
        const list = await Promise.all(parseWorktrees(r.out).map((w) => details({ ...w, main: norm(w.path) === repo.main }, ctx.on)));
        if (this.ctx !== ctx) return;
        const changedRepo = this.repo?.main !== repo.main;
        this.repo = repo;
        this.list = list;
        this.error = null;
        if (changedRepo) this.loadPrs(cx);
      } catch (e) {
        if (this.ctx === ctx) this.error = firstLine(String(e?.message ?? e));
      } finally {
        if (this.ctx === ctx) { this.loading = false; this.at = Date.now(); }
        cx.notify();
      }
    });
  }

  loadPrs(cx, force = false) {
    if (checking() || !this.repo) return;
    const key = this.repoKey(), on = this.ctx.on, top = this.repo.top;
    const entry = (this.prs[key] ??= { map: null, error: null, at: 0, loading: false });
    if (entry.loading || (!force && entry.at && Date.now() - entry.at < PR_POLL)) return;
    entry.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("gh", ["pr", "list", "--state", "all", "--limit", "100", "--json", PR_FIELDS], { cwd: top, on, timeout: 30000 });
        if (r.code !== 0) throw new Error(firstLine(r.stderr || r.stdout));
        const map = {};
        // Newest first: an open PR wins over older merged or closed ones for the same branch.
        for (const pr of JSON.parse(r.stdout)) {
          const had = map[pr.headRefName];
          if (!had || (had.state !== "OPEN" && pr.state === "OPEN")) map[pr.headRefName] = pr;
        }
        entry.map = map;
        entry.error = null;
      } catch (e) {
        entry.error = firstLine(String(e?.message ?? e));
      }
      entry.loading = false;
      entry.at = Date.now();
      cx.notify();
    });
  }

  // Live: who works in each checkout. The deepest checkout containing a folder wins.
  occupancy() {
    const trees = [...this.list].sort((a, b) => b.path.length - a.path.length);
    const owner = (cwd) => trees.find((w) => inside(norm(cwd), w.path))?.path ?? null;
    const on = this.ctx?.on ?? null;
    const allSpaces = spaces().filter((s) => (s.machine ?? null) === on);
    const tabOf = new Map();
    for (const s of allSpaces) for (const t of s.tabs) tabOf.set(t.id, { space: s, tab: t });
    const by = {};
    const slot = (path) => (by[path] ??= { panes: [], agents: [], orphans: [], spaces: [], tabs: new Set() });
    const paneTerms = new Set();
    for (const p of panes()) {
      if (p.terminal) paneTerms.add(p.terminal);
      if (!p.terminal || !p.cwd || !tabOf.has(p.tab)) continue;
      const path = owner(p.cwd);
      if (!path) continue;
      const s = slot(path);
      s.panes.push(p);
      s.tabs.add(p.tab);
      if (p.program?.agent || p.status) s.agents.push({ pane: p.pane, terminal: p.terminal, status: p.status, program: p.program, label: p.name || tabOf.get(p.tab).tab.name || p.program?.name });
    }
    // Sub-agents an agent started with `hc run`: no pane, still working in the checkout.
    for (const t of terminals()) {
      if (t.state !== "live" || !t.cwd || paneTerms.has(t.address)) continue;
      const tOn = t.address.includes("/") ? t.address.split("/")[0] : null;
      if (tOn !== on) continue;
      const path = owner(t.cwd);
      if (!path) continue;
      const s = slot(path);
      s.orphans.push(t);
      if (t.program?.agent || t.status) s.agents.push({ terminal: t.address, status: typeof t.status === "string" ? t.status : null, program: t.program, label: t.name || t.program?.name || t.address, sub: true });
    }
    // The space a checkout belongs to: its first terminal is there.
    for (const s of allSpaces) {
      const ids = new Set(s.tabs.map((t) => t.id));
      const first = panes().find((p) => ids.has(p.tab) && p.cwd);
      const path = first ? owner(first.cwd) : null;
      if (path) slot(path).spaces.push(s);
    }
    return { by, tabOf };
  }

  // What removing a checkout stops: tabs that live entirely in it close; panes in a
  // tab that also works elsewhere close one by one; sub-agents there are ended.
  impact(occ, tabOf) {
    if (!occ) return { spaces: [], tabs: [], panes: [], orphans: [], terminals: [] };
    const tabs = [], loose = [], mineIds = new Set(occ.panes.map((p) => p.pane));
    for (const id of occ.tabs) {
      const termPanes = panes().filter((p) => p.tab === id && p.terminal);
      const mine = termPanes.filter((p) => mineIds.has(p.pane));
      if (mine.length === termPanes.length) tabs.push(tabOf.get(id));
      else loose.push(...mine);
    }
    // A space whose every tab goes closes whole (closing its last tab would close it anyway).
    const spacesGone = [];
    for (const s of new Set(tabs.map((t) => t.space))) {
      if (s.tabs.every((t) => tabs.some((x) => x.tab.id === t.id))) spacesGone.push(s);
    }
    return {
      spaces: spacesGone,
      tabs: tabs.filter((t) => !spacesGone.includes(t.space)),
      panes: loose,
      orphans: occ.orphans,
      terminals: [...occ.panes.map((p) => p.terminal), ...occ.orphans.map((t) => t.address)],
    };
  }

  goTo(w, occ) {
    const s = occ?.spaces?.[0];
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: w.path, machine: this.ctx?.on ?? "" });
  }

  focusAgent(a) {
    if (a.pane) run("pane.focus", { pane: a.pane });
    else run("terminal.peek", { terminal: a.terminal });
  }

  openConfirm(w, cx) {
    const pr = this.prs[this.repoKey()]?.map?.[w.branch];
    this.confirm = { path: w.path, checking: true, deleteBranch: pr?.state === "MERGED", force: false, error: null, busy: false };
    const c = this.confirm, on = this.ctx.on;
    cx.spawn(async (cx) => {
      const [status, local] = await Promise.all([
        git(w.path, [...READ, "status", "--porcelain"], on),
        w.branch ? git(w.path, ["rev-list", "--count", "HEAD", "--not", "--remotes"], on) : Promise.resolve({ ok: false }),
      ]);
      c.dirty = status.ok ? status.out.split("\n").filter(Boolean).length : 0;
      c.unpushed = local.ok ? Number(local.out) || 0 : 0;
      c.checking = false;
      cx.notify();
    });
    cx.notify();
  }

  remove(w, cx) {
    const c = this.confirm;
    if (!c || c.busy || c.checking || !this.repo) return;
    c.busy = true;
    c.error = null;
    const { by, tabOf } = this.occupancy();
    const hit = this.impact(by[w.path], tabOf);
    const repo = this.repo, on = this.ctx.on;
    cx.spawn(async (cx) => {
      try {
        for (const s of hit.spaces) run("space.close", { id: s.id, confirmed: true });
        for (const t of hit.tabs) run("tab.close", { id: t.tab.id, confirmed: true });
        for (const p of hit.panes) run("pane.close", { pane: p.pane });
        for (const t of hit.orphans) run("terminal.kill", { terminal: t.address });
        // Let their programs stop writing before git deletes the folder.
        const waiting = new Set(hit.terminals), deadline = Date.now() + 10000;
        while (waiting.size && terminals().some((t) => t.state === "live" && waiting.has(t.address))) {
          if (Date.now() > deadline) throw new Error("Its terminals haven't stopped yet. Try again in a moment.");
          await cx.sleep(80);
        }
        const force = c.force || c.dirty > 0;
        const r = await git(repo.main, ["worktree", "remove", ...(force ? ["--force"] : []), w.path], on, 600000);
        if (!r.ok) {
          c.canForce = !force;
          throw new Error(firstLine(r.err) || "git worktree remove failed.");
        }
        let kept = null;
        if (c.deleteBranch && w.branch) {
          const b = await git(repo.main, ["branch", "-d", w.branch], on);
          if (!b.ok) kept = firstLine(b.err);
        }
        if (this.confirm === c) this.confirm = null;
        notify(kept
          ? { title: `Removed worktree ${w.branch ?? ""}`.trim(), body: `Kept the branch: ${kept}`, level: "warning" }
          : { title: `Removed worktree ${w.branch ?? ""}`.trim(), body: c.deleteBranch && w.branch ? `Deleted branch ${w.branch} too.` : this.tilde(w.path), level: "success" });
      } catch (e) {
        c.error = firstLine(String(e?.message ?? e));
      }
      c.busy = false;
      this.refresh(cx, true);
      cx.notify();
    });
    cx.notify();
  }

  prune(cx) {
    if (!this.repo) return;
    const repo = this.repo, on = this.ctx.on;
    cx.spawn(async (cx) => {
      const r = await git(repo.main, ["worktree", "prune"], on);
      notify(r.ok ? { title: "Pruned stale worktrees", level: "success" } : { title: "Couldn't prune worktrees", body: firstLine(r.err), level: "error" });
      this.refresh(cx, true);
    });
  }

  reveal(w, cx) {
    if (this.ctx?.on) return;
    const cmd = { macos: ["open"], windows: ["explorer"] }[window()?.platform] ?? ["xdg-open"];
    cx.spawn(async () => { try { await exec(cmd[0], [w.path]); } catch {} });
  }

  newWorktree() {
    const loc = location();
    openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: loc.space?.id, folder: loc.cwd, action: "new" } });
  }

  // ---------- drawing ----------

  iconButton(t, id, icon, tip, action, { danger = false, disabled = false } = {}) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(disabled ? t.border : t.dim)
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(danger ? t.ansi1 + "22" : t.raised).text_color(danger ? t.ansi1 : t.foreground)))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (!disabled) action(cx); })
      .child(svg(icon).size(13));
  }

  tag(t, label, color, { fill = false } = {}) {
    return div().flex_none().h(16).px(5).flex().items_center().rounded(4).text_size(10).font_medium()
      .text_color(color).when(fill, (el) => el.bg(color + "22")).when(!fill, (el) => el.border_1().border_color(t.border))
      .child(label);
  }

  prChip(t, pr) {
    const state = pr.isDraft && pr.state === "OPEN" ? "draft" : pr.state.toLowerCase();
    const color = { open: t.ansi2, draft: t.dim, merged: t.ansi5, closed: t.ansi1 }[state] ?? t.muted;
    const icon = { open: "pr-open", draft: "pr-draft", merged: "pr-merged", closed: "pr-closed" }[state] ?? "pr-open";
    const check = pr.state === "OPEN" ? ci(pr.statusCheckRollup) : null;
    const review = pr.reviewDecision === "APPROVED" ? "approved" : pr.reviewDecision === "CHANGES_REQUESTED" ? "changes requested" : null;
    const tip = `${pr.title}\n${state[0].toUpperCase() + state.slice(1)}${review ? `, ${review}` : ""}${check ? `, checks ${check === "pass" ? "passing" : check === "fail" ? "failing" : "running"}` : ""}`;
    return h_flex().id(`pr-${pr.number}`).flex_none().h(20).px(6).gap(4).items_center().rounded(6)
      .bg(color + "1c").text_color(color).text_size(11).font_medium().cursor_pointer()
      .hover((s) => s.bg(color + "33"))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(pr.url); })
      .child(svg(ICON(icon)).size(12))
      .child(`#${pr.number}`)
      .when(Boolean(check), (el) => el.child(div().size(6).rounded(3).bg({ pass: t.ansi2, fail: t.ansi1, pending: t.ansi3 }[check])));
  }

  // The graph: a trunk through every checkout, one node each. The node says who's
  // there: pulsing while an agent works, solid when one needs you.
  rail(t, { first, last, status, main, here, missing }) {
    const color = status === "blocked" ? t.blocked : status === "done" ? t.done : status === "working" ? t.working : status === "idle" ? t.idle : null;
    const filled = main || status === "blocked" || status === "done";
    const ring = missing ? t.ansi1 : here ? t.accent : color ?? (main ? t.muted : t.dim);
    const node = div().size(11).flex_none().rounded(6).border_2().border_color(ring)
      .bg(filled ? (color ?? t.muted) : t.background)
      .when(status === "working", (el) => el.bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1400 }));
    const segment = (show) => div().w(1.5).bg(t.muted).opacity(show ? 0.35 : 0);
    return v_flex().w(26).flex_none().items_center()
      .child(segment(!first).h(13).flex_none())
      .child(node)
      .child(segment(!last).flex_1());
  }

  agentChip(t, a, i) {
    const p = a.program;
    const mark = a.status === "working"
      ? svg(ICON("spinner")).size(10).flex_none().text_color(t.working).spin(900)
      : a.status === "blocked" || a.status === "done" ? div().size(6).flex_none().rounded(3).bg(t[a.status])
        : null;
    return h_flex().id(`agent-${i}-${a.terminal}`).flex_none().max_w(150).h(20).pl(4).pr(6).gap(5).items_center().rounded(6)
      .bg(t.raised).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${p?.name ?? "Agent"}${a.sub ? " (sub-agent)" : ""}: ${a.status ?? "idle"}. Click to ${a.pane ? "focus" : "peek"}.`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.focusAgent(a); })
      .when(Boolean(p?.icon), (el) => el.child(p.tint ? svg(p.icon).size(12).flex_none().text_color(t.muted) : image(p.icon).size(12).flex_none()))
      .child(div().min_w(0).truncate().child(a.label ?? ""))
      .when(Boolean(mark), (el) => el.child(mark));
  }

  confirmBox(t, w, occ, tabOf) {
    const c = this.confirm, hit = this.impact(occ, tabOf);
    const agentCount = occ?.agents?.length ?? 0, termCount = hit.terminals.length;
    const stops = [];
    if (hit.spaces.length) stops.push(`closes space ${hit.spaces.map((s) => s.name).join(", ")}`);
    if (hit.tabs.length) stops.push(`closes ${plural(hit.tabs.length, "tab")}`);
    if (hit.panes.length) stops.push(`closes ${plural(hit.panes.length, "pane")} in mixed tabs`);
    if (agentCount) stops.push(`stops ${plural(agentCount, "agent")}`);
    else if (termCount) stops.push(`ends ${plural(termCount, "terminal")}`);
    const danger = c.dirty > 0;
    const warn = (text) => h_flex().gap(6).items_start().text_color(t.blocked)
      .child(svg(ICON("alert")).size(12).flex_none().mt(2)).child(div().flex_1().min_w(0).child(text));
    const box = h_flex().id("cb-branch").gap(7).items_center().cursor_pointer().text_color(t.muted)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); c.deleteBranch = !c.deleteBranch; cx.notify(); })
      .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(4).border_1()
        .border_color(c.deleteBranch ? t.accent : t.muted).bg(c.deleteBranch ? t.accent : t.raised).text_color(t.accent_foreground)
        .when(c.deleteBranch, (el) => el.child(svg(ICON("check")).size(10))))
      .child(div().flex_1().min_w(0).truncate().child(`Also delete branch ${w.branch}`));
    const label = c.busy ? "Removing…" : c.canForce && c.error ? "Force remove" : danger ? "Remove anyway" : "Remove";
    return v_flex().id("confirm").mt(6).p(10).gap(7).rounded(8).border_1().border_color(t.ansi1 + "55").bg(t.ansi1 + "10").text_size(11.5)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => cx.stop_propagation())
      .child(div().text_color(t.foreground).child(`Deletes ${this.tilde(w.path)}.${stops.length ? ` Also ${stops.join(", ")}.` : ""}`))
      .when(c.checking, (el) => el.child(div().text_color(t.dim).child("Checking for unsaved work…")))
      .when(!c.checking && danger, (el) => el.child(warn(`${plural(c.dirty, "uncommitted change")} will be lost.`)))
      .when(!c.checking && Boolean(w.branch), (el) => el.child(box))
      .when(!c.checking && c.deleteBranch && c.unpushed > 0, (el) => el.child(warn(`${plural(c.unpushed, "commit")} on ${w.branch} aren't on any remote. Git keeps the branch if it isn't merged.`)))
      .when(Boolean(c.error), (el) => el.child(div().text_color(t.ansi1).child(c.error)))
      .child(h_flex().gap(6).justify_end().pt(2)
        .child(div().id("cancel").h(26).px(10).flex().items_center().rounded(6).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.confirm = null; cx.notify(); })
          .child("Cancel"))
        .child(div().id("do-remove").h(26).px(12).flex().items_center().gap(6).rounded(6).font_medium()
          .bg(c.checking || c.busy ? t.raised : t.ansi1).text_color(c.checking || c.busy ? t.dim : "#ffffff")
          .when(!c.checking && !c.busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9)))
          .on_click((_e, cx) => { cx.stop_propagation(); if (c.canForce && c.error) c.force = true; this.remove(w, cx); })
          .when(c.busy, (el) => el.child(svg(ICON("spinner")).size(11).spin(900)))
          .child(label)));
  }

  row(t, w, i, n, occ, tabOf, here, pr) {
    const status = (occ?.agents ?? []).reduce((best, a) => (RANK[a.status] ?? 0) > (RANK[best] ?? 0) ? a.status : best, null);
    const hot = this.hovered === w.path;
    const confirming = this.confirm?.path === w.path;
    const isHere = here === w.path;
    const others = (occ?.panes ?? []).filter((p) => !(p.program?.agent || p.status)).length;
    const space = occ?.spaces?.[0];
    const mono = settings().font_family ?? "JetBrains Mono";
    const name = w.branch ?? `detached ${w.head.slice(0, 7)}`;
    const canRemove = !w.main && !w.locked;
    const removeTip = w.main ? "The main checkout can't be removed" : w.locked ? `Locked${w.locked === true ? "" : `: ${w.locked}`}` : "Remove worktree…";

    const meta = [];
    if (w.prunable) meta.push(div().text_color(t.ansi1).child("Folder is gone"));
    else if (w.error) meta.push(div().text_color(t.ansi1).truncate().child(w.error));
    else {
      if (w.upstream) {
        if (w.ahead) meta.push(div().flex_none().text_color(t.muted).child(`↑${w.ahead}`));
        if (w.behind) meta.push(div().flex_none().text_color(t.muted).child(`↓${w.behind}`));
        if (!w.ahead && !w.behind) meta.push(div().flex_none().text_color(t.dim).tooltip(`Up to date with ${w.upstream}`).child("synced"));
      } else if (w.branch) meta.push(div().flex_none().text_color(t.dim).tooltip(`${plural(w.unpushed ?? 0, "commit")} not on any remote`).child(w.unpushed ? `${w.unpushed} unpushed` : "local"));
      meta.push(w.changed
        ? div().flex_none().text_color(t.blocked).child(`${w.changed} changed`)
        : h_flex().flex_none().gap(3).items_center().text_color(t.dim).child(svg(ICON("check")).size(10)).child("clean"));
      if (w.subject) meta.push(div().flex_1().min_w(0).truncate().text_color(t.dim).child(w.subject));
      else meta.push(div().flex_1());
      if (w.at) meta.push(div().flex_none().text_color(t.dim).child(ago(w.at)));
    }

    const agents = occ?.agents ?? [];
    return h_flex().id(`wt-${w.path}`).items_stretch().pr(10).rounded(8).cursor_pointer()
      .when(isHere, (el) => el.bg(t.selected))
      .when(!isHere, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((on, cx) => {
        if (on) this.hovered = w.path;
        else if (this.hovered === w.path) this.hovered = null;
        cx.notify();
      })
      .on_click(() => !w.prunable && this.goTo(w, occ))
      .child(this.rail(t, { first: i === 0, last: i === n - 1, status, main: w.main, here: isHere, missing: w.prunable }))
      .child(v_flex().flex_1().min_w(0).pt(9).pb(11).gap(4)
        .child(h_flex().h(20).gap(6).items_center()
          .child(div().min_w(0).truncate().font_family(mono).text_size(12.5).font_semibold().text_color(w.prunable ? t.dim : t.foreground).child(name))
          .when(w.main, (el) => el.child(this.tag(t, "main", t.dim)))
          .when(isHere, (el) => el.child(this.tag(t, "here", t.accent, { fill: true })))
          .when(Boolean(w.locked), (el) => el.child(div().flex_none().text_color(t.dim).tooltip(removeTip).child(svg(ICON("lock")).size(11))))
          .child(div().flex_1())
          .when(Boolean(pr), (el) => el.child(this.prChip(t, pr))))
        .child(h_flex().h(18).gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.tilde(w.path)))
          .when(hot && !confirming && !w.prunable, (el) => el
            .child(this.iconButton(t, `go-${i}`, ICON("open"), space ? `Go to space ${space.name}` : "Open in a new space", () => this.goTo(w, occ)))
            .child(this.iconButton(t, `tab-${i}`, ICON("terminal"), "New tab here", () => run("tab.new", { folder: w.path })))
            .when(!this.ctx?.on, (el) => el.child(this.iconButton(t, `reveal-${i}`, ICON("folder"), window()?.platform === "macos" ? "Reveal in Finder" : "Show folder", (cx) => this.reveal(w, cx))))
            .child(this.iconButton(t, `copy-${i}`, this.copied === w.path ? ICON("check") : ICON("copy"), "Copy path", (cx) => { cx.write_to_clipboard(w.path); this.copied = w.path; cx.notify(); }))
            .child(this.iconButton(t, `rm-${i}`, ICON("trash"), removeTip, (cx) => this.openConfirm(w, cx), { danger: true, disabled: !canRemove }))))
        .child(h_flex().h(16).gap(8).items_center().text_size(11).children(meta))
        .when(agents.length > 0 || others > 0 || Boolean(space), (el) => el.child(h_flex().pt(1).gap(4).items_center().flex_wrap()
          .children(agents.slice(0, 4).map((a, j) => this.agentChip(t, a, `${i}-${j}`)))
          .when(agents.length > 4, (el) => el.child(div().text_size(11).text_color(t.dim).child(`+${agents.length - 4}`)))
          .when(others > 0, (el) => el.child(h_flex().h(20).px(5).gap(4).items_center().text_size(11).text_color(t.dim)
            .child(svg(ICON("terminal")).size(11)).child(String(others))))
          .when(Boolean(space) && !agents.length && !others, (el) => el.child(div().text_size(11).text_color(t.dim).child(`in ${space.name}`)))))
        .when(confirming, (el) => el.child(this.confirmBox(t, w, occ, tabOf))));
  }

  message(t, text, action) {
    return v_flex().p(14).gap(8).text_size(12).text_color(t.dim).child(text)
      .when(Boolean(action), (el) => el.child(action));
  }

  render(cx) {
    const t = theme();
    const loc = location(), key = `${loc.on ?? ""}|${loc.cwd ?? ""}`;
    const visible = this.visible();
    if (key !== this.ctx?.key) this.refresh(cx);
    else if (visible && !this.wasVisible && Date.now() - this.at > 3000) this.refresh(cx);
    this.wasVisible = visible;

    const r = this.repo;
    const prEntry = r ? this.prs[this.repoKey()] : null;
    const { by, tabOf } = r ? this.occupancy() : { by: {}, tabOf: new Map() };
    const owners = [...this.list].sort((a, b) => b.path.length - a.path.length);
    const here = owners.find((w) => inside(norm(loc.cwd), w.path))?.path ?? null;
    const shown = [...this.list].sort((a, b) => b.main - a.main || (b.path === here) - (a.path === here) || (b.at ?? 0) - (a.at ?? 0));
    const stale = this.list.filter((w) => w.prunable).length;
    const busy = this.loading || prEntry?.loading;
    const working = Object.values(by).reduce((n, o) => n + o.agents.filter((a) => a.status === "working").length, 0);

    const newButton = (id) => h_flex().id(id).h(26).px(9).gap(5).flex_none().items_center().rounded(6).text_size(12)
      .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("New worktree with its own space")
      .on_click(() => this.newWorktree())
      .child(svg(ICON("plus")).size(13)).child("New");

    const head = h_flex().h(42).flex_none().px(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("Worktrees"))
      .when(Boolean(r), (el) => el.child(div().min_w(0).px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).truncate().child(r.name)))
      .when(working > 0, (el) => el.child(h_flex().flex_none().gap(4).items_center().text_size(11).text_color(t.working)
        .child(div().size(6).rounded(3).bg(t.working).loop("opacity", { from: 0.35, to: 1, period: 1400 }))
        .child(`${working} working`)))
      .child(div().flex_1())
      .when(Boolean(r), (el) => el.child(newButton("new-head")))
      .child(this.iconButton(t, "refresh", busy ? ICON("spinner") : ICON("refresh"), "Refresh", (cx) => { this.refresh(cx, true); this.loadPrs(cx, true); }));

    let body;
    if (!loc.cwd) body = this.message(t, "Focus a terminal in a git repository to see its worktrees.");
    else if (r === undefined) body = this.message(t, "Reading worktrees…");
    else if (r === null) body = this.message(t, `${this.tilde(norm(loc.cwd))} isn't in a git repository.`);
    else if (this.error && !this.list.length) body = this.message(t, `Couldn't read worktrees: ${this.error}`);
    else {
      body = div().flex_1().min_h(0).relative()
        .child(v_flex().id("trees-list").absolute().inset_0().overflow_y_scroll().px(6).py(6)
          .children(shown.map((w, i) => this.row(t, w, i, shown.length, by[w.path], tabOf, here, w.branch ? prEntry?.map?.[w.branch] : null)))
          .when(shown.length === 1, (el) => el.child(v_flex().mt(10).mx(4).p(14).gap(10).rounded(8).border_1().border_dashed().border_color(t.border)
            .child(div().text_size(12).text_color(t.foreground).child("Only the main checkout so far"))
            .child(div().text_size(11.5).text_color(t.dim).child("A worktree gives an agent its own copy of the repo on its own branch, so parallel work never collides."))
            .child(h_flex().child(newButton("new-empty").border_1().border_color(t.border))))))
        .child(Scrollbar.vertical("trees-list").absolute().inset_0());
    }

    const foot = [];
    if (stale) foot.push(h_flex().gap(8).items_center()
      .child(div().flex_1().text_color(t.dim).child(`${plural(stale, "worktree")} point${stale === 1 ? "s" : ""} at a missing folder`))
      .child(div().id("prune").px(8).h(22).flex().items_center().rounded(5).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.prune(cx)).child("Prune")));
    if (prEntry?.error) foot.push(div().truncate().text_color(t.dim).tooltip(prEntry.error).child(`Pull requests unavailable: ${prEntry.error}`));

    return v_flex().id("trees").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13)
      .child(head)
      .child(body)
      .when(foot.length > 0, (el) => el.child(v_flex().flex_none().px(14).py(8).gap(4).border_t(1).border_color(t.border).text_size(11).children(foot)));
  }
}
