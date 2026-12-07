import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AutomationStore } from "../automations/lib/store.ts";

// The sidebar mods watch data/automations and redraw the whole window on every write there,
// so a heartbeat alone must not rewrite state.json.
test("state.json is rewritten only when more than the heartbeat changed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "canopy-heartbeat-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "automations");
  await mkdir(dir, { recursive: true });
  const store = new AutomationStore(dir);

  assert.equal(await store.writeSnapshot({ heartbeatAt: 1, paused: false }), true);
  const first = await stat(store.stateFile);
  assert.equal(await store.writeSnapshot({ heartbeatAt: 2, paused: false }), false);
  assert.equal((await stat(store.stateFile)).mtimeMs, first.mtimeMs);
  assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).heartbeatAt, 1);

  assert.equal(await store.writeSnapshot({ heartbeatAt: 3, paused: true }), true);
  assert.deepEqual(JSON.parse(await readFile(store.stateFile, "utf8")), { heartbeatAt: 3, paused: true });
});

test("the heartbeat lives beside the watched data folder, not in it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "canopy-heartbeat-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "automations");
  await mkdir(dir, { recursive: true });
  const store = new AutomationStore(dir);

  assert.equal(store.heartbeatFile, join(root, "automations-heartbeat"));
  await store.writeHeartbeat(1234);
  assert.equal((await readFile(store.heartbeatFile, "utf8")).trim(), "1234");
});
