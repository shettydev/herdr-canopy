// Workspace board: every Herdr tab is a card in a status column (Orca-style kanban).
//
// - Drag a card to another column or another place in its column. While dragging, a lifted copy
//   follows the pointer, the original stays as a dashed placeholder, the column under the pointer
//   lights up in its status color and a line shows exactly where the card will land.
//   Esc cancels a drag; releasing outside any column cancels too.
// - Drop on the Pinned strip to pin a card without changing its status.
// - Double-click a card's name, use its pencil, or right-click > Rename to give it
//   a board-only name. That name lives only in the board's state (shared "board"); the space, tab
//   and pane names are never touched. An empty name goes back to the tab's own name.
// - Gear: rename, recolor, re-icon, reorder, add and delete statuses, and choose where new
//   workspaces land. Filter: show all, only spaces with agents, or only ones that need you.
// - Collapse a column (its header button, double-click its header, or C) into a thin rail that
//   still shows its count and whether anything in it needs you, and still takes drops.
// - Filter > "A card per agent" splits a tab into one card per agent, so agents in the same tab
//   (or space) can sit in different columns. A new agent card starts in its tab's column.
// - Keyboard first: arrows (or hjkl) select a card, Enter opens it, Shift+arrows move it,
//   1-9 send it to a status, A cycles through what needs you (blocked first). ? lists all keys.
//   Enter in the search box opens the selected (or first) match.
//
// State (shared "board", persisted by Herdr):
//   { statuses: [{id, name, icon, color}], landing, filter, hideEmpty, perAgent, collapsed: [statusId],
//     cards: { [cardId]: { status, alias?, pinned? } }, order: { [statusId]: [cardId] } }
//   A card id is a tab id, or "agent:<address>" for an agent card.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, theme, run, props, closeOverlay, openOverlay, shared, setShared, settings, checking } from "herdr";
import {
  ICONS, COLORS, DEFAULT_STATUSES, loadBoard, statusOf, columnIds, moveCard, toggleCollapsed,
  locate, firstCard, step, neighbour, reorderTarget, urgency, attentionQueue, nextInQueue,
  agentCardId, seedCard,
} from "./logic.js";
import { cardPrs, folderKey } from "./prs.js";
import { agentTitle } from "./titles.js";
import { PrWatch, PRS_KEY, WATCH_MS } from "./watch.js";

export { loadBoard, statusOf, columnIds, moveCard };

const KEY = "board";
const MAX_STATUSES = 12;
const ic = (n) => `mods/board/icons/${n}.svg`;
// Space marks, drawn exactly as the Spaces sidebar draws them (mods/canopy-spaces/look.js is the
// source): shared "space.icons" (icon name), "space.colors" (palette token or #hex),
// "space.avatar" (global default style) and "space.avatars" (per-space style overrides).
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const MARK_STYLES = ["icon-color", "icon", "color", "letter"];
const spaceIcon = (n) => `mods/canopy-spaces/icons/${n}.svg`;
// Column width changes (collapse, expand, columns filling freed space) slide; window resizes snap.
const SLIDE = { duration: 200, easing: "ease-out" };
const RANK = { blocked: 0, done: 1, working: 2, idle: 3 };
const DRAG_START_PX = 5;
const RAIL_W = 44;
const STATE_WORD = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
const CHECK_WORD = { pass: "passing", fail: "failing", pending: "running" };
const ARROWS = { left: "left", right: "right", up: "up", down: "down", h: "left", l: "right", k: "up", j: "down" };
const SHORTCUTS = [
  ["Navigate", [["← ↑ → ↓", "Select a card (or h j k l)"], ["↵", "Open the selected tab"], ["A", "Next tab that needs you (blocked first)"], ["/  ⌘F", "Search · ↵ opens the match"]]],
  ["Move", [["⇧← ⇧→", "Move to the previous / next status"], ["⇧↑ ⇧↓", "Move up / down in its column"], ["1 – 9", "Send to status 1–9"]]],
  ["Card", [["R", "Rename on board"], ["P", "Pin / unpin"], ["G", "Open its pull request"], ["N", "New tab in this column"]]],
  ["Columns", [["C", "Collapse / expand this column"], ["⇧C", "Expand every column"], ["Esc", "Back out · close board"]]],
];

// ---------- small helpers ----------

