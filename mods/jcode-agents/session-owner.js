// Pure session-ownership tracking for agent board aliases and pane renames.
// A terminal pane outlives the agent sessions run inside it: quitting an agent
// or starting a new session (/new, /clear, /resume, or a different agent binary)
// must retire names bound to the previous session instead of carrying them over.

import { agentTitle, isExplicitUntitled, parseJcodeClient } from "./label.js";

export { parseJcodeClient };

/** Shared key: `{ [address]: { pid, app, client, titled, name } }` for owned pane names. */
export const NAME_OWNER_KEY = "agents.name-owner.v1";

const AGENT_PREFIX = "agent:";
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "-zsh", "-bash", "-fish"]);

function isPlainShell(term) {
  if (!term || term.state !== "live" || term.status) return false;
  const fg = term.foreground;
  if (!fg) return false;
  const argv0 = typeof fg.argv?.[0] === "string" ? fg.argv[0].split("/").pop() : "";
  const name = typeof fg.name === "string" ? fg.name : "";
  return SHELLS.has(argv0) || SHELLS.has(name);
}

function clientLabelOf(terminal) {
  const raw = terminal?.labels?.["jcode.client"];
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** Normalized identity of the agent session currently running in a terminal. */
export function sessionRun(agent, terminal, titled = Boolean(agentTitle(agent))) {
  const pid = typeof terminal?.foreground?.pid === "number" ? terminal.foreground.pid : null;
  const app = String(agent?.app || agent?.program?.key || "").trim().toLowerCase() || null;
  const client = clientLabelOf(terminal);
  return { pid, app, client, titled: Boolean(titled) };
}

function isImmediateReset(owner, agent, current) {
  if (!owner || typeof owner !== "object") return false;
  if (owner.app && current.app && owner.app !== current.app) return true;
  if (owner.client && current.client && owner.client !== current.client) return true;
  if (owner.titled && isExplicitUntitled(agent)) return true;
  return false;
}

function sameOwner(a, b) {
  if (!a || !b) return false;
  return a.pid === b.pid && a.app === b.app && a.client === b.client && Boolean(a.titled) === Boolean(b.titled);
}

/**
 * Reconciles board agent aliases (`board.cards["agent:<addr>"]`) and owned pane names
 * (`nameOwners[addr]`) against the currently running agents and terminals.
 *
 * Pure: returns the exact input `board` / `nameOwners` references when nothing changed.
 */
export function reviewSessionNames({ agents = [], terminals = [], panes = [], board = null, nameOwners = null }) {
  const agentByAddr = new Map(agents.map((a) => [a.address, a]));
  const termByAddr = new Map(terminals.map((t) => [t.address, t]));
  const paneByAddr = new Map(panes.filter((p) => p?.terminal).map((p) => [p.terminal, p]));

  const prevOwners = nameOwners && typeof nameOwners === "object" ? nameOwners : {};
  const cards = board && typeof board === "object" && board.cards && typeof board.cards === "object" ? board.cards : null;

  let nextBoard = board;
  let nextCards = null;
  const ensureCards = () => {
    if (!nextCards) {
      nextCards = { ...cards };
      nextBoard = { ...board, cards: nextCards };
    }
    return nextCards;
  };

  let nextOwners = nameOwners;
  let clonedOwners = null;
  const ensureOwners = () => {
    if (!clonedOwners) {
      clonedOwners = { ...prevOwners };
      nextOwners = clonedOwners;
    }
    return clonedOwners;
  };

  const clearPanes = [];
  const suspectMap = new Map(); // `${addr}:${pid}` -> suspect
  const addSuspect = ({ address, pane, pid, alias = null, paneName = null }) => {
    const key = `${address}:${pid}`;
    const existing = suspectMap.get(key);
    if (existing) {
      if (pane && !existing.pane) existing.pane = pane;
      if (alias) existing.alias = alias;
      if (paneName) existing.paneName = paneName;
      return;
    }
    suspectMap.set(key, { address, pane: pane ?? null, pid, alias, paneName });
  };

  // 1. Reconcile board agent card aliases ("agent:<addr>").
  if (cards) {
    for (const [cardId, card] of Object.entries(cards)) {
      if (!cardId.startsWith(AGENT_PREFIX)) continue;
      const alias = typeof card?.alias === "string" && card.alias.trim() ? card.alias.trim() : null;
      if (!alias) continue;
      const addr = cardId.slice(AGENT_PREFIX.length);
      const agent = agentByAddr.get(addr);
      const term = termByAddr.get(addr);
      const pane = agent?.pane ?? paneByAddr.get(addr)?.pane ?? null;
      const owner = card.aliasOwner && typeof card.aliasOwner === "object" ? card.aliasOwner : null;

      if (agent) {
        const current = sessionRun(agent, term);
        if (!owner) {
          if (current.pid != null || current.app || current.client) {
            ensureCards()[cardId] = { ...card, aliasOwner: current };
          }
          continue;
        }
        if (isImmediateReset(owner, agent, current)) {
          const { alias: _a, aliasOwner: _o, ...rest } = card;
          ensureCards()[cardId] = rest;
          continue;
        }
        if (typeof owner.pid === "number" && current.pid != null && current.pid !== owner.pid) {
          addSuspect({ address: addr, pane, pid: owner.pid, alias });
          continue;
        }
        // Same session: upgrade `titled` / fill missing metadata without touching the alias.
        const upgraded = {
          pid: owner.pid ?? current.pid,
          app: owner.app ?? current.app,
          client: owner.client ?? current.client,
          titled: Boolean(owner.titled || current.titled),
        };
        if (!sameOwner(owner, upgraded)) {
          ensureCards()[cardId] = { ...card, aliasOwner: upgraded };
        }
      } else if (terminals.length > 0 && (!term || term.state !== "live")) {
        // Terminal no longer live: retire leftover agent alias.
        const { alias: _a, aliasOwner: _o, ...rest } = card;
        ensureCards()[cardId] = rest;
      } else if (owner && typeof owner.pid === "number" && term) {
        // Terminal is alive as a non-agent (e.g. returned to shell): verify if the agent PID exited.
        const fgPid = typeof term.foreground?.pid === "number" ? term.foreground.pid : null;
        if (fgPid == null || fgPid !== owner.pid) {
          addSuspect({ address: addr, pane, pid: owner.pid, alias });
        }
      } else if (!owner && term && isPlainShell(term)) {
        // Legacy unowned agent alias on a terminal now sitting at a plain shell.
        const { alias: _a, aliasOwner: _o, ...rest } = card;
        ensureCards()[cardId] = rest;
      }
    }
  }

  // 2. Reconcile owned pane names (`pane.rename`).
  const checkedAddrs = new Set([...Object.keys(prevOwners), ...agents.map((a) => a.address)]);
  for (const addr of checkedAddrs) {
    const agent = agentByAddr.get(addr);
    const term = termByAddr.get(addr);
    const paneObj = paneByAddr.get(addr);
    const paneId = agent?.pane ?? paneObj?.pane ?? null;
    const paneName = agent?.pane_name ?? paneObj?.name ?? null;
    const owner = prevOwners[addr];

    // Prune gone terminals once terminals() has populated.
    if (owner && terminals.length > 0 && !term) {
      delete ensureOwners()[addr];
      continue;
    }

    if (agent) {
      if (!paneName) {
        if (owner) delete ensureOwners()[addr];
        continue;
      }
      const current = sessionRun(agent, term);
      if (!owner || owner.name !== paneName) {
        if (current.pid != null || current.app || current.client) {
          ensureOwners()[addr] = { ...current, name: paneName };
        }
        continue;
      }
      if (isImmediateReset(owner, agent, current)) {
        delete ensureOwners()[addr];
        if (paneId) clearPanes.push({ address: addr, pane: paneId, name: paneName });
        continue;
      }
      if (typeof owner.pid === "number" && current.pid != null && current.pid !== owner.pid) {
        addSuspect({ address: addr, pane: paneId, pid: owner.pid, paneName });
        continue;
      }
      const upgraded = {
        pid: owner.pid ?? current.pid,
        app: owner.app ?? current.app,
        client: owner.client ?? current.client,
        titled: Boolean(owner.titled || current.titled),
        name: paneName,
      };
      if (!sameOwner(owner, upgraded)) {
        ensureOwners()[addr] = upgraded;
      }
    } else if (owner) {
      if (paneObj && (!paneName || paneName !== owner.name)) {
        delete ensureOwners()[addr];
        continue;
      }
      if (paneObj && typeof owner.pid === "number" && term) {
        const fgPid = typeof term.foreground?.pid === "number" ? term.foreground.pid : null;
        if (fgPid == null || fgPid !== owner.pid) {
          addSuspect({ address: addr, pane: paneId, pid: owner.pid, paneName });
        }
      }
    }
  }

  return {
    board: nextBoard,
    nameOwners: nextOwners ?? prevOwners,
    clearPanes,
    suspects: [...suspectMap.values()],
  };
}

/**
 * Everything `reviewSessionNames` reacts to, as one string: equal strings mean a review would
 * change nothing, so the sidebar skips it. A title counts only as titled/untitled (a working
 * agent's title can tick every second). "" when there is nothing to review at all.
 */
export function namesSignature({ agents = [], terminals = [], board = null, nameOwners = null }) {
  const cards = board?.cards && typeof board.cards === "object"
    ? Object.entries(board.cards).filter(([id, card]) => id.startsWith(AGENT_PREFIX) && card?.alias)
    : [];
  const owners = nameOwners && typeof nameOwners === "object" ? nameOwners : {};
  if (!cards.length && !Object.keys(owners).length && !agents.some((a) => a.pane_name)) return "";
  return JSON.stringify([
    agents.map((a) => [a.address, a.pane ?? null, a.pane_name ?? null, a.app ?? null, a.program?.key ?? null, Boolean(agentTitle(a)), isExplicitUntitled(a)]),
    terminals.map((t) => [t.address, t.state, t.status ?? null, t.foreground?.pid ?? null, t.foreground?.name ?? null, t.foreground?.argv?.[0] ?? null, clientLabelOf(t)]),
    cards,
    owners,
  ]);
}

/**
 * Applies the confirmed death of `suspect.pid`, clearing only entries that still
 * belong to that dead PID (never clobbering a concurrent rename).
 */
export function applyDeadPid({ suspect, board = null, nameOwners = null, currentPaneName = null }) {
  const { address, pid, alias, paneName } = suspect;
  const cardId = `${AGENT_PREFIX}${address}`;

  let nextBoard = board;
  const card = board?.cards?.[cardId];
  if (alias && card?.alias === alias && card?.aliasOwner?.pid === pid) {
    const { alias: _a, aliasOwner: _o, ...rest } = card;
    nextBoard = { ...board, cards: { ...board.cards, [cardId]: rest } };
  }

  let nextOwners = nameOwners;
  let clearPane = false;
  const own = nameOwners?.[address];
  if (paneName && own?.pid === pid && own?.name === paneName) {
    const { [address]: _gone, ...rest } = nameOwners;
    nextOwners = rest;
    if (currentPaneName === paneName) clearPane = true;
  }

  return { board: nextBoard, nameOwners: nextOwners, clearPane };
}
