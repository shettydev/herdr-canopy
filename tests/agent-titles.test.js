import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { agentTitle as boardTitle, TITLE_RULES as boardRules } from "../mods/board/titles.js";
import { agentTitle as panelTitle, TITLE_RULES as panelRules } from "../mods/jcode-agents/label.js";

const opencode = { key: "opencode", name: "OpenCode", agent: true };
const claude = { key: "claude", name: "Claude Code", agent: true };
const codex = { key: "codex", name: "Codex", agent: true };
const jcode = { key: "jcode", name: "jcode", agent: true };

// [what the agent set as its terminal title, its program, the title the board and panel show]
const CASES = [
  ["OC | Review PR 262", opencode, "Review PR 262"],
  ["OC | Pull request #990 review", opencode, "Pull request #990 review"],
  ["OpenCode", opencode, null],
  ["OC | New session - 2026-12-05T08:01:22.000Z", opencode, null],
  ["✳ Fix the login redirect", claude, "Fix the login redirect"],
  ["⠐ Fix the login redirect", claude, "Fix the login redirect"],
  ["✳ Claude Code", claude, null],
  ["✋ Waiting for approval", claude, "Waiting for approval"],
  ["[ ! ] Migrate the schema", codex, "Migrate the schema"],
  ["🐗 jcode/creek Boar · last commit", jcode, "🐗 jcode/creek Boar · last commit"],
  ["shetty@gamersberg:~/projects/gamersberg-core", jcode, null],
  ["~/projects/app", claude, null],
  ["", opencode, null],
];

describe("agent titles", () => {
  for (const [title, program, want] of CASES) {
    it(`${JSON.stringify(title)} from ${program.name} reads ${JSON.stringify(want)}`, () => {
      const a = { address: "t1", app: program.key, program, title };
      assert.equal(boardTitle(a), want);
      assert.equal(panelTitle(a), want);
    });
  }

  it("keeps the board's and the panel's rules the same", () => {
    assert.deepEqual(Object.keys(boardRules), Object.keys(panelRules));
    for (const k of Object.keys(boardRules)) {
      assert.equal(String(boardRules[k].prefix), String(panelRules[k].prefix));
      assert.equal(String(boardRules[k].untitled), String(panelRules[k].untitled));
    }
  });

  it("works from a pane (the tab's lead) as well as an agent", () => {
    const pane = { terminal: "t7", app: "opencode", program: opencode, title: "OC | LiveKit Voice RFC Updates" };
    assert.equal(boardTitle(pane), "LiveKit Voice RFC Updates");
    assert.equal(panelTitle(pane), "LiveKit Voice RFC Updates");
  });
});
