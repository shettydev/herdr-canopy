import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseClaudeUsage, parseReset, ago, timeLeft } from "../mods/canopy-status/usage.js";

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
