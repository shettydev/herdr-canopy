import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commandFor, defaultBot, loadBot, renderBot, resolveCommand, validateBot } from "../mods/automations/bot-model.js";
import { deleteBot, readBot, saveBot } from "../mods/automations/bot-storage.js";

const opencode = { key: "opencode", name: "OpenCode", run: ["opencode"], installed: true };
const claude = { key: "claude", name: "Claude Code", run: ["claude"], installed: true };
const jcode = { key: "jcode", name: "jcode", run: ["jcode"], installed: true };
const agents = [claude, opencode, jcode];

const sample = {
  ...defaultBot(),
  id: "code-helper",
  description: "Helps: with code # ok",
  mode: "agent",
  agent: { key: "opencode", name: "OpenCode", argv: ["opencode"] },
  args: "--model provider/model",
  readonly: true,
  instructions: "Be brief.\n\nUse tests.",
};

async function dirs(t) {
  const root = await mkdtemp(join(tmpdir(), "canopy-bots-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { templates: join(root, "templates"), bots: join(root, "bots") };
}

test("a new bot is written as plain key: value lines, because hc keeps quotes and # comments literally", () => {
  assert.equal(
    renderBot(sample),
    "---\nname: code-helper\ndescription: Helps: with code # ok\ncommand: opencode --model provider/model\nreadonly: true\n---\nBe brief.\n\nUse tests.\n",
  );
});

test("a saved bot loads back with the same command, description and instructions", () => {
  const { draft } = loadBot(renderBot(sample), "code-helper");
  assert.equal(draft.command, "opencode --model provider/model");
  assert.equal(draft.description, sample.description);
  assert.equal(draft.readonly, true);
  assert.equal(draft.instructions, sample.instructions);
});

test("editing one field keeps other keys, comments and CRLF line endings", () => {
  const raw = "---\r\nname: reviewer\r\n# keep this note\r\ndescription: Old\r\ncommand: jcode\r\nmodel_hint: fast\r\n---\r\nYou review code.\r\n";
  const original = loadBot(raw, "reviewer");
  const next = renderBot({ ...original.draft, description: "New" }, original);
  assert.equal(next, raw.replace("description: Old", "description: New"));
});

test("clearing the description or read-only removes those lines instead of leaving empty values", () => {
  const raw = "---\nname: a\ndescription: Old\ncommand: jcode\nreadonly: true\n---\nHi\n";
  const original = loadBot(raw, "a");
  const next = renderBot({ ...original.draft, description: "", readonly: false }, original);
  assert.equal(next, "---\nname: a\ncommand: jcode\n---\nHi\n");
});

test("frontmatter with nested or indented values opens in Markdown mode", () => {
  for (const raw of ["---\nname: a\nextra:\n  nested: 1\n---\nHi\n", "---\nname: a\n", "no frontmatter at all", "---\nname: a\nname: b\n---\n"]) {
    assert.equal(loadBot(raw, "a").draft, null);
  }
});

test("the command's agent and extra arguments are recovered on token boundaries", () => {
  assert.deepEqual(resolveCommand("jcode", agents), { mode: "agent", agent: { key: "jcode", name: "jcode", argv: ["jcode"] }, args: "", command: "jcode" });
  const withModel = resolveCommand("opencode --model  provider/model --flag", agents);
  assert.equal(withModel.mode, "agent");
  assert.equal(withModel.agent.key, "opencode");
  assert.equal(withModel.args, "--model  provider/model --flag");
  assert.equal(resolveCommand("claudex --x", agents).mode, "custom");
  assert.equal(resolveCommand("my-cli --x", agents).command, "my-cli --x");
  assert.equal(resolveCommand("jcode", []).mode, "custom");
});

test("a command is built from the agent's launch arguments, quoting any that contain spaces", () => {
  assert.equal(commandFor({ ...sample, args: "" }), "opencode");
  assert.equal(commandFor({ ...sample, agent: { key: "x", name: "X", argv: ["x", "--dir", "/my path"] }, args: "-v" }), "x --dir '/my path' -v");
  assert.equal(commandFor({ ...sample, mode: "custom", command: "  my-cli --x " }), "my-cli --x");
});

test("validation explains the bot name rules, missing agents and line breaks", () => {
  assert.deepEqual(validateBot(sample, true), {});
  for (const id of ["", "Has Space", "-leading", "UPPER", "x".repeat(33), "a/b"]) assert.ok(validateBot({ ...sample, id }, true).id, id);
  assert.deepEqual(validateBot({ ...sample, id: "Whatever" }, false), {});
  assert.ok(validateBot({ ...sample, agent: null }, true).agent);
  assert.ok(validateBot({ ...sample, mode: "custom", command: " " }, true).command);
  assert.ok(validateBot({ ...sample, description: "two\nlines" }, true).description);
  assert.ok(validateBot({ ...sample, args: "a\nb" }, true).args);
});

test("creating a bot writes its template and a memory folder, and reading returns the same bot", async (t) => {
  const d = await dirs(t);
  const saved = await saveBot(d, { draft: sample });
  assert.equal(saved.id, "code-helper");
  assert.equal(await readFile(join(d.templates, "code-helper.md"), "utf8"), renderBot(sample));
  assert.match(await readFile(join(d.bots, "code-helper", "memory.md"), "utf8"), /code-helper Memory/);
  const read = await readBot(d, "code-helper");
  assert.equal(read.revision, saved.revision);
  assert.equal(read.draft.command, "opencode --model provider/model");
});

test("two bots cannot share a name, even when created at the same moment or when only a memory folder exists", async (t) => {
  const d = await dirs(t);
  const results = await Promise.all([saveBot(d, { draft: sample }), saveBot(d, { draft: sample })]);
  assert.equal(results.filter((r) => r.id).length, 1);
  assert.equal(results.filter((r) => r.errors?.id).length, 1);
  await mkdir(join(d.bots, "folder-only"), { recursive: true });
  assert.ok((await saveBot(d, { draft: { ...sample, id: "folder-only" } })).errors.id);
  assert.deepEqual(await readdir(d.templates), ["code-helper.md"]);
});

test("saving a stale form does not overwrite changes made to the file, and the name cannot change on edit", async (t) => {
  const d = await dirs(t);
  const saved = await saveBot(d, { draft: sample });
  const renamed = await saveBot(d, { id: saved.id, revision: saved.revision, draft: { ...sample, id: "other", description: "Edited" } });
  assert.equal(renamed.id, "code-helper");
  assert.deepEqual(await readdir(d.templates), ["code-helper.md"]);
  assert.match(await readFile(join(d.templates, "code-helper.md"), "utf8"), /description: Edited/);
  await writeFile(join(d.templates, "code-helper.md"), "Externally edited");
  await assert.rejects(saveBot(d, { id: saved.id, revision: renamed.revision, draft: sample }), /changed on disk/);
  assert.equal(await readFile(join(d.templates, "code-helper.md"), "utf8"), "Externally edited");
});

test("deleting a bot archives its template and memory so it leaves the list, and its name can be reused", async (t) => {
  const d = await dirs(t);
  const saved = await saveBot(d, { draft: sample });
  await writeFile(join(d.bots, "code-helper", "memory.md"), "remember this");
  await deleteBot(d, saved);
  assert.deepEqual(await readdir(d.templates), []);
  assert.deepEqual((await readdir(d.bots)).filter((name) => !name.startsWith(".")), []);
  const [copy] = await readdir(join(d.bots, ".deleted", "code-helper"));
  assert.match(await readFile(join(d.bots, ".deleted", "code-helper", copy, "template.md"), "utf8"), /name: code-helper/);
  assert.equal(await readFile(join(d.bots, ".deleted", "code-helper", copy, "bot-folder", "memory.md"), "utf8"), "remember this");
  assert.equal((await saveBot(d, { draft: sample })).id, "code-helper");
});

test("deletion refuses to remove a bot that changed after it was opened", async (t) => {
  const d = await dirs(t);
  const saved = await saveBot(d, { draft: sample });
  await writeFile(join(d.templates, "code-helper.md"), "Changed");
  await assert.rejects(deleteBot(d, saved), /changed on disk/);
  assert.equal(await readFile(join(d.templates, "code-helper.md"), "utf8"), "Changed");
});
