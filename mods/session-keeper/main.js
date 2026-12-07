import { View, div } from "gpui-kit";
import { spaces, panes, terminals, exec, hc, home, appHome, nextCommand, notify, checking } from "herdr";
import * as fs from "fs/promises";

// session-keeper: remembers every tab (its split layout, each pane's folder and the
// Claude Code / jcode session running in it) and does two things with that memory.
//
//  1. Resume. herdr-core keeps terminals alive across app restarts, so reopening the
//     app already shows the same panes. If the core had to recreate a terminal (reboot,
//     crash) it comes back as a bare shell; we notice the shell process changed while the
//     pane used to run an agent, and type the agent's resume command into it.
//  2. Reopen closed tab (cmd-shift-t -> "session-keeper.reopen"). A tab that disappears
//     from the layout document is kept in a stack; reopening rebuilds its splits and
//     resumes each pane's agent session.
//
// State lives in ~/.config/herdr-app/session-keeper.json.

const TICK_MS = 5000;
const KEEP_CLOSED = 20;
const AGENTS = new Set(["claude", "jcode"]);
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "-zsh", "-bash", "-fish"]);

const base = (p) => String(p || "").split("/").pop();
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const shellLine = (argv) => argv.map(q).join(" ");

async function readJson(path) {
  try {
    return JSON.parse(await fs.readFile(path, "utf8"));
  } catch {
    return null;
  }
}

// ---- what is running in a terminal ------------------------------------------------

function stripResume(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--resume" || a === "-r" || a === "--session-id") { i++; continue; }
    if (a.startsWith("--resume=") || a === "--continue" || a === "-c") continue;
    out.push(a);
  }
  return out;
}

function flagValue(argv, names) {
  for (let i = 0; i < argv.length - 1; i++) if (names.includes(argv[i])) return argv[i + 1];
  return null;
}

// The agent a terminal runs and the argv that resumes its session, or null.
async function detectAgent(address, fg) {
  if (!fg?.argv?.length) return null;
  const kind = base(fg.argv[0]);
  if (!AGENTS.has(kind)) return null;
  const args = fg.argv.slice(1);
  if (kind === "claude") {
    const file = await readJson(`${home()}/.claude/sessions/${fg.pid}.json`);
    const id = file?.sessionId || flagValue(args, ["--resume", "-r"]);
    return id ? { kind, argv: ["claude", ...stripResume(args), "--resume", id] } : null;
  }
  // jcode: the client's current session (~/.jcode/client_sessions/<pid>, follows /resume),
  // else --resume in argv, else the id the herdr shim last saw for this terminal.
  let id = null;
  try {
    id = (await fs.readFile(`${home()}/.jcode/client_sessions/${fg.pid}`, "utf8")).trim();
  } catch {}
  id = id || flagValue(args, ["--resume"]);
  if (!id) {
    try {
      id = (await fs.readFile(`${appHome()}/sessions/${address}.jcode`, "utf8")).trim();
    } catch {}
  }
  return id ? { kind, argv: ["jcode", "--resume", id] } : null;
}

// ---- tab trees from the core's layout document -------------------------------------

async function readDocTabs() {
  const doc = await readJson(`${home()}/.local/state/herdr-core/default/docs.json`);
  const sp = doc?.["herdr-app"]?.value?.spaces;
  if (!Array.isArray(sp)) return null;
  const tabs = {};
  for (const s of sp) for (const t of s.tabs || []) tabs[t.id] = { space: s.id, root: t.root };
  return tabs;
}

// Keep only what's needed to rebuild: direction, order and leaf contents.
function slim(node) {
  if (!node) return null;
  if (node.type === "block") {
    const c = node.content || {};
    if (c.terminal) return { leaf: "terminal", terminal: c.terminal };
    if (c.mod) return { leaf: "mod", mod: c.mod, props: c.props };
    return null;
  }
  const kids = (node.children || []).map(slim).filter(Boolean);
  if (kids.length === 0) return null;
  if (kids.length === 1 && node.type !== "row" && node.type !== "column") return kids[0];
  return { dir: node.type === "column" ? "down" : "right", children: kids };
}

