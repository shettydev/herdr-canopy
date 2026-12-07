import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clean, resolveAgentDisplay, boardAlias, isExplicitUntitled } from "../mods/jcode-agents/label.js";

describe("jcode-agents boardAlias", () => {
  const agent = { address: "t7", tab: "tb1" };

  it("uses the agent card's board name first", () => {
    const board = { cards: { "agent:t7": { alias: "Bugs in Mobile" }, tb1: { alias: "Tab name" } } };
    assert.equal(boardAlias(board, agent), "Bugs in Mobile");
    assert.equal(boardAlias(board, agent, true), "Bugs in Mobile");
  });

  it("falls back to the tab card's name only when the agent is alone in its tab", () => {
    const board = { cards: { tb1: { alias: "  Release prep " } } };
    assert.equal(boardAlias(board, agent), "Release prep");
    assert.equal(boardAlias(board, agent, true), null);
  });

  it("ignores missing, empty or malformed board state", () => {
    assert.equal(boardAlias(undefined, agent), null);
    assert.equal(boardAlias({ cards: { "agent:t7": { alias: "  " } } }, agent), null);
    assert.equal(boardAlias({ cards: { "agent:t7": { alias: 3 } } }, agent), null);
  });

  it("ignores a stale agent alias immediately when aliasOwner belongs to another app, jcode client, or pre-reset session", () => {
    const jcodeProg = { key: "jcode", name: "jcode", agent: true };
    const ocProg = { key: "opencode", name: "OpenCode", agent: true };
    const diffAppBoard = {
      cards: { "agent:t7": { alias: "Old OC", aliasOwner: { pid: 100, app: "opencode", client: null, titled: true } } },
    };
    assert.equal(
      boardAlias(diffAppBoard, { address: "t7", tab: "tb1", app: "jcode", program: jcodeProg, title: "🦴 jcode/station Bonehound" }, false, { labels: { "jcode.client": "Bonehound 🦴" } }),
      null,
    );

    const diffClientBoard = {
      cards: { "agent:t7": { alias: "Old jcode", aliasOwner: { pid: 200, app: "jcode", client: "Iwazaru 🙊", titled: true } } },
    };
    assert.equal(
      boardAlias(diffClientBoard, { address: "t7", tab: "tb1", app: "jcode", program: jcodeProg, title: "🦴 jcode/station Bonehound" }, false, { labels: { "jcode.client": "Bonehound 🦴" } }),
      null,
    );

    const resetBoard = {
      cards: { "agent:t7": { alias: "Old OC", aliasOwner: { pid: 300, app: "opencode", client: null, titled: true } } },
    };
    assert.equal(
      boardAlias(resetBoard, { address: "t7", tab: "tb1", app: "opencode", program: ocProg, title: "OC | New session - 2026-12-07T09:00:00.000Z" }, false, { labels: {} }),
      null,
    );
  });
});

