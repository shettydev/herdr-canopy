import assert from "node:assert/strict";
import { readFile, mkdtemp, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as parser from "../automations/lib/yaml.ts";
import { defaultDraft, loadDraft, renderMarkdown, validateDraft } from "../mods/automations/form-model.js";
import { saveRule, readRules, deleteRule } from "../mods/automations/form-storage.js";
import { readRecurringSchedule, recurringExpression, readOneTimeSchedule, oneTimeExpression } from "../mods/automations/schedule-form.js";
import botAction from "../automations/modules/actions/bot.ts";

test("common schedules round-trip through day selection and a 12-hour time", () => {
  assert.deepEqual(readRecurringSchedule("@weekdays"), { days: [1, 2, 3, 4, 5], time: "9:00", period: "AM" });
  const expression = recurringExpression([5, 1], "4:30", "PM");
  assert.deepEqual(readRecurringSchedule(expression), { days: [1, 5], time: "4:30", period: "PM" });
  assert.equal(recurringExpression([], "9:00", "AM"), null);
  assert.equal(recurringExpression([1], "12:60", "AM"), null);
  assert.equal(readRecurringSchedule("0 9 1 * *"), null);
});

test("one-time local scheduling handles noon and midnight and rejects invalid dates", () => {
  assert.equal(oneTimeExpression("2027-01-20", "12:00", "AM"), "2027-01-20T00:00");
  assert.deepEqual(readOneTimeSchedule("2027-01-20T12:00"), { date: "2027-01-20", time: "12:00", period: "PM" });
  assert.equal(oneTimeExpression("2027-02-29", "9:00", "AM"), null);
  assert.equal(readOneTimeSchedule("2027-01-20T12:00+05:30"), null);
});

test("a new rule is disabled, with a runner-readable schedule, prompt, and folder", () => {
  const draft = {
    ...defaultDraft("/work/project #1"),
    name: 'Review: "nightly"',
    instructions: "Review the report.\n\n- Summarize anything actionable.",
  };
  const rule = parser.parseAutomationMarkdown("test", "test.md", renderMarkdown(draft));
  assert.equal(rule.enabled, false);
  assert.equal(rule.name, draft.name);
  assert.equal(rule.target.folder, draft.folder);
  assert.equal(rule.body, draft.instructions);
  assert.equal(rule.triggers[0].cfg.cron, "@weekdays");
});

test("installed agent selection round-trips its launch arguments without converting the rule to a template", () => {
  const draft = {
    ...defaultDraft(), name: "Agent review", trigger: "manual", actionType: "agent",
    agent: { key: "opencode", name: "OpenCode", argv: ["opencode", "--model", "provider/model"] },
  };
  const source = renderMarkdown(draft);
  const rule = parser.parseAutomationMarkdown("agent-review", "", source);
  assert.equal(rule.action.id, "bot");
  assert.deepEqual(rule.action.cfg.agent, draft.agent);
  assert.equal(rule.action.cfg.bot, undefined);
  assert.deepEqual(loadDraft(source, "agent-review", parser).draft?.agent, draft.agent);
  assert.ok(validateDraft({ ...draft, agent: null }, parser).agent);
});

test("a missing agent on Herdr's PATH is retried by absolute path and prompt errors name that agent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-agent-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const draft = {
    ...defaultDraft(dir), name: "Agent review", trigger: "manual", instructions: "Summarize the project.",
    actionType: "agent", agent: { key: "test-agent", name: "Test agent", argv: ["sh", "--model", "provider/model"] },
  };
  const automation = parser.parseAutomationMarkdown("agent-review", "", renderMarkdown(draft));
  automation.target.space = "spTest";
  const calls: string[][] = [];
  const ctx = {
    automation,
    runDir: dir,
    appHome: dir,
    coreHome: dir,
    log: { info() {}, warn() {} },
    subscribeHcEvents: () => () => {},
    async hc(args: string[]) {
      calls.push(args);
      if (args[0] === "run") {
        if (args.at(-3) === "sh") {
          return { code: 1, stdout: "", stderr: '{"error":{"kind":"spawn_failed","message":"cannot start \\"sh\\": No such file or directory (os error 2)"}}' };
        }
        return { code: 0, stdout: '{"address":"tTest"}', stderr: "" };
      }
      if (args[0] === "wait") return { code: 0, stdout: "", stderr: "" };
      return { code: 1, stdout: "", stderr: "input blocked" };
    },
  } as Parameters<typeof botAction.run>[0];
  const handle = await botAction.run(ctx, automation.action.cfg, { trigger: "manual", at: 1 });
  const outcome = await handle.done;
  assert.deepEqual(calls[0].slice(-4), ["--", "sh", "--model", "provider/model"]);
  assert.deepEqual(calls[1].slice(-4), ["--", Bun.which("sh"), "--model", "provider/model"]);
  assert.equal(calls[3][0], "send");
  assert.match(calls[3].at(-1) ?? "", /Summarize the project/);
  assert.equal(outcome.status, "error");
  assert.match(outcome.summary, /Test agent.*input blocked/);
});