function leaves(node, out = []) {
  if (!node) return out;
  if (node.leaf) out.push(node);
  else node.children.forEach((c) => leaves(c, out));
  return out;
}

// ---- driving herdr-app -------------------------------------------------------------

async function app(...args) {
  const r = await exec("herdr-app", ["do", ...args], { timeout: 20000 });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return {};
  }
}

async function paneOf(terminal) {
  const r = await exec("herdr-app", ["ls"], { timeout: 20000 });
  try {
    for (const s of JSON.parse(r.stdout).spaces)
      for (const t of s.tabs) for (const x of t.terminals) if (x.terminal === terminal) return x.pane;
  } catch {}
  return null;
}

// Module scope is shared by every copy of the mod (the layout can instantiate it more than
// once); only the first copy does the work, or one ⌘⇧T would reopen the tab several times.
const owner = { copy: null };

export default class SessionKeeper extends View {
  async close() {
    if (owner.copy === this) owner.copy = null;
  }

  init(_props, cx) {
    if (checking() || owner.copy) return;
    owner.copy = this;
    this.file = `${appHome()}/session-keeper.json`;
    this.snap = { tabs: {}, terms: {}, closed: [] };
    this.resumed = new Map(); // terminal -> time we typed its resume command
    this.busy = false;
    cx.spawn(async (cx) => {
      const saved = await readJson(this.file);
      if (saved) this.snap = { tabs: {}, terms: {}, closed: [], ...saved };
      await this.tick();
      cx.timer.every(TICK_MS, (cx) => cx.spawn(async () => this.tick()));
      for (;;) {
        const c = await nextCommand();
        if (c === "reopen") await this.reopen();
      }
    });
  }

  // One look at the world: update the snapshot, resume replaced terminals, move vanished
  // tabs to the closed stack.
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const sp = spaces().filter((s) => !s.machine);
      const docTabs = await readDocTabs();
      if (!docTabs || sp.length === 0 || panes().length === 0) return; // not loaded yet
      const paneList = panes().filter((p) => p.terminal);

      // Per-terminal facts, in parallel. Herdr's live terminal list already carries the pid and
      // foreground process; `hc get` (a process started per pane, every tick) is only the
      // fallback for a terminal the list doesn't describe. A terminal without `foreground` has
      // none in `hc get` either (the core can't see one), so that alone isn't a reason to ask.
      const info = {};
      const known = new Map(terminals().map((t) => [t.address, t]));
      await Promise.all(paneList.map(async (p) => {
        try {
          let t = known.get(p.terminal);
          if (!t || typeof t.pid !== "number") t = JSON.parse((await hc(["get", p.terminal])).stdout);
          if (t.state !== "live") return;
          const fg = t.foreground || {};
          info[p.terminal] = {
            pid: t.pid,
            cwd: fg.cwd || t.cwd || p.cwd,
            shell: !fg.argv || SHELLS.has(base(fg.argv[0])) || SHELLS.has(fg.name),
            agent: await detectAgent(p.terminal, fg),
          };
        } catch {}
      }));

      for (const [addr, i] of Object.entries(info)) {
        const prev = this.snap.terms[addr];
        const replaced = prev && prev.pid && prev.pid !== i.pid;
        if (replaced && prev.agent && i.shell && !i.agent && !this.resumed.has(addr)) {
          // The core gave this pane a fresh shell: put its agent session back.
          this.resumed.set(addr, Date.now());
          await hc(["send", addr, shellLine(prev.agent.argv)]);
          this.snap.terms[addr] = { pid: i.pid, cwd: i.cwd, agent: prev.agent };
          continue;
        }
        if (i.agent) this.resumed.delete(addr);
        // Keep a remembered agent while the freshly typed resume command is starting.
        const grace = this.resumed.has(addr) && Date.now() - this.resumed.get(addr) < 30000;
        this.snap.terms[addr] = { pid: i.pid, cwd: i.cwd, agent: i.agent || (grace ? prev?.agent : null) || null };
      }

