// Which Workspace Board card a right-clicked pane belongs to, and moving it to another status.
// Pure: takes plain data (spaces(), panes(), agents(), the board state), no GPUI, no Herdr,
// so it runs (and is tested) under plain Node.
//
// Mods can't import across folders, so `board-logic.js` is a byte copy of mods/board/logic.js;
// tests/canopy-menu.test.js fails when they differ. After editing the board's logic.js, copy it over.

import { loadBoard, statusOf, moveCard, seedCard, seedStatus, agentCardId } from "./board-logic.js";

export { loadBoard };

// The board's cards, in the board's order (mods/board/main.js `buildItems`), with only what
// column order and seeding need: one per tab, or with `perAgent` one per agent in a tab that has any.
export function boardCards(spaceList, agentList, perAgent) {
  const out = [];
  for (const s of spaceList ?? []) {
    for (const tb of s.tabs ?? []) {
      const mine = (agentList ?? []).filter((a) => a.tab === tb.id);
      if (perAgent && mine.length) {
        for (const a of mine) out.push({ id: agentCardId(a.address), kind: "agent", parent: tb.id });
        continue;
      }
      out.push({ id: tb.id, kind: "tab", children: mine.map((a) => agentCardId(a.address)) });
    }
  }
  return out;
}

// The card for a pane menu's target ({pane, terminal}): the agent's own card in per-agent mode,
// else its tab's card. Null when the board has no card for it (a terminal outside any tab, or a
// plain shell beside agents while each agent is its own card).
export function cardFor(target, { spaces: spaceList, panes: paneList, agents: agentList, board }) {
  const b = loadBoard(board);
  const list = boardCards(spaceList, agentList, b.perAgent);
  const agent = target?.terminal ? (agentList ?? []).find((a) => a.address === target.terminal) : null;
  const tab = agent?.tab ?? (paneList ?? []).find((p) => p.pane === target?.pane)?.tab;
  if (!tab) return null;
  const ids = [b.perAgent && agent ? agentCardId(agent.address) : null, tab];
  const item = ids.map((id) => id && list.find((c) => c.id === id)).find(Boolean);
  if (!item) return null;
  // A card the board hasn't seen yet shows where the board will first put it.
  const status = b.cards[item.id] ? statusOf(b, item.id) : seedStatus(b, item);
  return { id: item.id, kind: item.kind, status, statuses: b.statuses, list, board: b };
}

// The board after moving `id` to the end of `status`. Cards the board hasn't seen yet are seeded
// first, as the board itself does when it opens, so they keep the places it would give them.
export function moveTo(board, list, id, status) {
  const b = loadBoard(board);
  if (!b.statuses.some((s) => s.id === status)) return b;
  const next = JSON.parse(JSON.stringify(b));
  const placed = new Map();
  for (const item of list) if (!next.cards[item.id]) seedCard(next, item, placed);
  return moveCard(next, list, id, status, null);
}