describe("jcode-agents resolveAgentDisplay", () => {
  const jcodeProgram = { key: "jcode", name: "jcode", agent: true };
  const opencodeProgram = { key: "opencode", name: "OpenCode", agent: true };

  it("strips the duplicate leading session emoji from an unnamed jcode tab title", () => {
    const agent = { address: "t1", app: "jcode", program: jcodeProgram, title: "🐗 jcode/creek Boar · last commit" };
    const tab = { id: "tb1", name: "1", named: false };
    const lead = { terminal: "t1", program: jcodeProgram, title: "🐗 jcode/creek Boar · last commit" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "jcode/creek Boar · last commit");
  });

  it("strips the duplicate leading emoji when jcode title has a spinner prefix", () => {
    const agent = { address: "t2", app: "jcode", program: jcodeProgram, title: "⠋ 🦄 jcode/creek Unicorn" };
    const tab = { id: "tb2", name: "2", named: false };
    const lead = { terminal: "t2", program: jcodeProgram, title: "⠋ 🦄 jcode/creek Unicorn" };
    const jcode = { session: "unicorn", emoji: "🦄", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🦄");
    assert.equal(result.label, "jcode/creek Unicorn");
  });

  it("matches emojis regardless of VS16 variation selector differences", () => {
    const agent = { address: "t3", app: "jcode", program: jcodeProgram, title: "🕷️ jcode/creek Spider" };
    const tab = { id: "tb3", name: "3", named: false };
    const lead = { terminal: "t3", program: jcodeProgram, title: "🕷️ jcode/creek Spider" };
    const jcode = { session: "spider", emoji: "🕷", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🕷");
    assert.equal(result.label, "jcode/creek Spider");
  });

  it("shows the session's own title over a named tab, with the jcode session emoji", () => {
    const agent = { address: "t4", app: "jcode", program: jcodeProgram, title: "🐌 jcode/creek Snail" };
    const tab = { id: "tb4", name: "dirmacs", named: true };
    const lead = { terminal: "t4", program: jcodeProgram, title: "🐌 jcode/creek Snail" };
    const jcode = { session: "snail", emoji: "🐌", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐌");
    assert.equal(result.label, "jcode/creek Snail");
  });

  it("falls back to a named tab before the session has a title, keeping a different user-chosen emoji", () => {
    const agent = { address: "t5", app: "jcode", program: jcodeProgram, title: "jcode" };
    const tab = { id: "tb5", name: "🔥 hotfix", named: true };
    const lead = { terminal: "t5", program: jcodeProgram, title: "jcode" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "🔥 hotfix");
  });

  it("strips the same leading emoji from a named tab it falls back to if it duplicates the session icon", () => {
    const agent = { address: "t6", app: "jcode", program: jcodeProgram, title: "~/src/boar" };
    const tab = { id: "tb6", name: "🐗 boar fix", named: true };
    const lead = { terminal: "t6", program: jcodeProgram, title: "~/src/boar" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "boar fix");
  });

  it("promotes the live title emoji when jcode-info has not resolved yet or for remote sessions", () => {
    const agent = { address: "vps/t7", app: "jcode", program: jcodeProgram, title: "🦄 jcode/creek Unicorn" };
    const tab = { id: "tb7", name: "7", named: false };
    const lead = { terminal: "vps/t7", program: jcodeProgram, title: "🦄 jcode/creek Unicorn" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode: null });

    assert.equal(result.emoji, "🦄");
    assert.equal(result.label, "jcode/creek Unicorn");
  });

  it("keeps jcode-info session emoji and strips a different leading emoji from jcode live title", () => {
    const agent = { address: "t4h", app: "jcode", program: jcodeProgram, title: "🌐 jcode/creek Raccoon · last ~3s" };
    const tab = { id: "tb-canopy", name: "herdr-canopy", named: true };
    const lead = { terminal: "t4h", program: jcodeProgram, title: "🌐 jcode/creek Raccoon · last ~3s" };
    const jcode = { session: "raccoon", emoji: "🦝", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, many: true, jcode });

    assert.equal(result.emoji, "🦝");
    assert.equal(result.label, "jcode/creek Raccoon");
  });

  it("strips multiple leading emojis from a jcode live title while keeping the session emoji", () => {
    const agent = { address: "t4i", app: "jcode", program: jcodeProgram, title: "🦝 🌐 jcode/creek Raccoon" };
    const tab = { id: "tb-multi", name: "1", named: false };
    const lead = { terminal: "t4i", program: jcodeProgram, title: "🦝 🌐 jcode/creek Raccoon" };
    const jcode = { session: "raccoon", emoji: "🦝", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🦝");
    assert.equal(result.label, "jcode/creek Raccoon");
  });

  it("prefers the live title emoji when jcode-info falls back to robot", () => {
    const agent = { address: "t8", app: "jcode", program: jcodeProgram, title: "🦫 jcode/creek Beaver" };
    const tab = { id: "tb8", name: "8", named: false };
    const lead = { terminal: "t8", program: jcodeProgram, title: "🦫 jcode/creek Beaver" };
    const jcode = { session: "beaver", emoji: "🤖", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🦫");
    assert.equal(result.label, "jcode/creek Beaver");
  });

  it("handles multiple jcode panes in one tab (many = true)", () => {
    const agent = { address: "t9", app: "jcode", program: jcodeProgram, title: "🦄 jcode/creek Unicorn" };
    const tab = { id: "tb9", name: "named-tab", named: true };
    const lead = { terminal: "t1", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
    const jcode = { session: "unicorn", emoji: "🦄", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, many: true, jcode });

    assert.equal(result.emoji, "🦄");
    assert.equal(result.label, "jcode/creek Unicorn");
  });

  it("handles jcode agents without a matching tab entry", () => {
    const agent = { address: "t10", app: "jcode", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab: null, lead: null, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "jcode/creek Boar");
  });

  it("never produces a blank label if the title is only an emoji", () => {
    const agent = { address: "t11", app: "jcode", program: jcodeProgram, title: "🐗" };
    const tab = { id: "tb11", name: "11", named: false };
    const lead = { terminal: "t11", program: jcodeProgram, title: "🐗" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "🐗");
  });

  it("preserves leading emojis for non-jcode agents", () => {
    const agent = { address: "t12", app: "opencode", program: opencodeProgram, title: "🔴 login fix" };
    const tab = { id: "tb12", name: "12", named: false };
    const lead = { terminal: "t12", program: opencodeProgram, title: "🔴 login fix" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode: null });

    assert.equal(result.emoji, null);
    assert.equal(result.label, "🔴 login fix");
    assert.equal(clean("✦ 🔴 login fix"), "🔴 login fix");
  });

  it("uses the agent's own title instead of another pane's lead title when many is false", () => {
    const agent = { address: "t2", app: "opencode", program: opencodeProgram, title: "OC | New session - 2026-12-07T09:00:00.000Z" };
    const tab = { id: "tb13", name: "AI", named: true };
    const lead = { terminal: "t1", app: "opencode", program: opencodeProgram, title: "OC | Old PR from pane 1" };

    const result = resolveAgentDisplay({ agent, tab, lead, many: false, jcode: null });

    assert.equal(result.label, "AI");
  });

  it("ignores stale jcode-info cache when the live jcode.client label belongs to a newer session", () => {
    const agent = { address: "t8j", app: "jcode", program: jcodeProgram, title: "🌐 jcode/station Bonehound · last ~5s" };
    const tab = { id: "tb14", name: "AI", named: true };
    const staleJcode = { session: "iwazaru", emoji: "🙊", server: "station", server_icon: "🚉", title: "" };

    const result = resolveAgentDisplay({ agent, tab, jcode: staleJcode, client: "Bonehound 🦴" });

    assert.equal(result.emoji, "🦴");
    assert.equal(result.label, "jcode/station Bonehound");
  });

  it("uses the live jcode.client emoji when jcode-info falls back to robot", () => {
    const agent = { address: "t10p", app: "jcode", program: jcodeProgram, title: "🌐 jcode/station Duckling · +6 -1" };
    const tab = { id: "tb15", name: "AI", named: true };
    const jcode = { session: "duckling", emoji: "🤖", server: "station", server_icon: "🚉", title: "" };

    const result = resolveAgentDisplay({ agent, tab, jcode, client: "Duckling 🐤" });

    assert.equal(result.emoji, "🐤");
    assert.equal(result.label, "jcode/station Duckling");
  });

  it("uses jcode session title instead of generic jcode/server Name placeholder", () => {
    const agent = { address: "t1n", app: "jcode", program: jcodeProgram, title: "🌐 jcode/station Hibiscus · last ~49s" };
    const tab = { id: "tb16", name: "jovial", named: true };
    const jcode = {
      session: "hibiscus",
      emoji: "🌺",
      server: "station",
      server_icon: "🚉",
      title: "Need you to fix this issue locally, so that I can test it: https…",
    };

    const result = resolveAgentDisplay({ agent, tab, jcode, client: "Hibiscus 🌺" });

    assert.equal(result.emoji, "🌺");
    assert.equal(result.label, "Need you to fix this issue locally, so that I can test it");
  });

  it("formats GitHub PR URL jcode session titles with PR number and cached PR title", () => {
    const agent = { address: "t10p", app: "jcode", program: jcodeProgram, title: "🌐 jcode/station Seedling · +44 -3 · last ~2m20s" };
    const tab = { id: "tb17", name: "AI", named: true };
    const jcode = {
      session: "seedling",
      emoji: "🌱",
      server: "station",
      server_icon: "🚉",
      title: "https://github.com/gamersbergofficial/gamersberg-core/pull/2068…",
    };
    const prs = {
      "gamersbergofficial/gamersberg-core#2068": { title: "feat(friends): group photo on create" },
    };

    const withPr = resolveAgentDisplay({ agent, tab, jcode, client: "Seedling 🌱", prs });
    assert.equal(withPr.emoji, "🌱");
    assert.equal(withPr.label, "PR #2068 · feat(friends): group photo on create");

    const withoutPr = resolveAgentDisplay({ agent, tab, jcode, client: "Seedling 🌱" });
    assert.equal(withoutPr.emoji, "🌱");
    assert.equal(withoutPr.label, "PR #2068");
  });

  it("prefers jcode's custom live OSC topic title over raw jcode.title and strips trailing telemetry", () => {
    const agent = { address: "t10q", app: "jcode", program: jcodeProgram, title: "🌐 PR 2062 review follow-up · +4 -2 · work ~3m28s" };
    const tab = { id: "tb18", name: "AI", named: true };
    const jcode = {
      session: "palmtree",
      emoji: "🌴",
      server: "station",
      server_icon: "🚉",
      title: "https://github.com/gamersbergofficial/gamersberg-core/pull/2062…",
    };

    const result = resolveAgentDisplay({ agent, tab, jcode, client: "Palmtree 🌴" });

    assert.equal(result.emoji, "🌴");
    assert.equal(result.label, "PR 2062 review follow-up");
  });

  it("shows short jcode session titles like 'hi' over the generic placeholder", () => {
    const agent = { address: "t8j", app: "jcode", program: jcodeProgram, title: "🌐 jcode/station Ant · last ~4s" };
    const tab = { id: "tb19", name: "AI", named: true };
    const jcode = { session: "ant", emoji: "🐜", server: "station", server_icon: "🚉", title: "hi" };

    const result = resolveAgentDisplay({ agent, tab, jcode, client: "Ant 🐜" });

    assert.equal(result.emoji, "🐜");
    assert.equal(result.label, "hi");
  });
});

describe("jcode-agents isExplicitUntitled", () => {
  const opencode = { key: "opencode", name: "OpenCode", agent: true };
  const claude = { key: "claude", name: "Claude Code", agent: true };
  const jcode = { key: "jcode", name: "jcode", agent: true };

  it("matches explicit untitled session markers", () => {
    assert.equal(isExplicitUntitled({ app: "opencode", program: opencode, title: "OC | New session - 2026-12-07T09:00:00.000Z" }), true);
    assert.equal(isExplicitUntitled({ app: "opencode", program: opencode, title: "OpenCode" }), true);
    assert.equal(isExplicitUntitled({ app: "claude", program: claude, title: "✳ Claude Code" }), true);
    assert.equal(isExplicitUntitled({ app: "jcode", program: jcode, title: "jcode" }), true);
  });

  it("does not treat paths, user@host, empty strings, or real titles as explicit untitled", () => {
    assert.equal(isExplicitUntitled({ app: "opencode", program: opencode, title: "OC | Review PR 285" }), false);
    assert.equal(isExplicitUntitled({ app: "claude", program: claude, title: "~/projects/app" }), false);
    assert.equal(isExplicitUntitled({ app: "jcode", program: jcode, title: "shetty@host:~/app" }), false);
    assert.equal(isExplicitUntitled({ app: "opencode", program: opencode, title: "" }), false);
  });
});
