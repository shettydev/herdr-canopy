import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clean, resolveAgentDisplay, boardAlias } from "../mods/jcode-agents/label.js";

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

  it("keeps named jcode tab labels intact and displays the jcode session emoji", () => {
    const agent = { address: "t4", app: "jcode", program: jcodeProgram, title: "🐌 jcode/creek Snail" };
    const tab = { id: "tb4", name: "dirmacs", named: true };
    const lead = { terminal: "t4", program: jcodeProgram, title: "🐌 jcode/creek Snail" };
    const jcode = { session: "snail", emoji: "🐌", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐌");
    assert.equal(result.label, "dirmacs");
  });

  it("keeps a user-chosen emoji in a manually named tab when it differs from the session emoji", () => {
    const agent = { address: "t5", app: "jcode", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
    const tab = { id: "tb5", name: "🔥 hotfix", named: true };
    const lead = { terminal: "t5", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
    const jcode = { session: "boar", emoji: "🐗", server: "creek", server_icon: "💧", title: "" };

    const result = resolveAgentDisplay({ agent, tab, lead, jcode });

    assert.equal(result.emoji, "🐗");
    assert.equal(result.label, "🔥 hotfix");
  });

  it("strips the same leading emoji from a manually named tab if it duplicates the session icon", () => {
    const agent = { address: "t6", app: "jcode", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
    const tab = { id: "tb6", name: "🐗 boar fix", named: true };
    const lead = { terminal: "t6", program: jcodeProgram, title: "🐗 jcode/creek Boar" };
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
    const jcode = { session: "raccoon", emoji: "🦝", server: "creek", server_icon: "💧", title: "hi" };

    const result = resolveAgentDisplay({ agent, tab, lead, many: true, jcode });

    assert.equal(result.emoji, "🦝");
    assert.equal(result.label, "jcode/creek Raccoon · last ~3s");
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
});
