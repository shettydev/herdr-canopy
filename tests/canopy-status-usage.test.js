import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseClaudeUsage, parseReset, ago, timeLeft,
  parseCodexLimits, parseAgyUsage, parseProvider, windowLabel, meters, activeMeter,
} from "../mods/canopy-status/usage.js";

const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 5, 8, 19); // Dec 5, 8:19am UTC

// What `TZ=UTC claude -p /usage --output-format json` prints (Claude Code 2.1.336), trimmed.
const json = (result, over = {}) => JSON.stringify({ type: "result", subtype: "success", is_error: false, local_command: "usage", total_cost_usd: 0, num_turns: 0, result, ...over });
const SUBSCRIPTION = json(`You are currently using your subscription to power your Claude Code usage

Current session: 47% used · resets Dec 5, 11:30am (UTC)
Current week (all models): 78% used · resets Dec 7, 10pm (UTC)
Current week (Fable): 43% used · resets Dec 7, 9:59pm (UTC)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 960 requests · 22 sessions
  88%  Turn off opencode when you don't need it`);

describe("canopy-status usage: claude /usage", () => {
  it("reads the session window, the week and each model's week", () => {
    assert.deepEqual(parseClaudeUsage(SUBSCRIPTION, NOW), {
      five: { pct: 47, resets_at: Date.UTC(2026, 11, 5, 11, 30) },
      seven: { pct: 78, resets_at: Date.UTC(2026, 11, 7, 22, 0) },
      models: [{ name: "Fable", pct: 43, resets_at: Date.UTC(2026, 11, 7, 21, 59) }],
    });
  });

  it("skips the progress segments newer Claude Code prints before the reset", () => {
    // Claude Code later added "· 45m of 5h ·" / "· day 2 of 7 ·" between the percent and the reset.
    const u = parseClaudeUsage(json(`You are currently using your subscription to power your Claude Code usage

Current session: 6% used · 45m of 5h · resets Dec 5 at 10:50am (UTC)
Current week (all models): 25% used · day 2 of 7 · resets Dec 7 at 11am (UTC)`), NOW);
    assert.deepEqual(u, {
      five: { pct: 6, resets_at: Date.UTC(2026, 11, 5, 10, 50) },
      seven: { pct: 25, resets_at: Date.UTC(2026, 11, 7, 11, 0) },
      models: [],
    });
  });

  it("keeps a limit whose reset time is missing or unreadable", () => {
    const u = parseClaudeUsage(json("Current session: 3% used\nCurrent week (all models): 12.5% used · resets someday"), NOW);
    assert.deepEqual(u.five, { pct: 3, resets_at: null });
    assert.deepEqual(u.seven, { pct: 12.5, resets_at: null });
  });

  it("explains a login without plan limits, an error, or output it can't read", () => {
    assert.equal(parseClaudeUsage(json("You are currently using an API key\n\nSession cost: $0.12"), NOW).error, "No plan limits: You are currently using an API key");
    assert.equal(parseClaudeUsage(json("Not logged in · Please run /login", { is_error: true }), NOW).error, "Not logged in · Please run /login");
    assert.match(parseClaudeUsage("Error: something broke", NOW).error, /unexpected/);
  });
});

