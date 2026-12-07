import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  NAME_OWNER_KEY,
  sessionRun,
  parseJcodeClient,
  reviewSessionNames,
  applyDeadPid,
  namesSignature,
} from "../mods/jcode-agents/session-owner.js";

const opencode = { key: "opencode", name: "OpenCode", agent: true };
const claude = { key: "claude", name: "Claude Code", agent: true };
const jcode = { key: "jcode", name: "jcode", agent: true };

describe("session-owner helpers", () => {
  it("parses jcode.client labels into lowercase name and emoji", () => {
    assert.deepEqual(parseJcodeClient("Bonehound 🦴"), { name: "bonehound", emoji: "🦴" });
    assert.deepEqual(parseJcodeClient("Duckling 🐤"), { name: "duckling", emoji: "🐤" });
    assert.deepEqual(parseJcodeClient("Mizaru"), { name: "mizaru", emoji: null });
    assert.equal(parseJcodeClient(""), null);
    assert.equal(parseJcodeClient(null), null);
  });

  it("builds a normalized sessionRun snapshot from agent and terminal", () => {
    const a = { address: "t8j", app: "jcode", program: jcode, title: "🦴 jcode/station Bonehound" };
    const t = { address: "t8j", foreground: { pid: 4242 }, labels: { "jcode.client": "Bonehound 🦴" } };
    assert.deepEqual(sessionRun(a, t, true), {
      pid: 4242,
      app: "jcode",
      client: "Bonehound 🦴",
      titled: true,
    });
  });
});

