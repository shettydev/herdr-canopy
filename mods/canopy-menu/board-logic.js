// Pure board logic: no GPUI, no Herdr. Everything here takes plain data and returns plain data,
// so it runs (and is tested) under plain Node.

export const ICONS = ["circle", "circle-dashed", "circle-half", "circle-alert", "circle-dot", "circle-check", "circle-check-filled", "circle-x"];
export const COLORS = ["#8b949e", "#e3b341", "#6ca4f8", "#56d364", "#db61a2", "#f78166", "#a371f7", "#39c5cf", "#c9a26d"];
export const DEFAULT_STATUSES = [
  { id: "todo", name: "Todo", icon: "circle", color: "#8b949e" },
  { id: "progress", name: "In progress", icon: "circle-alert", color: "#e3b341" },
  { id: "review", name: "In review", icon: "circle-check", color: "#56d364" },
  { id: "done", name: "Done", icon: "circle-check-filled", color: "#c9a26d" },
];

// ---------- state ----------

export function loadBoard(raw) {
  const b = raw && typeof raw === "object" ? raw : {};
  const statuses = Array.isArray(b.statuses) && b.statuses.length
    ? b.statuses.filter((s) => s && s.id).map((s) => ({ id: String(s.id), name: String(s.name ?? ""), icon: ICONS.includes(s.icon) ? s.icon : "circle", color: s.color || COLORS[0] }))
    : DEFAULT_STATUSES.map((s) => ({ ...s }));
  const ids = new Set(statuses.map((s) => s.id));
  return {
    statuses,
    landing: ids.has(b.landing) ? b.landing : (ids.has("progress") ? "progress" : statuses[0].id),
    filter: ["all", "agents", "attention"].includes(b.filter) ? b.filter : "all",
    hideEmpty: Boolean(b.hideEmpty),
    perAgent: Boolean(b.perAgent),
    collapsed: Array.isArray(b.collapsed) ? [...new Set(b.collapsed.map(String))].filter((id) => ids.has(id)) : [],
    cards: b.cards && typeof b.cards === "object" ? b.cards : {},
    order: b.order && typeof b.order === "object" ? b.order : {},
  };
}

export function statusOf(b, id) {
  const s = b.cards[id]?.status;
  return b.statuses.some((x) => x.id === s) ? s : b.landing;
}

// ---------- a card per agent ----------
//
// With `perAgent` on, every agent is its own card, so agents in one tab can sit in different
// columns; tabs without agents stay tab cards. Agent cards live in the same `cards` map as tabs.

export const agentCardId = (address) => `agent:${address}`;

// Where a card the board hasn't seen yet starts: an agent card follows its tab's column,
// a tab card follows the first of its agents that has one, anything else lands in `landing`.
export function seedStatus(b, item) {
  const from = [item.parent, ...(item.children ?? [])].find((id) => id && b.cards[id]);
  return from ? statusOf(b, from) : b.landing;
}

// Gives a first-seen card its status and, when it came from a tab (or agent) card, the place right
// after it in that column's saved order, so a split tab's agents stay where the tab was, in order.
// Changes `b` in place (pass a working copy). `placed` remembers the last card put after each
// anchor during one pass.
export function seedCard(b, item, placed = new Map()) {
  const status = seedStatus(b, item);
  b.cards[item.id] = { ...(b.cards[item.id] ?? {}), status };
  const ord = b.order[status];
  const anchor = [item.parent, ...(item.children ?? [])].find((id) => id && ord?.includes(id));
  if (!anchor || ord.includes(item.id)) return b;
  const after = placed.get(anchor) ?? anchor;
  ord.splice(ord.indexOf(after) + 1, 0, item.id);
  placed.set(anchor, item.id);
  return b;
}

// Full (unfiltered) column order: saved order first, then cards it doesn't know, by space order.
export function columnIds(b, list, status) {
  const ord = b.order[status] ?? [];
  const pos = new Map(ord.map((id, i) => [id, i]));
  return list.filter((sp) => statusOf(b, sp.id) === status)
    .map((sp, i) => ({ id: sp.id, k: pos.has(sp.id) ? pos.get(sp.id) : 1e6 + i }))
    .sort((a, c) => a.k - c.k).map((x) => x.id);
}