describe("canopy-status usage: reset times", () => {
  it("reads dates with and without minutes, years and 'at'", () => {
    assert.equal(parseReset("Dec 5, 11:30am (UTC)", NOW), Date.UTC(2026, 11, 5, 11, 30));
    assert.equal(parseReset("Dec 7, 10pm (UTC)", NOW), Date.UTC(2026, 11, 7, 22, 0));
    assert.equal(parseReset("Dec 5 at 12am", NOW), Date.UTC(2026, 11, 5, 0, 0), "12am is midnight");
    assert.equal(parseReset("December 5, 12pm", NOW), Date.UTC(2026, 11, 5, 12, 0), "12pm is noon");
    assert.equal(parseReset("Mar 1, 2027, 9am", NOW), Date.UTC(2027, 2, 1, 9, 0));
  });

  it("puts a January date seen in late December in the next year", () => {
    const late = Date.UTC(2026, 11, 30, 12);
    assert.equal(parseReset("Jan 2, 3pm", late), Date.UTC(2027, 0, 2, 15));
  });

  it("reads a bare time as today, or tomorrow once it has passed", () => {
    assert.equal(parseReset("11:30am", NOW), Date.UTC(2026, 11, 5, 11, 30));
    assert.equal(parseReset("7am", NOW), Date.UTC(2026, 11, 6, 7, 0));
  });

  it("reads relative times and gives up on anything else", () => {
    assert.equal(parseReset("in 3h 20m", NOW), NOW + 200 * MIN);
    assert.equal(parseReset("in 2d", NOW), NOW + 2 * 1440 * MIN);
    assert.equal(parseReset("soon", NOW), null);
    assert.equal(parseReset("Foo 5, 3pm", NOW), null);
  });
});

// What `codex app-server` answers to account/rateLimits/read (codex-cli 0.174.0), trimmed.
const window_ = (usedPercent, windowDurationMins, resetsAt) => ({ usedPercent, windowDurationMins, resetsAt });
const CODEX = JSON.stringify({
  id: 2,
  result: {
    ordinaryUsageAllowed: true,
    rateLimits: { limitId: "codex", primary: window_(100, 300, 1796463874), secondary: window_(16, 10080, 1797003580), planType: "plus" },
    rateLimitsByLimitId: {
      codex: { limitId: "codex", primary: window_(100, 300, 1796463874), secondary: window_(16, 10080, 1797003580), planType: "plus" },
      "gpt-x": { limitId: "gpt-x", limitName: "GPT-X", primary: window_(40, 300, 1796463000) },
    },
    rateLimitResetCredits: { availableCount: 1, credits: [] },
  },
});

// What `agy usage --json` prints (Antigravity CLI 1.5.24), trimmed.
const AGY = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        { name: "Gemini Models", buckets: [
          { id: "gemini-weekly", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-08T06:24:07Z" },
          { id: "gemini-5h", window: "5h", disabled: true, remaining_fraction: 1, description: "You have hit your weekly limit, the 5-hour limit does not currently apply." },
        ] },
        { name: "Claude and GPT models", buckets: [
          { id: "3p-weekly", window: "weekly", remaining_fraction: 0.10068568587303162, reset_time: "2026-12-08T06:19:41Z" },
          { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
        ] },
      ],
    },
  },
});