describe("reviewSessionNames", () => {
  it("stamps ownership for a live agent with an unowned board alias and pane name", () => {
    const agents = [{ address: "t8j", pane: "p1", app: "opencode", program: opencode, title: "OC | LiveKit Review", pane_name: "PR #279" }];
    const terminals = [{ address: "t8j", state: "live", foreground: { pid: 1001 }, labels: {} }];
    const panes = [{ pane: "p1", terminal: "t8j", name: "PR #279" }];
    const board = { cards: { "agent:t8j": { status: "progress", alias: "LiveKit Review" } } };

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners: {} });

    assert.deepEqual(res.board.cards["agent:t8j"].aliasOwner, {
      pid: 1001,
      app: "opencode",
      client: null,
      titled: true,
    });
    assert.equal(res.board.cards["agent:t8j"].alias, "LiveKit Review");
    assert.deepEqual(res.nameOwners.t8j, {
      pid: 1001,
      app: "opencode",
      client: null,
      titled: true,
      name: "PR #279",
    });
    assert.deepEqual(res.clearPanes, []);
    assert.deepEqual(res.suspects, []);
  });

  it("immediately clears alias and pane name when a different agent app starts in the same pane", () => {
    const agents = [{ address: "t8j", pane: "p1", app: "jcode", program: jcode, title: "🙊 jcode/station Iwazaru", pane_name: "PR #279" }];
    const terminals = [{ address: "t8j", state: "live", foreground: { pid: 2002 }, labels: { "jcode.client": "Iwazaru 🙊" } }];
    const panes = [{ pane: "p1", terminal: "t8j", name: "PR #279" }];
    const owner = { pid: 1001, app: "opencode", client: null, titled: true };
    const board = { cards: { "agent:t8j": { status: "progress", alias: "LiveKit Review", aliasOwner: owner } } };
    const nameOwners = { t8j: { ...owner, name: "PR #279" } };

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners });

    assert.equal("alias" in res.board.cards["agent:t8j"], false);
    assert.equal("aliasOwner" in res.board.cards["agent:t8j"], false);
    assert.equal(res.board.cards["agent:t8j"].status, "progress");
    assert.deepEqual(res.clearPanes, [{ address: "t8j", pane: "p1", name: "PR #279" }]);
    assert.equal("t8j" in res.nameOwners, false);
    assert.deepEqual(res.suspects, []);
  });

  it("immediately clears alias and pane name when jcode switches client session in the same process", () => {
    const agents = [{ address: "t8j", pane: "p1", app: "jcode", program: jcode, title: "🦴 jcode/station Bonehound", pane_name: "Old jcode" }];
    const terminals = [{ address: "t8j", state: "live", foreground: { pid: 2002 }, labels: { "jcode.client": "Bonehound 🦴" } }];
    const panes = [{ pane: "p1", terminal: "t8j", name: "Old jcode" }];
    const owner = { pid: 2002, app: "jcode", client: "Iwazaru 🙊", titled: true };
    const board = { cards: { "agent:t8j": { status: "progress", alias: "LiveKit Review", aliasOwner: owner } } };
    const nameOwners = { t8j: { ...owner, name: "Old jcode" } };

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners });

    assert.equal("alias" in res.board.cards["agent:t8j"], false);
    assert.deepEqual(res.clearPanes, [{ address: "t8j", pane: "p1", name: "Old jcode" }]);
    assert.equal("t8j" in res.nameOwners, false);
  });

  it("immediately clears alias and pane name when a previously titled session resets to an explicit untitled session (/new, /clear)", () => {
    const agents = [{ address: "t17", pane: "p2", app: "opencode", program: opencode, title: "OC | New session - 2026-12-07T09:00:00.000Z", pane_name: "Old PR" }];
    const terminals = [{ address: "t17", state: "live", foreground: { pid: 3003 }, labels: {} }];
    const panes = [{ pane: "p2", terminal: "t17", name: "Old PR" }];
    const owner = { pid: 3003, app: "opencode", client: null, titled: true };
    const board = { cards: { "agent:t17": { status: "progress", alias: "LiveKit Voice - Phase 1", aliasOwner: owner } } };
    const nameOwners = { t17: { ...owner, name: "Old PR" } };

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners });

    assert.equal("alias" in res.board.cards["agent:t17"], false);
    assert.deepEqual(res.clearPanes, [{ address: "t17", pane: "p2", name: "Old PR" }]);
  });

  it("keeps an alias set while the session was still untitled, and upgrades titled once a real title arrives", () => {
    const terminals = [{ address: "t17", state: "live", foreground: { pid: 3003 }, labels: {} }];
    const panes = [{ pane: "p2", terminal: "t17", name: null }];
    const owner = { pid: 3003, app: "opencode", client: null, titled: false };
    const board = { cards: { "agent:t17": { status: "progress", alias: "My Fresh Task", aliasOwner: owner } } };

    // Still untitled -> keep alias untouched.
    const r1 = reviewSessionNames({
      agents: [{ address: "t17", pane: "p2", app: "opencode", program: opencode, title: "OC | New session - 2026-12-07T09:00:00.000Z", pane_name: null }],
      terminals,
      panes,
      board,
      nameOwners: {},
    });
    assert.equal(r1.board, board);
    assert.equal(r1.board.cards["agent:t17"].alias, "My Fresh Task");

    // Gets a real title -> keep alias, upgrade titled to true.
    const r2 = reviewSessionNames({
      agents: [{ address: "t17", pane: "p2", app: "opencode", program: opencode, title: "OC | Implement call push", pane_name: null }],
      terminals,
      panes,
      board: r1.board,
      nameOwners: r1.nameOwners,
    });
    assert.equal(r2.board.cards["agent:t17"].alias, "My Fresh Task");
    assert.equal(r2.board.cards["agent:t17"].aliasOwner.titled, true);
  });

  it("emits a suspect instead of immediately clearing when only the foreground PID changed under the same app", () => {
    const agents = [{ address: "t9", pane: "p3", app: "claude", program: claude, title: "✳ Fix auth", pane_name: "Auth PR" }];
    const terminals = [{ address: "t9", state: "live", foreground: { pid: 5002 }, labels: {} }];
    const panes = [{ pane: "p3", terminal: "t9", name: "Auth PR" }];
    const owner = { pid: 5001, app: "claude", client: null, titled: true };
    const board = { cards: { "agent:t9": { status: "progress", alias: "Auth Fix", aliasOwner: owner } } };
    const nameOwners = { t9: { ...owner, name: "Auth PR" } };

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners });

    assert.equal(res.board.cards["agent:t9"].alias, "Auth Fix");
    assert.deepEqual(res.clearPanes, []);
    assert.deepEqual(res.suspects, [
      { address: "t9", pane: "p3", pid: 5001, alias: "Auth Fix", paneName: "Auth PR" },
    ]);
  });

  it("emits a suspect when an owned agent exits back to a plain shell", () => {
    const terminals = [{ address: "t8j", state: "live", foreground: { pid: 30409 }, labels: {} }];
    const panes = [{ pane: "p1", terminal: "t8j", name: "PR #279" }];
    const owner = { pid: 172664, app: "claude", client: null, titled: true };
    const board = { cards: { "agent:t8j": { status: "progress", alias: "LiveKit Review", aliasOwner: owner } } };
    const nameOwners = { t8j: { ...owner, name: "PR #279" } };

    const res = reviewSessionNames({ agents: [], terminals, panes, board, nameOwners });

    assert.deepEqual(res.suspects, [
      { address: "t8j", pane: "p1", pid: 172664, alias: "LiveKit Review", paneName: "PR #279" },
    ]);
  });

  it("leaves plain shell panes that were never owned by an agent untouched", () => {
    const terminals = [{ address: "t55", state: "live", foreground: { pid: 9999 }, labels: {} }];
    const panes = [{ pane: "p9", terminal: "t55", name: "Dev Server" }];
    const board = { cards: {} };
    const nameOwners = {};

    const res = reviewSessionNames({ agents: [], terminals, panes, board, nameOwners });

    assert.equal(res.board, board);
    assert.equal(res.nameOwners, nameOwners);
    assert.deepEqual(res.clearPanes, []);
    assert.deepEqual(res.suspects, []);
  });

  it("preserves object identity when nothing changed", () => {
    const agents = [{ address: "t8j", pane: "p1", app: "jcode", program: jcode, title: "🦴 jcode/station Bonehound", pane_name: null }];
    const terminals = [{ address: "t8j", state: "live", foreground: { pid: 2002 }, labels: { "jcode.client": "Bonehound 🦴" } }];
    const panes = [{ pane: "p1", terminal: "t8j", name: null }];
    const owner = { pid: 2002, app: "jcode", client: "Bonehound 🦴", titled: true };
    const board = { cards: { "agent:t8j": { status: "progress", alias: "My Session", aliasOwner: owner } } };
    const nameOwners = {};

    const res = reviewSessionNames({ agents, terminals, panes, board, nameOwners });

    assert.equal(res.board, board);
    assert.equal(res.nameOwners, nameOwners);
  });

  it("prunes nameOwners for dead terminals only when terminals list is non-empty", () => {
    const nameOwners = { t_gone: { pid: 111, name: "Old" } };
    const rEmpty = reviewSessionNames({ agents: [], terminals: [], panes: [], board: null, nameOwners });
    assert.equal(rEmpty.nameOwners, nameOwners);

    const rLive = reviewSessionNames({
      agents: [],
      terminals: [{ address: "t_other", state: "live", foreground: { pid: 222 } }],
      panes: [],
      board: null,
      nameOwners,
    });
    assert.deepEqual(rLive.nameOwners, {});
  });

  it("clears unowned legacy agent aliases when the terminal is sitting at a plain shell or is gone", () => {
    const board = {
      cards: {
        "agent:t17": { status: "progress", alias: "LiveKit Voice - Phase 1" },
        "agent:t7q": { status: "review", alias: "PR 2055" },
        "agent:t99": { status: "progress", alias: "Keep while non-shell fg" },
      },
    };
    const terminals = [
      { address: "t17", state: "live", status: null, foreground: { pid: 30123, name: "zsh", argv: ["/usr/bin/zsh"] } },
      { address: "t99", state: "live", status: null, foreground: { pid: 44444, name: "opencode", argv: ["opencode"] } },
    ];

    // Startup guard: empty terminals list must not clear anything.
    const rEmpty = reviewSessionNames({ agents: [], terminals: [], panes: [], board, nameOwners: {} });
    assert.equal(rEmpty.board, board);

    const res = reviewSessionNames({ agents: [], terminals, panes: [], board, nameOwners: {} });
    assert.equal("alias" in res.board.cards["agent:t17"], false);
    assert.equal("alias" in res.board.cards["agent:t7q"], false);
    assert.equal(res.board.cards["agent:t99"].alias, "Keep while non-shell fg");
  });
});