// Moves `id` into `status`, before `beforeId` (null: at the end). Pure: returns the new board.
export function moveCard(b, list, id, status, beforeId) {
  const next = JSON.parse(JSON.stringify(b));
  const from = statusOf(next, id);
  const full = columnIds(next, list, status).filter((x) => x !== id);
  const at = beforeId ? full.indexOf(beforeId) : -1;
  full.splice(at < 0 ? full.length : at, 0, id);
  next.cards[id] = { ...(next.cards[id] ?? {}), status };
  next.order[status] = full;
  if (from !== status) next.order[from] = columnIds(next, list, from).filter((x) => x !== id);
  return next;
}

// Collapses or expands one column. Pure: returns the new board.
export function toggleCollapsed(b, status, on = !b.collapsed.includes(status)) {
  const rest = b.collapsed.filter((x) => x !== status);
  return { ...b, collapsed: on ? [...rest, status] : rest };
}

// ---------- keyboard selection ----------
//
// `grid` is what is on screen and selectable: the expanded columns, left to right,
// each with the ids it shows (after search and filter): [{ status, ids }].

export function locate(grid, id) {
  for (let c = 0; c < grid.length; c++) {
    const r = grid[c].ids.indexOf(id);
    if (r >= 0) return { c, r };
  }
  return null;
}

export function firstCard(grid) {
  return grid.find((g) => g.ids.length)?.ids[0] ?? null;
}

// The card an arrow key lands on. Left/right skip empty columns and keep the row when they can.
export function step(grid, id, dir) {
  const at = locate(grid, id);
  if (!at) return firstCard(grid);
  const { c, r } = at;
  const ids = grid[c].ids;
  if (dir === "up") return ids[Math.max(0, r - 1)];
  if (dir === "down") return ids[Math.min(ids.length - 1, r + 1)];
  const d = dir === "left" ? -1 : 1;
  for (let k = c + d; k >= 0 && k < grid.length; k += d) {
    const col = grid[k].ids;
    if (col.length) return col[Math.min(r, col.length - 1)];
  }
  return id;
}

// Who keeps the selection when `id` leaves its column: the card below it, else the one above.
export function neighbour(grid, id) {
  const at = locate(grid, id);
  if (!at) return null;
  const ids = grid[at.c].ids;
  return ids[at.r + 1] ?? ids[at.r - 1] ?? null;
}

// Where "move up/down one" puts `id` in its column, as a `beforeId` for moveCard.
// `visible` is what the column shows, `full` its whole order. Returns undefined when it can't move.
export function reorderTarget(visible, full, id, dir) {
  const i = visible.indexOf(id);
  if (i < 0) return undefined;
  if (dir === "up") return i > 0 ? visible[i - 1] : undefined;
  if (i >= visible.length - 1) return undefined;
  const rest = full.filter((x) => x !== id);
  const k = rest.indexOf(visible[i + 1]);
  return k >= 0 && k + 1 < rest.length ? rest[k + 1] : null;
}

// ---------- needs you ----------

const URGENCY = { blocked: 0, done: 1 };

// How urgently a card wants you: 0 an agent is blocked, 1 an agent finished, null nothing.
export function urgency(agentList) {
  let best = null;
  for (const a of agentList ?? []) {
    const u = URGENCY[a.status];
    if (u != null && (best == null || u < best)) best = u;
  }
  return best;
}

// Every card that needs you, blocked first, then in board order. `order` is the board order
// (left to right, top to bottom); `agentsBy` maps id -> agents.
export function attentionQueue(order, agentsBy) {
  return order
    .map((id, i) => ({ id, i, u: urgency(agentsBy.get(id)) }))
    .filter((x) => x.u != null)
    .sort((a, z) => a.u - z.u || a.i - z.i)
    .map((x) => x.id);
}

// The next card in the queue after `current` (wraps around); the first one when `current` isn't in it.
export function nextInQueue(queue, current) {
  if (!queue.length) return null;
  return queue[(queue.indexOf(current) + 1) % queue.length];
}