test("an existing rule keeps its original trigger, comments and extra settings when only the name changes", async () => {
  const source = await readFile(new URL("../automations/post-agent-review.md", import.meta.url), "utf8");
  const raw = source.replace("triggers:\n", "custom: { flag: true }\n# Keep this note\ntriggers:\n");
  const original = loadDraft(raw, "test", parser);
  assert.equal(original.draft.trigger, "agent");
  assert.equal(original.draft.agentApps, "jcode, claude");
  assert.equal(renderMarkdown({ ...original.draft, name: "New name" }, original), raw.replace("name: Post-agent diff review", 'name: "New name"'));
});

test("editing an exposed trigger field keeps unexposed agent filters", () => {
  const raw = "---\ntrigger:\n# Keep this note\n  - agent: { status: done, labels: { project: alpha }, not_from_runs: false }\naction: reviewer\n---\nReview.\n";
  const original = loadDraft(raw, "test", parser);
  const next = renderMarkdown({ ...original.draft, agentApps: "opencode, jcode" }, original);
  const [trigger] = parser.parseAutomationMarkdown("test", "test.md", next).triggers;
  assert.deepEqual(trigger.cfg, { status: "done", labels: { project: "alpha" }, not_from_runs: false, app: ["opencode", "jcode"] });
  assert.ok(next.includes("# Keep this note"));
  assert.equal(next.split("agent:").length, 1);
});

test("manual-only rules save without schedule fields, while malformed schedules get field errors", () => {
  const draft = { ...defaultDraft(), name: "Review", schedule: "99 9 * * *" };
  assert.ok(validateDraft(draft, parser).schedule);
  assert.deepEqual(validateDraft({ ...draft, trigger: "manual" }, parser), {});
  const rule = parser.parseAutomationMarkdown("test", "test.md", renderMarkdown({ ...draft, trigger: "manual" }));
  assert.deepEqual(rule.triggers, []);
});

test("custom actions, multiple triggers, and malformed frontmatter open in Markdown mode", () => {
  for (const raw of [
    "---\naction: { command: 'git status' }\n---\n",
    "---\ntriggers: [agent, schedule]\n---\n",
    "---\n  action: reviewer\n---\n",
    "---\naction: reviewer\n",
  ]) {
    assert.equal(loadDraft(raw, "test", parser).draft, null);
  }
});

test("concurrent creation gives each rule a unique file and offline listing reads both", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const request = { draft: { ...defaultDraft(), name: "My review" } };
  const saved = await Promise.all([saveRule(dir, request, parser), saveRule(dir, request, parser)]);
  assert.notEqual(saved[0].file, saved[1].file);
  assert.deepEqual((await readRules(dir, parser)).map((rule) => rule.name), ["My review", "My review"]);
  assert.equal((await readdir(dir)).length, 2);
});

test("saving a stale form does not overwrite changes made to its file", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const draft = { ...defaultDraft(), name: "Original" };
  const saved = await saveRule(dir, { draft }, parser);
  await writeFile(join(dir, saved.file), "Externally edited");
  await assert.rejects(
    saveRule(dir, { file: saved.file, revision: saved.revision, draft: { ...draft, name: "Changed" } }, parser),
    /changed on disk/,
  );
  assert.equal(await readFile(join(dir, saved.file), "utf8"), "Externally edited");
});

test("deleting a rule removes it from the list and keeps a recoverable copy under its original ID", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const draft = { ...defaultDraft(), name: "Monthly review" };
  const saved = await saveRule(dir, { draft }, parser);
  const raw = await readFile(join(dir, saved.file), "utf8");
  await deleteRule(dir, saved);
  assert.deepEqual(await readRules(dir, parser), []);
  const copies = await readdir(join(dir, ".deleted", saved.file));
  assert.equal(copies.length, 1);
  assert.equal(await readFile(join(dir, ".deleted", saved.file, copies[0]), "utf8"), raw);
  assert.notEqual((await saveRule(dir, { draft }, parser)).file, saved.file);
});

test("deletion refuses to remove a rule that changed after it was opened", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saved = await saveRule(dir, { draft: { ...defaultDraft(), name: "Do not delete" } }, parser);
  await writeFile(join(dir, saved.file), "Changed");
  await assert.rejects(deleteRule(dir, saved), /changed on disk/);
  assert.equal(await readFile(join(dir, saved.file), "utf8"), "Changed");
});