describe("applyDeadPid", () => {
  it("clears matching dead-PID alias and pane owner without clobbering concurrent renames", () => {
    const suspect = { address: "t8j", pane: "p1", pid: 1001, alias: "LiveKit Review", paneName: "PR #279" };
    const board = {
      cards: {
        "agent:t8j": { status: "progress", alias: "LiveKit Review", aliasOwner: { pid: 1001, app: "opencode" } },
      },
    };
    const nameOwners = { t8j: { pid: 1001, name: "PR #279" } };

    const res = applyDeadPid({ suspect, board, nameOwners, currentPaneName: "PR #279" });
    assert.equal("alias" in res.board.cards["agent:t8j"], false);
    assert.equal("aliasOwner" in res.board.cards["agent:t8j"], false);
    assert.equal("t8j" in res.nameOwners, false);
    assert.equal(res.clearPane, true);

    // If renamed meanwhile to something else, don't clear it!
    const renamedBoard = {
      cards: {
        "agent:t8j": { status: "progress", alias: "New Name", aliasOwner: { pid: 2002, app: "jcode" } },
      },
    };
    const res2 = applyDeadPid({
      suspect,
      board: renamedBoard,
      nameOwners: { t8j: { pid: 2002, name: "New Pane" } },
      currentPaneName: "New Pane",
    });
    assert.equal(res2.board, renamedBoard);
    assert.equal(res2.clearPane, false);
  });

  it("exports the expected NAME_OWNER_KEY", () => {
    assert.equal(NAME_OWNER_KEY, "agents.name-owner.v1");
  });
});