      // Snapshot each tab; whatever was in the previous snapshot but is gone from the
      // document has been closed.
      const names = {};
      for (const s of sp) for (const t of s.tabs) names[t.id] = { name: t.named ? t.name : "", space: s, index: t.index };
      const next = {};
      for (const [id, d] of Object.entries(docTabs)) {
        const n = names[id];
        if (!n) continue;
        const tree = slim(d.root);
        if (!tree) continue;
        const terms = {};
        for (const l of leaves(tree)) if (l.leaf === "terminal") terms[l.terminal] = this.snap.terms[l.terminal] || null;
        next[id] = { space: d.space, spaceName: n.space.name, name: n.name, tree, terms };
      }
      for (const [id, old] of Object.entries(this.snap.tabs)) {
        if (!docTabs[id]) this.snap.closed.unshift({ ...old, closedAt: Date.now() });
      }
      this.snap.closed = this.snap.closed.slice(0, KEEP_CLOSED);
      this.snap.tabs = next;
      // Forget terminals that no longer exist anywhere.
      const live = new Set(paneList.map((p) => p.terminal));
      for (const a of Object.keys(this.snap.terms)) if (!live.has(a)) delete this.snap.terms[a];

      const text = JSON.stringify(this.snap);
      if (text !== this.last) {
        this.last = text;
        await fs.writeFile(this.file, text);
      }
    } catch (e) {
      console.log("session-keeper tick:", e?.message ?? e);
    } finally {
      this.busy = false;
    }
  }

  // Rebuild the most recently closed tab.
  async reopen() {
    await this.tick(); // pick up a tab closed within the last few seconds
    const tab = this.snap.closed.shift();
    if (!tab) {
      notify({ title: "No closed tabs to reopen", level: "info", timeout: 2500 });
      return;
    }
    const sp = spaces().filter((s) => !s.machine);
    const space = sp.find((s) => s.id === tab.space) || sp.find((s) => s.active) || sp[0];
    const made = []; // [terminal, saved terminal info]

    const first = leaves(tab.tree)[0];
    const firstInfo = tab.terms?.[first.terminal];
    const open = await app("tab.new", ...(tab.name ? ["--name", tab.name] : []), "--space", space.id, ...(firstInfo?.cwd ? ["--folder", firstInfo.cwd] : []));
    if (!open.terminal) {
      this.snap.closed.unshift(tab);
      notify({ title: "Couldn't reopen tab", body: JSON.stringify(open.error ?? open), level: "error" });
      return;
    }

    // realize(node, pane): build node's subtree inside `pane`, whose terminal is `terminal`.
    const realize = async (node, pane, terminal) => {
      if (node.leaf) {
        made.push([terminal, node.leaf === "terminal" ? tab.terms?.[node.terminal] : null]);
        return;
      }
      const slots = [{ pane, terminal }];
      for (let i = 1; i < node.children.length; i++) {
        const prev = slots[i - 1];
        const r = await app("pane.split", "--pane", prev.pane, "--direction", node.dir);
        if (!r.pane) break;
        slots.push({ pane: r.pane, terminal: r.terminal });
      }
      for (let i = 0; i < slots.length; i++) await realize(node.children[i], slots[i].pane, slots[i].terminal);
    };
    const pane = await paneOf(open.terminal);
    if (pane) await realize(tab.tree, pane, open.terminal);
    else made.push([open.terminal, firstInfo]);

    for (const [terminal, saved] of made) {
      const parts = [];
      if (saved?.cwd) parts.push(`cd ${q(saved.cwd)}`);
      if (saved?.agent) {
        parts.push(shellLine(saved.agent.argv));
        this.resumed.set(terminal, Date.now());
      }
      if (parts.length) await hc(["send", terminal, parts.join(" && ")]);
    }
    notify({ title: "Reopened tab", body: tab.name || tab.spaceName, level: "success", timeout: 2500 });
  }

  render() {
    return div().w(0).h(0);
  }
}