describe("canopy-status usage: codex app-server", () => {
  it("reads the 5-hour and weekly windows, the plan, other limits and reset credits", () => {
    assert.deepEqual(parseCodexLimits(`{"id":1,"result":{}}\n${CODEX}`), {
      plan: "Plus",
      windows: [
        { label: "5h", pct: 100, resets_at: 1796463874000 },
        { label: "7d", pct: 16, resets_at: 1797003580000 },
      ],
      extra: [{ name: "GPT-X 5h", label: "5h", pct: 40, resets_at: 1796463000000 }],
      note: "1 free rate limit reset available in Codex",
    });
  });

  it("explains an error, an API-key login and a missing answer", () => {
    assert.equal(parseCodexLimits(JSON.stringify({ id: 2, error: { code: -32600, message: "usage unavailable" } })).error, "usage unavailable");
    assert.match(parseCodexLimits(JSON.stringify({ id: 2, result: { rateLimits: { limitId: "codex" } } })).error, /no plan limits/);
    assert.match(parseCodexLimits("").error, /didn't answer/);
  });

  it("names windows by their length", () => {
    assert.deepEqual([300, 10080, 1440, 90, null].map(windowLabel), ["5h", "7d", "1d", "90m", "?"]);
  });
});

describe("canopy-status usage: agy usage", () => {
  it("reads each quota group, turning what's left into what's used", () => {
    const { groups } = parseAgyUsage(AGY);
    assert.deepEqual(groups.map((g) => [g.id, g.short]), [["gemini-models", "Gemini"], ["claude-and-gpt-models", "Claude and GPT"]]);
    assert.deepEqual(groups[0].windows, [
      { label: "5h", pct: 0, resets_at: null, paused: true },
      { label: "7d", pct: 100, resets_at: Date.parse("2026-12-08T06:24:07Z") },
    ], "the 5-hour window comes first, paused while the week is spent");
    assert.equal(groups[0].note, "The 5-hour limit is paused for now", "short enough for the popover");
    assert.match(groups[0].about, /does not currently apply/, "Antigravity's own explanation, for the tooltip");
    assert.equal(groups[1].note, null);
    assert.deepEqual(groups[1].windows[0], { label: "5h", pct: 0, resets_at: null }, "a reset at the epoch isn't a countdown");
    assert.equal(groups[1].windows[1].pct, 89.9);
  });

  it("explains a failure", () => {
    assert.equal(parseAgyUsage(JSON.stringify({ status: "ERROR", response: "Not signed in\nRun agy" })).error, "Not signed in");
    assert.match(parseAgyUsage("oops").error, /unexpected/);
    assert.match(parseAgyUsage(JSON.stringify({ status: "SUCCESS", command: { data: { groups: [] } } })).error, /no quota/);
  });
});

describe("canopy-status usage: meters", () => {
  const states = {
    claude: { ...parseProvider("claude", SUBSCRIPTION, NOW), fetchedAt: NOW },
    codex: { missing: true },
    antigravity: { ...parseProvider("antigravity", AGY, NOW), fetchedAt: NOW },
  };

  it("lists one meter per agent and per Antigravity quota group, leaving out what isn't installed", () => {
    const list = meters(states);
    assert.deepEqual(list.map((m) => m.key), ["claude", "antigravity:gemini-models", "antigravity:claude-and-gpt-models"]);
    assert.deepEqual(list[0].windows.map((w) => [w.label, w.pct]), [["5h", 47], ["7d", 78]]);
    assert.deepEqual(list[0].extra, [{ name: "Fable week", pct: 43, resets_at: Date.UTC(2026, 11, 7, 21, 59) }]);
    assert.deepEqual([list[1].name, list[1].short, list[1].icon], ["Antigravity Gemini", "Gemini", "icons/antigravity.svg"]);
  });

  it("keeps a failed check as a meter that says why", () => {
    const list = meters({ codex: { error: "Not logged in" } });
    assert.deepEqual(list.map((m) => [m.key, m.error]), [["codex", "Not logged in"]]);
  });

  it("shows the chosen meter, else the first with numbers", () => {
    const list = meters({ ...states, claude: { error: "Not logged in" } });
    assert.equal(activeMeter(list, "antigravity:claude-and-gpt-models").key, "antigravity:claude-and-gpt-models");
    assert.equal(activeMeter(list, "codex").key, "antigravity:gemini-models", "a choice that's gone falls back");
    assert.equal(activeMeter([], "claude"), null);
  });
});

describe("canopy-status usage: labels", () => {
  it("says how long ago and how long until", () => {
    assert.equal(ago(NOW, NOW + 30_000), "just now");
    assert.equal(ago(NOW, NOW + 55 * MIN), "55m ago");
    assert.equal(ago(NOW, NOW + 130 * MIN), "2h ago");
    assert.equal(timeLeft(NOW + 30_000, NOW), "1m", "the last minute rounds up, never 0m");
    assert.equal(timeLeft(NOW + 280 * MIN, NOW), "4h 40m");
    assert.equal(timeLeft(new Date(NOW + (3 * 1440 + 22 * 60) * MIN).toISOString(), NOW), "3d 22h");
    assert.equal(timeLeft(NOW - 1, NOW), "now");
    assert.equal(timeLeft(null, NOW), "?");
  });
});