describe("namesSignature", () => {
  const jcode = { key: "jcode", name: "jcode", agent: true };
  const agent = (over = {}) => ({ address: "t1", pane: "p1", pane_name: "fix login", app: "jcode", program: jcode, title: "🌐 jcode/summit Camel · work ~7m52s", ...over });
  const term = (over = {}) => ({ address: "t1", state: "live", status: "working", foreground: { pid: 41, name: "jcode", argv: ["jcode"] }, labels: {}, ...over });

  it("is empty when no alias, owner or pane name could need review", () => {
    assert.equal(namesSignature({ agents: [agent({ pane_name: null })], terminals: [term()] }), "");
  });

  it("ignores a title that only ticks (a working agent's timer)", () => {
    const a = namesSignature({ agents: [agent()], terminals: [term()] });
    const b = namesSignature({ agents: [agent({ title: "🌐 jcode/summit Camel · work ~7m53s" })], terminals: [term()] });
    assert.equal(a, b);
  });

  it("changes when what a review reads changes", () => {
    const base = namesSignature({ agents: [agent()], terminals: [term()] });
    assert.notEqual(namesSignature({ agents: [agent({ pane_name: "other" })], terminals: [term()] }), base);
    assert.notEqual(namesSignature({ agents: [agent()], terminals: [term({ foreground: { pid: 42, name: "zsh", argv: ["zsh"] } })] }), base);
    assert.notEqual(namesSignature({ agents: [agent()], terminals: [term({ labels: { "jcode.client": "c2" } })] }), base);
    assert.notEqual(namesSignature({ agents: [agent()], terminals: [term()], nameOwners: { t1: { pid: 41 } } }), base);
    const board = { cards: { "agent:t1": { alias: "Login" } } };
    assert.notEqual(namesSignature({ agents: [agent()], terminals: [term()], board }), base);
  });
});
