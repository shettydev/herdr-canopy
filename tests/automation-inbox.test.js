import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { applyInboxChange, withInboxState } from "../mods/automations/inbox-model.js";
import { writeInboxChange } from "../mods/automations/inbox-storage.js";

test("archiving marks a run read and archived, restoring keeps it read", () => {
  const archived = applyInboxChange({ read: { a: 1 }, archived: {} }, "b", "archive", 50);
  assert.deepEqual(archived, { read: { a: 1, b: 50 }, archived: { b: 50 } });

  const restored = applyInboxChange(archived, "b", "unarchive", 60);
  assert.deepEqual(restored, { read: { a: 1, b: 50 }, archived: {} });

  assert.deepEqual(applyInboxChange(null, "c", "read", 70), { read: { c: 70 }, archived: {} });
  assert.throws(() => applyInboxChange({}, "c", "delete"), /Unknown inbox change/);
  assert.throws(() => applyInboxChange({}, "", "archive"), /run/);
});

test("the inbox file decides each item's flags, whatever the runner's snapshot says", () => {
  const state = {
    paused: false,
    inbox: [
      { runId: "a", read: false, archived: false },
      { runId: "b", read: true, archived: true },
    ],
  };
  const shown = withInboxState(state, { read: { a: 5, b: 3 }, archived: { a: 5 } });
  assert.deepEqual(shown.inbox, [
    { runId: "a", read: true, archived: true },
    { runId: "b", read: true, archived: false },
  ]);
  assert.equal(shown.paused, false);
  assert.equal(state.inbox[0].archived, false, "the snapshot itself is left alone");
  assert.equal(withInboxState(state, null), state, "no inbox file: the snapshot's flags stand");
});

// The bug: the X button only queued a command for the runner, so with the runner stopped
// nothing happened. The inbox file must change on its own, and never be left half written.
test("archiving writes inbox-state.json directly, keeping every other entry", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-inbox-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "inbox-state.json");

  await writeInboxChange(file, "r-new-1", "archive", 100);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { read: { "r-new-1": 100 }, archived: { "r-new-1": 100 } });

  await writeFile(file, JSON.stringify({ read: { old: 1 }, archived: { old: 1 } }));
  await writeInboxChange(file, "r-new-2", "archive", 200);
  await writeInboxChange(file, "old", "unarchive", 300);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), {
    read: { old: 1, "r-new-2": 200 },
    archived: { "r-new-2": 200 },
  });
  assert.deepEqual(await readdir(dir), ["inbox-state.json"], "no temporary files left behind");
});
