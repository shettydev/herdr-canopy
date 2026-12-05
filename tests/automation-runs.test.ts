import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AutomationStore } from "../automations/lib/store.ts";
import type { RunRecord } from "../automations/lib/types.ts";

test("deleting a finished run erases its folder and persists an entry for run limits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "canopy-delete-run-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new AutomationStore(dir);
  await store.init();
  const runDir = await store.createRunDir("r-test-1");
  const resultPath = join(runDir, "result.md");
  const run: RunRecord = {
    id: "r-test-1", automationId: "report", automationName: "Report", trigger: "schedule",
    startedAt: 123, finishedAt: 456, chainDepth: 0, state: "finished", runDir, resultPath,
    outcome: { status: "report", summary: "A previous result", resultPath },
  };
  await store.appendRun(run);
  await writeFile(resultPath, "report");
  await writeFile(join(runDir, "prompt.md"), "prompt");
  const otherPath = join(await store.createRunDir("r-test-2"), "result.md");
  await writeFile(otherPath, "another report");

  await assert.rejects(store.deleteRun({ ...run, state: "running" }), /finished/);
  await assert.rejects(store.deleteRun({ ...run, id: "../runs" }), /Invalid/);
  await assert.rejects(store.deleteRun({ ...run, runDir: dir }), /Invalid/);
  assert.equal(await readFile(resultPath, "utf8"), "report");

  const deleted = await store.deleteRun(run);
  await assert.rejects(readFile(resultPath), { code: "ENOENT" });
  await assert.rejects(readFile(join(runDir, "prompt.md")), { code: "ENOENT" });
  assert.equal(await readFile(otherPath, "utf8"), "another report");
  assert.deepEqual(await new AutomationStore(dir).loadRuns(), [deleted]);
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.startedAt, run.startedAt);
  assert.equal(deleted.outcome?.status, run.outcome?.status);
  assert.equal(deleted.resultPath, null);
  assert.deepEqual(await store.deleteRun(deleted), deleted);
});