// Board surfaces stay solid even when the layout makes theme colors see-through.
function solid(c, fallback) {
  if (typeof c !== "string" || !c.startsWith("#")) return fallback;
  if (c.length === 9) return parseInt(c.slice(7), 16) >= 0xf0 ? c : c.slice(0, 7);
  return c;
}
// A theme color as #rrggbb, so an alpha suffix can be appended to it.
function hex6(c, fallback) { return typeof c === "string" && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : fallback; }
const EMOJI = /^(?:\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*)/u;
function initial(name) { return EMOJI.exec(name)?.[0] ?? ([...String(name)][0]?.toUpperCase() ?? "?"); }
function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 30))}mo`;
}
function programIcon(p, size, color) {
  if (!p?.icon) return div().size(size).rounded(size / 2).bg(color).flex_none();
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}
// What reads on a fill: white on strong colors, near-black on light ones (as in look.js).
function lightness(fill) {
  const m = /^#([0-9a-f]{6})/i.exec(fill ?? "");
  if (!m) return 0.5;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function spaceMark(space, t, size) {
  const token = (shared("space.colors") ?? {})[space.id] ?? "ansi6";
  const fill = token.startsWith("#") ? token : MARK[token] ?? t[token] ?? MARK.ansi6;
  const stored = (shared("space.icons") ?? {})[space.id];
  const icon = typeof stored === "string" && /^[a-z0-9-]+$/.test(stored) ? stored : space.name === "~" ? "house" : "folder";
  const avatars = shared("space.avatars");
  const perSpace = avatars && typeof avatars === "object" && !Array.isArray(avatars) ? avatars[space.id] : null;
  const globalLook = shared("space.avatar");
  const look = MARK_STYLES.includes(perSpace) ? perSpace : MARK_STYLES.includes(globalLook) ? globalLook : "icon-color";
  const l = lightness(fill);
  const edged = (el) => (l > 0.7 || l < 0.08 ? el.border_1().border_color(t.border) : el);
  const ink = l > 0.7 ? "#1f2328" : "#ffffff";
  const slot = () => h_flex().size(size).flex_none().items_center().justify_center();
  if (look === "icon") return slot().child(svg(spaceIcon(icon)).size(Math.round(size * 0.84)).text_color(fill));
  if (look === "color") {
    const d = Math.round(size * 0.56);
    return slot().child(edged(div().size(d).rounded(Math.max(2, Math.round(d / 3))).bg(fill)));
  }
  const tile = edged(slot().rounded(Math.round(size * 0.28)).bg(fill));
  if (look === "letter") return tile.text_size(size * 0.58).font_bold().text_color(ink).child(initial(space.name));
  return tile.child(svg(spaceIcon(icon)).size(Math.round(size * 0.62)).text_color(ink));
}
function inside(r, p) { return r && p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height; }
function uid() { return `s${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`; }

// A tab's label as the tab bar shows it: the name someone gave it, else its agent's own title
// (titles.js), else its program.
function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? `Tab ${tab.index}`;
  if (!lead?.program?.agent) return base;
  const live = agentTitle(lead);
  return (tab.name === prog || !tab.named) && live ? live : base;
}

// An agent card's label: the title the agent gave its session (Claude Code's task, OpenCode's
// session title without "OC | "), else its pane's name, else its program.
function agentLabel(a) {
  return agentTitle(a) ?? a.pane_name ?? a.program?.name ?? a.address;
}

// Stamps the running session that owns a Workspace Board alias on an agent card,
// matching mods/jcode-agents/session-owner.js so jcode-agents retires the alias
// when that session exits or switches.
function aliasOwnerOf(agent) {
  if (!agent) return null;
  const term = terminals().find((t) => t.address === agent.address);
  const pid = typeof term?.foreground?.pid === "number" ? term.foreground.pid : null;
  const app = String(agent.app || agent.program?.key || "").trim().toLowerCase() || null;
  const rawClient = term?.labels?.["jcode.client"];
  const client = typeof rawClient === "string" && rawClient.trim() ? rawClient.trim() : null;
  return (pid != null || app || client) ? { pid, app, client, titled: Boolean(agentTitle(agent)) } : null;
}

// One card per tab: a tab is one piece of work in a space. With `perAgent`, a tab with agents
// gives one card per agent instead, so they can be moved to different columns.
export function buildItems(perAgent = loadBoard(shared(KEY)).perAgent) {
  const ps = panes();
  const ag = agents();
  const items = [];
  for (const s of spaces()) {
    for (const tb of s.tabs) {
      const tp = ps.filter((p) => p.tab === tb.id);
      const lead = tp.find((p) => p.program?.agent) ?? tp.find((p) => p.focused) ?? tp[0];
      const mine = ag.filter((a) => a.tab === tb.id);
      const label = tabLabel(tb, lead);
      if (perAgent && mine.length) {
        for (const a of mine) {
          const p = tp.find((x) => x.pane === a.pane) ?? lead;
          items.push({
            id: agentCardId(a.address), kind: "agent", agent: a, parent: tb.id, tab: tb, space: s,
            name: agentLabel(a), tabName: label,
            branch: p?.branch ?? s.branch, cwd: p?.cwd ?? s.folder, folder: folderKey(s.machine, p?.cwd ?? s.folder),
            status: a.status, active: s.active && tb.active && a.focused, settled: tb.settled,
            changed: a.since ?? tb.changed_at ?? 0, agents: [a], panes: 1,
          });
        }
        continue;
      }
      items.push({
        id: tb.id, kind: "tab", tab: tb, space: s, name: label, tabName: label,
        children: mine.map((a) => agentCardId(a.address)),
        branch: lead?.branch ?? s.branch, cwd: lead?.cwd ?? s.folder, folder: folderKey(s.machine, lead?.cwd ?? s.folder),
        status: tb.status, active: s.active && tb.active, settled: tb.settled,
        changed: tb.changed_at ?? 0, agents: mine, panes: tp.length,
      });
    }
  }
  return items;
}

// ---------- view ----------

export default class Board extends View {
  init(_props, cx) {
    // The layout's invisible instance only watches agents for PRs (watch.js); it draws nothing.
    if ((_props ?? props())?.watch) {
      this.watcher = new PrWatch();
      if (!checking()) {
        cx.timer.after(2000, (cx) => cx.spawn(async () => this.watcher.tick()));
        cx.timer.every(WATCH_MS, (cx) => cx.spawn(async () => this.watcher.tick()));
      }
      return;
    }
    this.focus = cx.focus_handle();
    this.query = "";
    this.search = InputState.new({ placeholder: "Search tabs, spaces, branches" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value(); cx.notify(); });
    this.searchFocused = false;
    this.search.on("focus", (_e, cx) => { this.searchFocused = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.searchFocused = false; cx.notify(); });
    this.search.on("submit", (_e, cx) => { this.openFromSearch(); cx.notify(); });
    this.clickToken = null;
    this.scrolls = Array.from({ length: MAX_STATUSES }, () => ScrollHandle.new());
    this.colScroll = ScrollHandle.new();
    this.sel = null;     // selected card id (keyboard)
    this.kbd = false;    // show the selection ring once the keyboard has been used
    this.reveal = null;  // card id to scroll into view on the next render
    this.grid = [];      // [{ status, ids }] expanded columns on screen, for arrow keys
    this.queue = [];     // ids that need you, blocked first
    this.press = null;   // pointer down on a card, not yet a drag
    this.drag = null;    // { id, from, gx, gy, w, px, py }
    this.target = null;  // { zone: "col", status, index } | { zone: "pin" }
    this.rects = { cards: {}, cols: {}, bodies: {}, pin: null, root: null };
    this.visible = {};   // status -> visible ids (for hit testing)
    this.hover = null;
    this.expanded = {};
    this.menu = null;    // { id, x, y }
    this.panel = null;   // "settings" | "filter"
    this.nameInputs = {};
    this.renaming = null; // { id, input }
    this.flash = null;   // { id, on }
    this.justDropped = false;
    this.pending = null; // { status, known: Set } after "+"
    this.size = { width: 1200, height: 800 };
    this.resizedAt = Date.now(); // the first real size arrives after the first render
    if (!checking()) cx.timer.after(30, () => this.focus.focus());
    cx.timer.every(60000, (cx) => cx.notify()); // "3h" labels
  }

  async close() {
    if (this.watcher) return;
    this.search?.release();
    this.colScroll?.release();
    this.renaming?.input.release();
    for (const i of Object.values(this.nameInputs)) i.release();
  }

  get b() { return loadBoard(shared(KEY)); }
  save(b) { setShared(KEY, b); }
  update(fn) { const b = JSON.parse(JSON.stringify(this.b)); fn(b); this.save(b); }
  zoom() { return Number(settings()?.zoom) || 1; }
  dismiss() { closeOverlay(props()?.overlay); }

  // ----- actions -----

  open(id) {
    if (this.justDropped || this.drag) return;
    this.clickToken = null;
    const it = buildItems().find((x) => x.id === id);
    if (!it) return;
    run("space.select", { id: it.space.id });
    run("tab.select", { id: it.tab.id });
    if (it.kind === "agent") run("agent.focus", { terminal: it.agent.address });
    this.dismiss();
  }

  // A single click opens the workspace a moment later, so a double-click can rename instead.
  clickCard(e, id, cx) {
    if (this.justDropped || this.drag) return;
    if (e.click_count >= 2) { this.clickToken = null; return; }
    const token = {};
    this.clickToken = token;
    cx.timer.after(230, () => { if (this.clickToken === token) this.open(id); });
  }

  startRename(id, cx) {
    this.clickToken = null;
    this.finishRename(false);
    const sp = buildItems().find((s) => s.id === id);
    if (!sp) return;
    const value = this.b.cards[id]?.alias ?? sp.name;
    const input = InputState.new({ value, placeholder: sp.name });
    input.set_selected_range({ start: 0, end: value.length });
    input.on("submit", (_e, cx) => { this.finishRename(true); cx.notify(); });
    input.on("blur", (_e, cx) => { if (this.renaming?.input === input) { this.finishRename(true); cx.notify(); } });
    this.renaming = { id, input };
    this.menu = null;
    input.focus();
    cx?.timer.after(40, () => { if (this.renaming?.input === input) input.focus(); });
    cx?.notify();
  }

  finishRename(save) {
    const r = this.renaming;
    if (!r) return;
    this.renaming = null;
    if (save) {
      const sp = buildItems().find((s) => s.id === r.id);
      const text = r.input.value().trim();
      this.update((b) => {
        const c = { ...(b.cards[r.id] ?? { status: statusOf(b, r.id) }) };
        if (!text || text === sp?.name) {
          delete c.alias;
          delete c.aliasOwner;
        } else {
          c.alias = text;
          if (sp?.kind === "agent") {
            const owner = aliasOwnerOf(sp.agent);
            if (owner) c.aliasOwner = owner; else delete c.aliasOwner;
          }
        }
        b.cards[r.id] = c;
      });
    }
    r.input.release();
    this.focus.focus();
  }

  setPinned(id, pinned) {
    this.update((b) => { b.cards[id] = { ...(b.cards[id] ?? { status: statusOf(b, id) }), pinned }; });
  }

  newIn(status) {
    const space = spaces().find((s) => s.active) ?? spaces()[0];
    this.pending = { status, at: Date.now(), known: new Set(buildItems().map((s) => s.id)) };
    openOverlay({ mod: "prompt", kind: "dialog", width: 420, props: { title: "New tab", hint: `A new terminal tab in ${space?.name ?? "this space"}, on the board in “${this.b.statuses.find((s) => s.id === status)?.name ?? ""}”. Leave empty to name it later.`, command: { name: "tab.new", args: { focus: false, ...(space ? { space: space.id } : {}) } } } });
  }

  // ----- columns -----

  setCollapsed(status, on) { this.save(toggleCollapsed(this.b, status, on)); }
  expandAll() { this.update((b) => { b.collapsed = []; }); }

  // Folding the selected card's column hands the selection to the nearest open column.
  collapseSelected() {
    const sel = this.currentSel();
    if (!sel) return;
    const b = this.b, st = statusOf(b, sel);
    const next = [step(this.grid, sel, "right"), step(this.grid, sel, "left")].find((x) => x && statusOf(b, x) !== st) ?? null;
    this.setCollapsed(st, true);
    this.select(next);
  }

  // ----- keyboard selection -----

  select(id) { this.sel = id; this.kbd = true; this.reveal = id; }

  // The selection if it is on screen in an open column, else null.
  currentSel() { return locate(this.grid, this.sel) ? this.sel : null; }

  // Where the first arrow press lands: what needs you, else the tab you're in, else the first card.
  startSel() {
    const shown = this.grid.flatMap((g) => g.ids);
    return this.queue.find((id) => shown.includes(id)) ?? shown.find((id) => this.byId?.get(id)?.active) ?? firstCard(this.grid);
  }

  // The first press only shows the ring (on the clicked card, or a sensible start); later ones move it.
  arrow(dir) {
    const cur = this.currentSel();
    if (cur && this.kbd) this.select(step(this.grid, cur, dir));
    else this.select(cur ?? this.startSel());
  }

  jumpAttention() {
    const id = nextInQueue(this.queue, this.sel);
    if (!id) return;
    const b = this.b, st = statusOf(b, id);
    if (b.collapsed.includes(st)) this.setCollapsed(st, false);
    this.select(id);
  }

  // Moves a card to the end of another status. Into a folded column, the selection stays behind.
  sendTo(id, status, cx) {
    const b = this.b;
    if (!id || statusOf(b, id) === status) return;
    const stay = b.collapsed.includes(status) ? neighbour(this.grid, id) : id;
    this.save(moveCard(b, buildItems(), id, status, null));
    this.flashCard(id, cx);
    this.select(stay);
  }

  stepStatus(id, delta, cx) {
    const sts = this.b.statuses;
    const i = sts.findIndex((s) => s.id === statusOf(this.b, id));
    const to = sts[i + delta];
    if (to) this.sendTo(id, to.id, cx);
  }

  reorder(id, dir) {
    const b = this.b, st = statusOf(b, id), list = buildItems();
    const before = reorderTarget(this.visible[st] ?? [], columnIds(b, list, st), id, dir);
    if (before === undefined) return;
    this.save(moveCard(b, list, id, st, before));
    this.select(id);
  }

  // Enter in the search box: open the selected match, else the first one on the board.
  openFromSearch() {
    const order = this.order ?? [];
    const id = order.includes(this.sel) ? this.sel : (firstCard(this.grid) ?? order[0]);
    if (id) this.open(id);
  }

  openPanel(which) {
    if (this.panel === which) { this.closePanel(); return; }
    this.closePanel();
    this.panel = which;
    this.menu = null;
    if (which === "settings") for (const s of this.b.statuses) this.nameInput(s);
  }

  closePanel() {
    for (const i of Object.values(this.nameInputs)) i.release();
    this.nameInputs = {};
    this.panel = null;
    this.focus.focus();
  }

  nameInput(s) {
    if (this.nameInputs[s.id]) return this.nameInputs[s.id];
    const input = InputState.new({ value: s.name, placeholder: "Status name" });
    input.on("change", () => this.update((b) => { const x = b.statuses.find((y) => y.id === s.id); if (x) x.name = input.value(); }));
    input.on("submit", () => this.focus.focus());
    this.nameInputs[s.id] = input;
    return input;
  }

  editStatus(id, fn) { this.update((b) => { const s = b.statuses.find((x) => x.id === id); if (s) fn(s, b); }); }

  moveStatus(id, dir) {
    this.update((b) => {
      const i = b.statuses.findIndex((s) => s.id === id), j = i + dir;
      if (i < 0 || j < 0 || j >= b.statuses.length) return;
      [b.statuses[i], b.statuses[j]] = [b.statuses[j], b.statuses[i]];
    });
  }

  deleteStatus(id) {
    const b = this.b;
    if (b.statuses.length <= 1) return;
    const list = buildItems();
    const rest = b.statuses.filter((s) => s.id !== id);
    const to = b.landing !== id ? b.landing : rest[0].id;
    let next = JSON.parse(JSON.stringify(b));
    for (const cid of columnIds(b, list, id)) next = moveCard(next, list, cid, to, null);
    next.statuses = next.statuses.filter((s) => s.id !== id);
    delete next.order[id];
    if (next.landing === id) next.landing = to;
    this.save(next);
    this.nameInputs[id]?.release();
    delete this.nameInputs[id];
  }

  addStatus() {
    const b = this.b;
    if (b.statuses.length >= MAX_STATUSES) return;
    const s = { id: uid(), name: "New status", icon: "circle-dashed", color: COLORS[b.statuses.length % COLORS.length] };
    this.update((x) => { x.statuses.push(s); });
    const input = this.nameInput(s);
    input.set_selected_range({ start: 0, end: s.name.length });
    input.focus();
  }

  restoreDefaults() {
    const list = buildItems();
    let next = this.b;
    const keep = new Set(DEFAULT_STATUSES.map((s) => s.id));
    for (const s of next.statuses) if (!keep.has(s.id)) for (const cid of columnIds(next, list, s.id)) next = moveCard(next, list, cid, "progress", null);
    next = { ...next, statuses: DEFAULT_STATUSES.map((s) => ({ ...s })), landing: "progress" };
    this.save(next);
    this.closePanel();
    this.openPanel("settings");
  }

  // ----- drag and drop -----

  cardDown(e, id, from, cx) {
    if (this.renaming?.id === id) return;
    this.justDropped = false;
    this.menu = null;
    this.sel = id; // the keyboard carries on from the card you last touched
    const lp = e.local_position ?? { x: 12, y: 12 };
    const z = this.zoom();
    const w = Math.max(e.bounds?.width ?? 0, 260 * z);
    this.rects = { cards: {}, cols: {}, bodies: {}, pin: null, root: this.rects.root };
    this.press = { id, from, x: e.position.x, y: e.position.y, gx: Math.min(lp.x, w - 20), gy: lp.y, w };
    cx.notify(); // attaches the window-wide move/up observers
  }

  windowMove(e, cx) {
    this.rects.root = e.bounds ?? this.rects.root;
    if (!this.press) return;
    if (e.pressed_button !== "left") { this.cancelDrag(); cx.notify(); return; } // released outside the window
    if (!this.drag) {
      if (Math.hypot(e.position.x - this.press.x, e.position.y - this.press.y) < DRAG_START_PX) return;
      this.drag = { ...this.press };
      this.panel && this.closePanel();
    }
    this.drag.px = e.position.x;
    this.drag.py = e.position.y;
    this.target = this.hitTest(e.position);
    this.autoScroll(e.position);
    cx.notify();
  }

  windowUp(_e, cx) {
    const d = this.drag, t = this.target;
    this.press = null;
    if (!d) { cx.notify(); return; }
    this.drag = null;
    this.target = null;
    this.justDropped = true;
    cx.timer.after(250, (cx) => { this.justDropped = false; cx.notify(); });
    if (t?.zone === "pin") this.setPinned(d.id, true);
    else if (t?.zone === "col" && !this.isNoop(d, t)) {
      const ids = (this.visible[t.status] ?? []).filter((x) => x !== d.id);
      const before = t.index < ids.length ? ids[t.index] : this.afterLastVisible(t.status, ids);
      this.save(moveCard(this.b, buildItems(), d.id, t.status, before));
      this.flashCard(d.id, cx);
    }
    cx.notify();
  }

  // With a search active, "at the end of what you see" means right after the last visible card.
  afterLastVisible(status, ids) {
    if (!ids.length) return null;
    const full = columnIds(this.b, buildItems(), status).filter((x) => x !== this.drag?.id);
    const i = full.indexOf(ids[ids.length - 1]);
    return i >= 0 && i + 1 < full.length ? full[i + 1] : null;
  }

  isNoop(d, t) {
    if (t.status !== d.from) return false;
    const ids = this.visible[t.status] ?? [];
    return ids.indexOf(d.id) === t.index; // same slot in the list without the card
  }

  cancelDrag() { this.press = null; this.drag = null; this.target = null; }

  flashCard(id, cx) {
    this.flash = { id, on: true };
    cx.timer.after(40, (cx) => { if (this.flash?.id === id) { this.flash = { id, on: false }; cx.notify(); } });
    cx.timer.after(900, (cx) => { if (this.flash?.id === id) { this.flash = null; cx.notify(); } });
  }

  hitTest(p) {
    if (inside(this.rects.pin, p)) return { zone: "pin" };
    for (const [status, r] of Object.entries(this.rects.cols)) {
      if (!inside(r, p)) continue;
      const ids = (this.visible[status] ?? []).filter((x) => x !== this.drag.id);
      let index = ids.length;
      for (let i = 0; i < ids.length; i++) {
        const c = this.rects.cards[ids[i]];
        if (c && p.y < c.y + c.height / 2) { index = i; break; }
      }
      return { zone: "col", status, index };
    }
    return null;
  }

  autoScroll(p) {
    const t = this.target;
    if (t?.zone !== "col") return;
    const body = this.rects.bodies[t.status];
    const si = this.b.statuses.findIndex((s) => s.id === t.status);
    const ids = this.visible[t.status] ?? [];
    if (!body || si < 0 || !ids.length) return;
    const edge = 40 * this.zoom();
    if (p.y > body.y + body.height - edge) {
      const i = ids.findIndex((id) => { const r = this.rects.cards[id]; return r && r.y + r.height > body.y + body.height + 1; });
      if (i >= 0) this.scrolls[si].scroll_to_item(i);
    } else if (p.y < body.y + edge) {
      let i = -1;
      ids.forEach((id, k) => { const r = this.rects.cards[id]; if (r && r.y < body.y - 1) i = k; });
      if (i >= 0) this.scrolls[si].scroll_to_item(i);
    }
  }

  // ----- keyboard -----

  key(e, cx) {
    const k = e.keystroke;
    if (k === "escape") {
      if (this.drag || this.press) this.cancelDrag();
      else if (this.renaming) this.finishRename(false);
      else if (this.menu) this.menu = null;
      else if (this.panel) this.closePanel();
      else if (this.query) { this.search.set_value(""); this.query = ""; this.focus.focus(); }
      else this.dismiss();
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (this.renaming || this.panel === "settings") return;
    if (k === "cmd-f") { this.search.focus(); cx.stop_propagation(); return; }
    const m = e.modifiers ?? {};
    if (m.platform || m.control || m.alt) return;
    const key = String(e.key ?? "").toLowerCase();
    if (this.searchFocused) {
      // Down leaves the search box for the results; everything else is typing.
      if (key === "down") { this.focus.focus(); this.select(this.currentSel() ?? firstCard(this.grid)); cx.stop_propagation(); cx.notify(); }
      return;
    }
    if (this.handleKey(key, e.key_char, m.shift, cx) === false) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Returns false for keys the board doesn't use, so they keep going.
  handleKey(key, char, shift, cx) {
    const sel = this.currentSel();
    const dir = ARROWS[key];
    // Keys that move focus into an input wait a tick, so the key itself isn't typed into it.
    const later = (fn) => cx.timer.after(16, (cx) => { fn(cx); cx.notify(); });
    if (char === "?" || (shift && key === "/")) this.openPanel("keys");
    else if (dir && shift && sel) {
      if (dir === "left" || dir === "right") this.stepStatus(sel, dir === "left" ? -1 : 1, cx);
      else this.reorder(sel, dir);
    } else if (dir) this.arrow(dir);
    else if (shift && key === "c") this.expandAll();
    else if (shift) return false;
    else if (key === "enter" || key === "o") { if (sel) this.open(sel); }
    else if (key === "a") this.jumpAttention();
    else if (key === "/") later(() => this.search.focus());
    else if (/^[1-9]$/.test(key)) { const s = this.b.statuses[Number(key) - 1]; if (sel && s) this.sendTo(sel, s.id, cx); }
    else if (key === "r" || key === "f2") { if (sel) later((cx) => this.startRename(sel, cx)); }
    else if (key === "p") { if (sel) this.setPinned(sel, !this.b.cards[sel]?.pinned); }
    else if (key === "g") { if (sel) this.openPr(sel, cx); }
    else if (key === "n") { const st = sel ? statusOf(this.b, sel) : this.b.landing; later(() => this.newIn(st)); }
    else if (key === "c") this.collapseSelected();
    else return false;
    return true;
  }

  // G: the selected card's first pill (its branch's PR, else the latest one its agent mentioned).
  openPr(id, cx) {
    const it = this.byId?.get(id);
    const p = it ? this.prsOf(it)[0] : null;
    if (p) cx.open_url(p.pr?.url ?? `https://github.com/${p.repo}/pull/${p.n}`);
  }

  // ----- render pieces -----

  palette() {
    const t = theme();
    const bg = solid(t.background, "#101216");
    return {
      t, bg,
      panel: solid(t.popover, "#1f2228"),
      fg: t.foreground, muted: t.muted, dim: t.dim, border: t.border, hover: t.hover, selected: t.selected, accent: t.accent,
      col: "#ffffff07",
      field: "#ffffff0a",
    };
  }

  iconButton(c, id, icon, tip, action, on = false) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(on ? c.fg : c.muted).when(on, (el) => el.bg(c.selected))
      .hover((s) => s.bg(c.hover).text_color(c.fg)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); })
      .child(svg(ic(icon)).size(14));
  }

  // "3 need you": blocked or finished agents, across the board. Clicking (or A) jumps to the next.
  needsChip(c) {
    const n = this.queue.length;
    if (!n) return div();
    const blocked = urgency(this.agentsBy?.get(this.queue[0])) === 0;
    const tone = hex6(blocked ? c.t.blocked : c.t.done, blocked ? "#f85149" : "#56d364");
    return h_flex().id("needs-you").h(26).px(9).gap(6).flex_none().items_center().rounded(13).cursor_pointer()
      .bg(tone + "1f").border_1().border_color(tone + "55").hover((s) => s.bg(tone + "33"))
      .tooltip("Jump to the next tab that needs you (A)")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.jumpAttention(); this.focus.focus(); cx.notify(); })
      .child(div().size(6).flex_none().rounded(3).bg(tone))
      .child(div().text_size(11.5).font_medium().text_color(c.fg).child(`${n} need${n === 1 ? "s" : ""} you`));
  }

  header(c, total) {
    return h_flex().h(52).flex_none().px(16).gap(12).items_center()
      .child(h_flex().gap(8).items_center().flex_none()
        .child(svg(ic("board")).size(15).text_color(c.muted))
        .child(div().text_size(14).font_semibold().text_color(c.fg).child("Board"))
        .child(div().text_size(11.5).text_color(c.dim).child(`${total} ${this.b.perAgent ? "cards" : "tabs"}`)))
      .child(h_flex().w(300).h(30).px(10).gap(8).items_center().rounded(8).bg(c.field).border_1().border_color(this.searchFocused ? c.accent + "88" : "#00000000")
        .child(svg(ic("search")).size(13).text_color(c.dim))
        .child(Input.new(this.search).flex_1().h(28).text_size(12.5).text_color(c.fg).bg("#00000000").border_0())
        .when(Boolean(this.query), (el) => el.child(this.iconButton(c, "search-clear", "x", "Clear search", () => { this.search.set_value(""); this.query = ""; }))))
      .child(this.needsChip(c))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(c.dim).child("Drag or use the keyboard · ? for keys"))
      .child(this.iconButton(c, "keys", "keyboard", "Keyboard shortcuts (?)", () => this.openPanel("keys"), this.panel === "keys"))
      .child(this.iconButton(c, "filter", "filter", "Filter", () => this.openPanel("filter"), this.panel === "filter" || this.b.filter !== "all" || this.b.hideEmpty || this.b.perAgent))
      .child(this.iconButton(c, "settings", "settings", "Board settings", () => this.openPanel("settings"), this.panel === "settings"))
      .child(this.iconButton(c, "close", "x", "Close (Esc)", () => this.dismiss()));
  }

  pinStrip(c, pinned, byId) {
    const over = this.target?.zone === "pin";
    const dragging = Boolean(this.drag);
    return h_flex().id("pin-strip").mx(16).h(38).flex_none().px(12).gap(8).items_center().rounded(8)
      .bg(over ? c.accent + "1f" : c.col).border_1().border_color(over ? c.accent : (dragging ? c.accent + "55" : "#00000000"))
      .when(dragging, (el) => el.border_dashed())
      .when(Boolean(this.press), (el) => el.on_window_mouse_move((e) => { this.rects.pin = e.bounds; }))
      .child(svg(ic("pin")).size(13).text_color(over ? c.accent : c.muted))
      .child(div().text_size(12).font_medium().text_color(c.fg).child("Pinned"))
      .when(!pinned.length || dragging, (el) => el.child(div().text_size(12).text_color(over ? c.accent : c.dim).child(over ? "Release to pin" : "Drop here to pin without changing status.")))
      .when(pinned.length > 0 && !dragging, (el) => el.child(h_flex().flex_1().min_w(0).gap(6).overflow_hidden().children(pinned.map((sp) => this.pinChip(c, sp, byId)))));
  }

  pinChip(c, sp, byId) {
    const b = this.b;
    const st = b.statuses.find((s) => s.id === statusOf(b, sp.id));
    const name = b.cards[sp.id]?.alias ?? sp.name;
    return h_flex().id(`pin-${sp.id}`).h(26).pl(8).pr(4).gap(6).items_center().rounded(6).flex_none().max_w(220)
      .bg(sp.active ? c.selected : c.field).hover((s) => s.bg(c.hover)).cursor_pointer()
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.cardDown(e, sp.id, st?.id, cx); })
      .on_click((e, cx) => { if (e.click_count < 2) this.clickCard(e, sp.id, cx); })
      .child(svg(ic(st?.icon ?? "circle")).size(12).text_color(st?.color ?? c.dim))
      .child(div().min_w(0).truncate().text_size(12).text_color(c.fg).child(name))
      .child(h_flex().id(`unpin-${sp.id}`).size(18).items_center().justify_center().rounded(4).text_color(c.dim).hover((s) => s.bg(c.hover).text_color(c.fg)).tooltip("Unpin")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.setPinned(sp.id, false); })
        .child(svg(ic("x")).size(11)));
  }

  column(c, st, si, ids, byId, agentsBy, width) {
    const t = this.target;
    const over = t?.zone === "col" && t.status === st.id;
    const dragId = this.drag?.id;
    const others = ids.filter((x) => x !== dragId);
    const noop = over && this.drag && this.isNoop(this.drag, t);
    const lineBefore = over && !noop && t.index < others.length ? others[t.index] : null;
    const lineAfter = over && !noop && t.index >= others.length && others.length ? others[others.length - 1] : null;
    const tracking = Boolean(this.press);
    return this.slide(v_flex().id(`col-${st.id}`).w(width).flex_none().h_full().min_h(0).rounded(10).overflow_hidden())
      .bg(over ? st.color + "14" : c.col)
      .border_1().border_color(over ? st.color + "88" : c.border)
      .when(tracking, (el) => el.on_window_mouse_move((e) => { this.rects.cols[st.id] = e.bounds; }))
      .child(div().h(2).w_full().flex_none().bg(st.color).opacity(over ? 1 : 0.85))
      // The content keeps its final width while the column slides open, so it is uncovered, not reflowed.
      .child(v_flex().w(width - 2).flex_1().min_h(0)
      .child(h_flex().id(`head-${st.id}`).h(40).flex_none().pl(12).pr(6).gap(8).items_center().border_b(1).border_color(c.border)
        .on_click((e, cx) => { if (e.click_count === 2 && !this.drag) { this.setCollapsed(st.id, true); cx.notify(); } })
        .child(svg(ic(st.icon)).size(14).text_color(st.color))
        .child(div().min_w(0).truncate().text_size(12.5).font_semibold().text_color(c.fg).child(st.name || "Untitled"))
        .child(div().px(6).h(16).flex_none().flex().items_center().rounded(8).bg(c.field).text_size(10.5).text_color(c.muted).child(String(ids.length)))
        .child(div().flex_1())
        .child(this.iconButton(c, `fold-${st.id}`, "fold", `Collapse ${st.name || "column"} (C)`, () => this.setCollapsed(st.id, true)))
        .child(this.iconButton(c, `add-${st.id}`, "plus", `New tab in ${st.name}`, () => this.newIn(st.id))))
      .child(v_flex().id(`body-${st.id}`).flex_1().min_h(0).p(6).gap(4).overflow_y_scrollbar().track_scroll(this.scrolls[si])
        .when(tracking, (el) => el.on_window_mouse_move((e) => { this.rects.bodies[st.id] = e.bounds; }))
        .when(!ids.length, (el) => el.child(v_flex().h(76).flex_none().items_center().justify_center().gap(4).rounded(8).border_1().border_dashed()
          .border_color(over ? st.color : c.border).bg(over ? st.color + "10" : "#00000000")
          .text_size(11.5).text_color(over ? st.color : c.dim)
          .child(over ? "Release to move here" : (this.query ? "No matches" : "Empty"))))
        .when(ids.length > 0 && others.length === 0 && over, (el) => el.child(div().h(2).mx(4).rounded(1).bg(st.color)))
        .children(ids.map((id) => this.card(c, byId.get(id), st, agentsBy.get(id) ?? [], id === lineBefore ? "top" : (id === lineAfter ? "bottom" : null))))
        .child(div().h(24).flex_none())));
  }

  // A folded column: a thin rail with its icon, count and a needs-you dot; its name is in the tooltip.
  // It is still a drop target (cards land at its end); clicking it opens it again.
  rail(c, st, ids, agentsBy) {
    const t = this.target;
    const over = t?.zone === "col" && t.status === st.id;
    const tracking = Boolean(this.press);
    const u = ids.reduce((best, id) => { const x = urgency(agentsBy.get(id)); return x != null && (best == null || x < best) ? x : best; }, null);
    const working = u == null && ids.some((id) => (agentsBy.get(id) ?? []).some((a) => a.status === "working"));
    // Same id as the open column, so collapsing slides one element's width down to the rail's.
    return this.slide(v_flex().id(`col-${st.id}`).w(RAIL_W).flex_none().h_full().min_h(0).rounded(10).overflow_hidden())
      .bg(over ? st.color + "14" : c.col)
      .border_1().border_color(over ? st.color + "88" : c.border)
      .when(!this.drag, (el) => el.cursor_pointer().hover((s) => s.bg(c.hover))
        .tooltip(`${st.name || "Untitled"} · ${ids.length} — click to expand`))
      .when(tracking, (el) => el.on_window_mouse_move((e) => { this.rects.cols[st.id] = e.bounds; }))
      .on_click((_e, cx) => { if (this.drag || this.justDropped) return; this.setCollapsed(st.id, false); cx.notify(); })
      .child(div().h(2).w_full().flex_none().bg(st.color).opacity(over ? 1 : 0.85))
      // Pinned to the rail's width, so the marks stay put while the column narrows around them.
      .child(v_flex().w(RAIL_W - 2).flex_1().min_h(0).items_center()
        .child(v_flex().pt(10).gap(8).items_center().flex_none()
          .child(svg(ic("unfold")).size(12).text_color(c.dim))
          .child(svg(ic(st.icon)).size(14).text_color(st.color))
          .child(div().px(5).h(16).flex().items_center().rounded(8).bg(c.field).text_size(10.5).text_color(c.muted).child(String(ids.length)))
          .when(u != null, (el) => el.child(div().size(7).rounded(4).bg(u === 0 ? c.t.blocked : c.t.done)))
          .when(working, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(c.t.working).spin(900))))
        .when(over, (el) => el.child(div().flex_1()).child(div().pb(12).text_size(10).text_color(st.color).child("Drop"))));
  }

  // Width changes slide, except right after the board is measured or the window resizes:
  // then columns snap to fit instead of trailing the window edge.
  slide(el) {
    return Date.now() - this.resizedAt < 350 ? el : el.transition("width", SLIDE);
  }

  leadIcon(c, sp) {
    const t = c.t;
    if (sp.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(t.working).spin(900);
    if (sp.status === "blocked") return svg(ic("circle-alert")).size(13).flex_none().text_color(t.blocked);
    if (sp.status === "done") return svg(ic("circle-check")).size(13).flex_none().text_color(t.done);
    if (sp.kind === "agent") return programIcon(sp.agent.program, 13, c.muted);
    return svg(ic(sp.branch ? "git-branch" : "folder")).size(13).flex_none().text_color(c.dim);
  }

  avatar(c, it) {
    const sp = it.space;
    return div().id(`mark-${it.id}`).flex_none().tooltip(`Space: ${sp.name}`).child(spaceMark(sp, c.t, 16));
  }

  cardBody(c, sp, st, list, { ghost = false } = {}) {
    const b = this.b;
    const spacesMany = this.spaceCount > 1;
    const card = b.cards[sp.id] ?? {};
    const alias = card.alias;
    const name = alias ?? sp.name;
    const renaming = !ghost && this.renaming?.id === sp.id;
    const hovered = !ghost && this.hover === sp.id && !this.drag;
    const changed = sp.changed;
    const sorted = [...list].sort((a, z) => (RANK[a.status] ?? 9) - (RANK[z.status] ?? 9));
    const open = !ghost && this.expanded[sp.id];
    const isAgent = sp.kind === "agent";
    // Under the name: its own name when renamed, then (for an agent) its tab, its space, its branch.
    const prog = isAgent ? sp.agent.program : null;
    const pills = this.prsOf(sp);
    const meta = [
      alias ? sp.name : null,
      isAgent && sp.tabName !== name && sp.tabName !== sp.name ? sp.tabName : null,
      spacesMany ? sp.space.name : null,
      sp.branch && sp.branch !== name ? sp.branch : null,
    ].filter(Boolean);
    return v_flex().gap(4)
      .child(h_flex().h(24).gap(8).items_center()
        .child(this.leadIcon(c, sp))
        .child(this.avatar(c, sp))
        .when(renaming, (el) => el.child(Input.new(this.renaming.input).flex_1().h(24).px(6).rounded(5).bg(c.bg).border_1().border_color(c.accent).text_size(12.8).text_color(c.fg)))
        .when(!renaming, (el) => el.child(div().id(`title-${sp.id}`).flex_1().min_w(0).truncate().text_size(12.8).text_color(sp.status === "idle" && !sp.active ? c.muted : c.fg)
          .when(Boolean(alias), (x) => x.font_medium())
          .child(name)))
        .when(Boolean(card.pinned) && !renaming, (el) => el.child(svg(ic("pin")).size(11).flex_none().text_color(c.dim)))
        .when(sp.active && !renaming, (el) => el.child(div().size(6).flex_none().rounded(3).bg(c.accent)))
        .when(hovered && !renaming, (el) => el.child(h_flex().id(`rename-${sp.id}`).size(20).flex_none().items_center().justify_center().rounded(5).text_color(c.dim)
          .hover((s) => s.bg(c.hover).text_color(c.fg)).tooltip("Rename on board only")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.startRename(sp.id, cx); })
          .child(svg(ic("pencil")).size(11))))
        .when(!hovered && !renaming, (el) => el.child(div().flex_none().text_size(10.5).text_color(c.dim).child(ago(changed)))))
      .when(meta.length > 0, (el) => el.child(h_flex().pl(isAgent ? 28 : 45).gap(6).items_center().text_size(10.8).text_color(c.dim)
        .when(isAgent, (x) => x.child(div().id(`prog-${sp.id}`).w(11).flex_none().tooltip(prog?.name ?? "Agent").child(programIcon(prog, 11, c.dim))))
        .children(meta.flatMap((m, i) => {
          const last = i === meta.length - 1;
          const seg = div().truncate().child(m);
          return [...(i ? ["·"] : []), last ? seg.min_w(0) : seg.flex_none().max_w(140)];
        }))))
      .when(pills.length > 0, (el) => el.child(this.prRow(c, sp, pills, ghost)))
      .when(!isAgent && list.length > 0, (el) => el.child(this.agentStrip(c, sp, sorted, open, ghost)))
      .when(open && !isAgent, (el) => el.child(v_flex().pl(24).gap(1).children(sorted.map((a) => this.agentRow(c, a)))));
  }

  // A card's pull requests: its branch's PR, then the ones its agents talked about (prs.js).
  prsOf(sp) {
    return cardPrs({ folder: sp.folder, branch: sp.branch, agents: sp.agents.map((a) => a.address) }, this.prStore);
  }

  // Up to four pills, lined up with the card's name; the rest are counted.
  prRow(c, sp, pills, ghost) {
    const shown = pills.slice(0, 4), rest = pills.slice(4);
    return h_flex().pl(45).gap(4).flex_wrap().items_center()
      .children(shown.map((p) => this.prPill(c, sp, p, ghost)))
      .when(rest.length > 0, (el) => el.child(div().id(`prs-more-${sp.id}`).h(20).px(2).flex().items_center().text_size(10.5).text_color(c.dim)
        .tooltip(`Also mentioned: ${rest.map((p) => `#${p.n}`).join(", ")}`)
        .child(`+${rest.length}`)));
  }

  // A PR pill in two parts. Left, on the card's own surface: where it comes from, a branch for
  // the branch's PR and a speech bubble for one the agent talked about (both when it is both).
  // Right, in the PR's state color: its state icon, number and checks. Click opens it on GitHub.
  prPill(c, sp, p, ghost) {
    const t = c.t, pr = p.pr;
    const state = pr?.state ?? null;
    const tone = state ? hex6({ open: t.ansi2, draft: t.dim, merged: t.ansi5, closed: t.ansi1 }[state], "#8b949e") : hex6(c.muted, "#8b949e");
    const own = this.prStore?.folders?.[sp.folder];
    const num = p.repo && own && p.repo !== own ? `${p.repo.split("/")[1]}#${p.n}` : `#${p.n}`;
    const from = p.branch && p.chat ? `The PR for ${sp.branch}, also mentioned in the chat`
      : p.branch ? `The PR for ${sp.branch}` : "Mentioned in the agent's chat";
    const facts = pr ? [STATE_WORD[state], pr.review, pr.checks ? `checks ${CHECK_WORD[pr.checks]}` : null].filter(Boolean).join(", ") : null;
    const tip = `${from}\n${p.repo}#${p.n}${pr?.title ? ` ${pr.title}` : ""}\n${facts ?? this.prStore?.errors?.[p.key] ?? this.prStore?.errors?.[p.repo] ?? "Details are on their way"}`;
    const url = pr?.url ?? `https://github.com/${p.repo}/pull/${p.n}`;
    return h_flex().id(`pr-${sp.id}-${p.key}`).h(20).flex_none().rounded(6).overflow_hidden()
      .border_1().border_color(tone + "44")
      .when(!ghost, (el) => el.cursor_pointer().tooltip(tip).hover((s) => s.border_color(tone + "aa"))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); cx.open_url(url); }))
      .child(h_flex().h_full().px(5).gap(3).items_center().bg(c.field).text_color(c.muted)
        .when(p.branch, (el) => el.child(svg(ic("git-branch")).size(11)))
        .when(p.chat, (el) => el.child(svg(ic("message-circle")).size(p.branch ? 10 : 11))))
      .child(h_flex().h_full().px(6).gap(4).items_center().bg(tone + "1c").text_color(tone).text_size(11).font_medium()
        .when(Boolean(state), (el) => el.child(svg(ic(`pr-${state}`)).size(12)))
        .child(num)
        .when(Boolean(pr?.checks), (el) => el.child(div().size(6).rounded(3).bg({ pass: t.ansi2, fail: t.ansi1, pending: t.ansi3 }[pr.checks]))));
  }

  agentStrip(c, sp, sorted, open, ghost) {
    const t = c.t;
    const top = sorted[0];
    const tone = t[top.status] ?? c.dim;
    const shown = sorted.slice(0, 4);
    return h_flex().id(`strip-${sp.id}`).ml(21).h(24).px(6).gap(5).items_center().rounded(6).bg(c.field).border_1().border_color(open ? c.border : "#00000000")
      .when(!ghost, (el) => el.cursor_pointer().hover((s) => s.bg(c.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.expanded[sp.id] = !open; cx.notify(); }))
      .child(top.status === "working"
        ? svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(tone).spin(900)
        : svg(ic(top.status === "blocked" ? "circle-alert" : "circle-check")).size(11).flex_none().text_color(tone))
      .child(h_flex().gap(3).items_center().children(shown.map((a) => programIcon(a.program, 12, c.muted))))
      .when(sorted.length > shown.length, (el) => el.child(div().text_size(10.5).text_color(c.dim).child(`+${sorted.length - shown.length}`)))
      .child(div().flex_1())
      .when(sorted.some((a) => a.status === "blocked"), (el) => el.child(div().text_size(10.5).text_color(t.blocked).child("needs you")))
      .child(svg(ic("chevron-right")).size(11).text_color(c.dim).when(open, (x) => x.opacity(0.5)));
  }

  agentRow(c, a) {
    const t = c.t;
    return h_flex().id(`agent-${a.address}`).h(22).px(6).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(c.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); run("agent.focus", { terminal: a.address }); this.dismiss(); })
      .child(div().size(6).flex_none().rounded(3).bg(t[a.status] ?? c.dim))
      .child(programIcon(a.program, 12, c.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(c.muted).child(a.pane_name || a.title || a.program?.name || a.address))
      .child(div().flex_none().text_size(10.5).text_color(c.dim).child(a.status));
  }

  card(c, sp, st, list, line) {
    if (!sp) return div();
    const isSource = this.drag?.id === sp.id;
    const flash = this.flash?.id === sp.id;
    const renaming = this.renaming?.id === sp.id;
    return div().id(`card-${sp.id}`).relative().flex_none().px(8).py(7).rounded(8)
      .border_1()
      .when(!isSource, (el) => el.border_color(sp.active ? c.border : "#00000000").bg(sp.active ? c.selected : "#00000000")
        .when(!this.drag, (x) => x.hover((s) => s.bg(c.hover)).cursor_pointer()))
      .when(isSource, (el) => el.border_dashed().border_color(st.color + "aa").bg(st.color + "0d").opacity(0.45))
      .when(!isSource && this.kbd && this.sel === sp.id, (el) => el.border_color(c.accent).bg(sp.active ? c.selected : c.hover))
      .when(Boolean(this.press), (el) => el.on_window_mouse_move((e) => { this.rects.cards[sp.id] = e.bounds; }))
      .on_hover((h, cx) => { const next = h ? sp.id : (this.hover === sp.id ? null : this.hover); if (next !== this.hover) { this.hover = next; cx.notify(); } })
      .when(!renaming, (el) => el
        .on_mouse_down("left", (e, cx) => {
          if (e.click_count === 2) { this.cancelDrag(); this.startRename(sp.id, cx); return; }
          this.cardDown(e, sp.id, st.id, cx);
        })
        .on_click((e, cx) => this.clickCard(e, sp.id, cx))
        .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.openMenu(e, sp.id); cx.notify(); }))
      .child(this.cardBody(c, sp, st, list))
      .when(flash, (el) => el.child(div().absolute().top(0).left(0).right(0).bottom(0).rounded(8).border_1().border_color(st.color).bg(st.color + "22")
        .opacity(this.flash?.on ? 1 : 0).transition("opacity", { duration: 800, easing: "ease-out" })))
      .when(line === "top", (el) => el.child(this.dropLine(st, "top")))
      .when(line === "bottom", (el) => el.child(this.dropLine(st, "bottom")));
  }

  dropLine(st, edge) {
    const l = h_flex().absolute().left(-2).right(-2).h(2).items_center().rounded(1).bg(st.color)
      .child(div().absolute().left(-3).size(8).rounded(4).bg(st.color));
    return edge === "top" ? l.top(-4) : l.bottom(-4);
  }

  ghost(c, byId, agentsBy) {
    const d = this.drag;
    const sp = byId.get(d.id);
    const root = this.rects.root;
    if (!sp || !root || d.px == null) return div();
    const z = this.zoom();
    const st = this.b.statuses.find((s) => s.id === (this.target?.zone === "col" ? this.target.status : d.from)) ?? this.b.statuses[0];
    const x = (d.px - root.x - d.gx) / z, y = (d.py - root.y - d.gy) / z;
    return div().absolute().left(x).top(y).w(d.w / z).px(8).py(7).rounded(8)
      .bg(c.panel).border_1().border_color(st.color).shadow_xl().opacity(0.96)
      .child(this.cardBody(c, sp, st, agentsBy.get(sp.id) ?? [], { ghost: true }))
      .when(this.target == null, (el) => el.opacity(0.7));
  }

  openMenu(e, id) {
    const root = this.rects.root;
    const z = this.zoom();
    const x = root ? (e.position.x - root.x) / z : 200;
    const y = root ? (e.position.y - root.y) / z : 200;
    this.panel && this.closePanel();
    this.menu = { id, x, y };
  }

  contextMenu(c) {
    const m = this.menu;
    const sp = buildItems().find((s) => s.id === m.id);
    if (!sp) return div();
    const b = this.b;
    const card = b.cards[sp.id] ?? {};
    const cur = statusOf(b, sp.id);
    const W = 230;
    const H = 36 + 30 * (3 + (card.alias ? 1 : 0) + b.statuses.length) + 24;
    const x = Math.min(m.x, this.size.width - W - 8), y = Math.min(m.y, this.size.height - H - 8);
    const item = (id, icon, label, action, opts = {}) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .text_size(12.5).text_color(opts.danger ? c.t.blocked : c.fg).hover((s) => s.bg(c.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { this.menu = null; action(cx); cx.notify(); })
      .child(svg(ic(icon)).size(13).text_color(opts.color ?? c.muted))
      .child(div().flex_1().child(label))
      .when(Boolean(opts.hint), (el) => el.child(div().text_size(11).text_color(c.dim).child(opts.hint)))
      .when(Boolean(opts.check), (el) => el.child(svg(ic("check")).size(12).text_color(c.accent)));
    return v_flex().id("ctx").absolute().left(Math.max(8, x)).top(Math.max(8, y)).w(W).p(5).gap(1).rounded(10)
      .bg(c.panel).border_1().border_color(c.border).shadow_xl()
      .on_mouse_down_out((_e, cx) => { this.menu = null; cx.notify(); })
      .child(item("m-open", "open", sp.kind === "agent" ? "Open agent" : "Open tab", () => this.open(sp.id), { hint: "↵" }))
      .child(item("m-rename", "pencil", "Rename on board", (cx) => this.startRename(sp.id, cx), { hint: "R" }))
      .when(Boolean(card.alias), (el) => el.child(item("m-reset", "reset", `Use “${sp.name}”`, () => this.update((x) => { const k = { ...(x.cards[sp.id] ?? {}) }; delete k.alias; delete k.aliasOwner; x.cards[sp.id] = k; }))))
      .child(item("m-pin", card.pinned ? "pin-off" : "pin", card.pinned ? "Unpin" : "Pin", () => this.setPinned(sp.id, !card.pinned), { hint: "P" }))
      .child(div().h(1).my(4).bg(c.border))
      .child(div().px(8).pb(2).text_size(10.5).text_color(c.dim).child("Move to"))
      .children(b.statuses.map((s, i) => item(`m-to-${s.id}`, s.icon, s.name || "Untitled", (cx) => {
        if (s.id !== cur) { this.save(moveCard(this.b, buildItems(), sp.id, s.id, null)); this.flashCard(sp.id, cx); }
      }, { color: s.color, check: s.id === cur, hint: s.id !== cur && i < 9 ? String(i + 1) : null })));
  }

  filterPanel(c) {
    const b = this.b;
    const opt = (id, label, sub) => h_flex().id(`f-${id}`).h(40).px(10).gap(10).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(c.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => this.update((x) => { x.filter = id; }))
      .child(div().size(14).flex_none().rounded(7).border_1().border_color(b.filter === id ? c.accent : c.t.input)
        .when(b.filter === id, (el) => el.flex().items_center().justify_center().child(div().size(6).rounded(3).bg(c.accent))))
      .child(v_flex().child(div().text_size(12.5).text_color(c.fg).child(label)).child(div().text_size(11).text_color(c.dim).child(sub)));
    return v_flex().id("filter-panel").absolute().top(48).right(52).w(300).p(8).gap(2).rounded(12)
      .bg(c.panel).border_1().border_color(c.border).shadow_xl()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().px(10).py(6).text_size(11).font_semibold().text_color(c.dim).child("Show"))
      .child(opt("all", "All tabs", "Every tab in every space"))
      .child(opt("agents", "With agents", "Tabs running at least one agent"))
      .child(opt("attention", "Needs you", "Blocked or finished while you were away"))
      .child(div().h(1).my(6).bg(c.border))
      .child(this.toggleRow(c, "per-agent", "A card per agent", b.perAgent, () => this.setPerAgent(!b.perAgent),
        "Move a tab's agents to different columns"))
      .child(this.toggleRow(c, "hide-empty", "Hide empty columns", b.hideEmpty, () => this.update((x) => { x.hideEmpty = !x.hideEmpty; })));
  }

  // The selection and any open agent lists belong to the old cards, so they start over.
  setPerAgent(on) {
    this.update((x) => { x.perAgent = on; });
    this.sel = null;
    this.expanded = {};
  }

  keysPanel(c) {
    const kbd = (k) => h_flex().w(92).flex_none().child(div().h(20).px(6).flex().items_center().rounded(5)
      .bg(c.field).border_1().border_color(c.border).text_size(11).text_color(c.fg).child(k));
    return v_flex().id("keys-panel").absolute().top(48).right(118).w(380).p(14).gap(12).rounded(12)
      .bg(c.panel).border_1().border_color(c.border).shadow_xl()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().text_size(13).font_semibold().text_color(c.fg).child("Keyboard shortcuts"))
      .children(SHORTCUTS.map(([title, rows]) => v_flex().gap(4)
        .child(div().text_size(11).font_semibold().text_color(c.dim).child(title))
        .children(rows.map(([k, label]) => h_flex().gap(10).items_center()
          .child(kbd(k))
          .child(div().flex_1().min_w(0).text_size(12).text_color(c.muted).child(label))))));
  }

  toggleRow(c, id, label, on, action, hint) {
    // Grows with its text (a hint may wrap), so the hover background always covers it.
    return h_flex().id(id).min_h(34).py(hint ? 7 : 0).flex_none().px(10).gap(10).items_center().rounded(8).cursor_pointer().hover((s) => s.bg(c.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { action(); cx.notify(); })
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12.5).text_color(c.fg).child(label))
        .when(Boolean(hint), (el) => el.child(div().pt(1).text_size(11).text_color(c.dim).child(hint))))
      .child(div().w(30).h(18).flex_none().rounded(9).relative().bg(on ? c.accent : c.t.input)
        .child(div().absolute().top(2).left(on ? 14 : 2).size(14).rounded(7).bg(on ? c.t.accent_foreground : c.muted).transition("left", 140)));
  }

  settingsPanel(c) {
    const b = this.b;
    const n = b.statuses.length;
    const small = (id, icon, tip, action, enabled = true, danger = false) => h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(6)
      .text_color(enabled ? (danger ? c.muted : c.muted) : c.dim).opacity(enabled ? 1 : 0.35)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(c.hover).text_color(danger ? c.t.blocked : c.fg)).tooltip(tip)
        .on_click((_e, cx) => { action(); cx.notify(); }))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(svg(ic(icon)).size(13));
    const row = (s, i) => {
      const input = this.nameInputs[s.id];
      return h_flex().id(`st-${s.id}`).h(44).px(8).gap(6).items_center().rounded(8).border_1().border_color(c.border).bg("#ffffff05")
        .child(h_flex().id(`st-icon-${s.id}`).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((x) => x.bg(c.hover)).tooltip("Change icon")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => this.editStatus(s.id, (x) => { x.icon = ICONS[(ICONS.indexOf(x.icon) + 1) % ICONS.length]; }))
          .child(svg(ic(s.icon)).size(14).text_color(s.color)))
        .child(input ? Input.new(input).flex_1().h(30).px(8).rounded(7).bg(c.bg).border_1().border_color(c.t.input).text_size(12.5).text_color(c.fg) : div().flex_1().child(s.name))
        .child(h_flex().id(`st-color-${s.id}`).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .hover((x) => x.bg(c.hover)).tooltip("Change color")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => this.editStatus(s.id, (x) => { x.color = COLORS[(COLORS.indexOf(x.color) + 1) % COLORS.length]; }))
          .child(div().size(14).rounded(7).bg(s.color).border_1().border_color("#ffffff33")))
        .child(small(`st-up-${s.id}`, "arrow-left", "Move left", () => this.moveStatus(s.id, -1), i > 0))
        .child(small(`st-down-${s.id}`, "arrow-right", "Move right", () => this.moveStatus(s.id, 1), i < n - 1))
        .child(small(`st-del-${s.id}`, "trash", `Delete (cards move to ${b.statuses.find((x) => x.id === (b.landing !== s.id ? b.landing : b.statuses.find((y) => y.id !== s.id)?.id))?.name ?? "another status"})`, () => this.deleteStatus(s.id), n > 1, true));
    };
    return div().id("settings-wrap").absolute().top(48).right(16).w(380).rounded(12).overflow_hidden()
      .bg(c.panel).border_1().border_color(c.border).shadow_xl()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(v_flex().id("settings-panel").w_full().max_h(this.size.height - 70).p(12).gap(8).overflow_y_scrollbar()
      .child(v_flex().gap(3).px(2)
        .child(div().text_size(13).font_semibold().text_color(c.fg).child("Board settings"))
        .child(div().text_size(11.5).text_color(c.dim).child("Statuses and names here live only on the board. Spaces, tabs and panes keep their own names.")))
      .child(div().pt(4).px(2).text_size(11).font_semibold().text_color(c.dim).child("New tabs land in"))
      .child(h_flex().flex_wrap().gap(6).px(2).children(b.statuses.map((s) => h_flex().id(`land-${s.id}`).h(26).px(8).gap(6).items_center().rounded(13).cursor_pointer()
        .border_1().border_color(b.landing === s.id ? s.color : c.border).bg(b.landing === s.id ? s.color + "1f" : "#00000000")
        .hover((x) => x.bg(c.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => this.update((x) => { x.landing = s.id; }))
        .child(svg(ic(s.icon)).size(12).text_color(s.color))
        .child(div().text_size(12).text_color(c.fg).child(s.name || "Untitled")))))
      .child(div().pt(6).px(2).text_size(11).font_semibold().text_color(c.dim).child("Statuses"))
      .children(b.statuses.map(row))
      .child(h_flex().pt(2).items_center()
        .child(h_flex().id("st-add").h(30).px(8).gap(6).items_center().rounded(7).text_size(12.5)
          .text_color(n >= MAX_STATUSES ? c.dim : c.fg)
          .when(n < MAX_STATUSES, (el) => el.cursor_pointer().hover((x) => x.bg(c.hover)).on_click((_e, cx) => { this.addStatus(); cx.notify(); }))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(svg(ic("plus")).size(13)).child("Add status"))
        .child(div().flex_1())
        .child(h_flex().id("st-reset").h(30).px(8).gap(6).items_center().rounded(7).text_size(12).text_color(c.dim).cursor_pointer()
          .hover((x) => x.bg(c.hover).text_color(c.fg))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { this.restoreDefaults(); cx.notify(); })
          .child(svg(ic("reset")).size(12)).child("Restore defaults"))));
  }

  // New tabs and agents (and the tab "+" just made) get a status the first time the board sees them.
  adopt(b, list) {
    let changed = false;
    const next = JSON.parse(JSON.stringify(b));
    const placed = new Map();
    if (this.pending && Date.now() - this.pending.at > 120000) this.pending = null;
    for (const sp of list) {
      if (this.pending && !this.pending.known.has(sp.id)) {
        next.cards[sp.id] = { ...(next.cards[sp.id] ?? {}), status: this.pending.status };
        next.order[this.pending.status] = [...columnIds(next, list, this.pending.status).filter((x) => x !== sp.id), sp.id];
        this.pending = null;
        changed = true;
      } else if (!next.cards[sp.id]) {
        seedCard(next, sp, placed);
        changed = true;
      }
    }
    if (changed) this.save(next);
    return changed ? loadBoard(next) : b;
  }

  matches(sp, b, list) {
    if (b.filter === "agents" && !list.length) return false;
    if (b.filter === "attention" && !list.some((a) => a.status === "blocked" || a.status === "done")) return false;
    const q = this.query.trim().toLowerCase();
    if (!q) return true;
    const hay = [b.cards[sp.id]?.alias, sp.name, sp.tabName, sp.branch, sp.cwd, sp.space.name, sp.space.machine, ...sp.agents.map((a) => a.program?.name), ...this.prsOf(sp).map((p) => `#${p.n} ${p.pr?.title ?? ""}`)].filter(Boolean).join(" ").toLowerCase();
    return q.split(/\s+/).every((w) => hay.includes(w));
  }

  // Scrolls the keyboard selection into view, across and down. Requests are consumed after layout.
  revealCard(id, shownCols) {
    this.reveal = null;
    const k = shownCols.findIndex((x) => !x.folded && x.ids.includes(id));
    if (k < 0) return;
    const { si, ids } = shownCols[k];
    this.scrolls[si]?.scroll_to_item(ids.indexOf(id));
    this.colScroll.scroll_to_item(k);
  }

  render() {
    if (this.watcher) return div().w(0).h(0);
    const c = this.palette();
    this.prStore = shared(PRS_KEY);
    const list = buildItems();
    this.spaceCount = spaces().length;
    const b = checking() ? this.b : this.adopt(this.b, list);
    const byId = new Map(list.map((sp) => [sp.id, sp]));
    const agentsBy = new Map(list.map((it) => [it.id, it.agents]));

    this.visible = {};
    const cols = b.statuses.map((st, si) => {
      const ids = columnIds(b, list, st.id).filter((id) => this.matches(byId.get(id), b, agentsBy.get(id) ?? []));
      this.visible[st.id] = ids;
      return { st, si, ids, folded: b.collapsed.includes(st.id) };
    });
    const shownCols = b.hideEmpty && !this.drag ? cols.filter((x) => x.ids.length) : cols;
    const openCols = shownCols.filter((x) => !x.folded);
    this.byId = byId;
    this.agentsBy = agentsBy;
    this.grid = openCols.map((x) => ({ status: x.st.id, ids: x.ids }));
    this.order = shownCols.flatMap((x) => x.ids);
    this.queue = attentionQueue(this.order, agentsBy);
    if (this.reveal) this.revealCard(this.reveal, shownCols);
    const pinned = list.filter((sp) => b.cards[sp.id]?.pinned && this.matches(sp, b, agentsBy.get(sp.id) ?? []));
    const gap = 12, pad = 16;
    const avail = this.size.width - pad * 2 - gap * Math.max(0, shownCols.length - 1) - RAIL_W * (shownCols.length - openCols.length);
    const width = Math.max(250, Math.floor(avail / Math.max(1, openCols.length)));

    return v_flex().id("board-root").track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .relative().size_full().rounded(14).overflow_hidden()
      .bg(c.bg).border_1().border_color(c.border).text_color(c.fg)
      .when(Boolean(this.drag), (el) => el.cursor_grabbing())
      .on_size_change((size, cx) => {
        const z = this.zoom();
        const next = { width: size.width / z, height: size.height / z };
        if (next.width === this.size.width && next.height === this.size.height) return;
        this.size = next;
        this.resizedAt = Date.now();
        cx.timer.after(400, (cx) => cx.notify()); // turn the slide back on once the size settles
        cx.notify();
      })
      .on_mouse_move((e) => { if (e.bounds) this.rects.root = e.bounds; })
      .when(Boolean(this.press), (el) => el
        .on_window_mouse_move((e, cx) => this.windowMove(e, cx))
        .on_window_mouse_up("left", (e, cx) => this.windowUp(e, cx)))
      .on_mouse_down("left", (_e, cx) => { if (this.panel || this.menu) { this.menu = null; this.panel && this.closePanel(); cx.notify(); } })
      .child(this.header(c, list.length))
      .child(v_flex().id("board-body").flex_1().min_h(0)
        .on_mouse_down("left", (_e, cx) => {
          cx.stop_propagation();
          if (this.panel || this.menu) { this.menu = null; this.panel && this.closePanel(); cx.notify(); }
        })
        .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
        .child(this.pinStrip(c, pinned, byId))
        // The columns are the scroll area's direct children, so the keyboard can scroll one into view.
        .child(h_flex().id("board-cols").flex_1().min_h(0).mt(12).px(pad).pb(pad).gap(gap).overflow_x_scrollbar().track_scroll(this.colScroll)
          .children(shownCols.map(({ st, si, ids, folded }) => folded
            ? this.rail(c, st, ids, agentsBy)
            : this.column(c, st, si, ids, byId, agentsBy, width)))))
      .when(Boolean(this.drag), (el) => el.child(this.ghost(c, byId, agentsBy)))
      .when(Boolean(this.menu), (el) => el.child(this.contextMenu(c)))
      .when(this.panel === "keys", (el) => el.child(this.keysPanel(c)))
      .when(this.panel === "filter", (el) => el.child(this.filterPanel(c)))
      .when(this.panel === "settings", (el) => el.child(this.settingsPanel(c)));
  }

}
