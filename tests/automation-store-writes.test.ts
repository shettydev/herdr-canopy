import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AutomationStore } from "../automations/lib/store.ts";

async function freshStore(t: { after: (fn: () => unknown) => void }) {
  const root = await mkdtemp(join(tmpdir(), "canopy-store-writes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "automations");
  await mkdir(dir, { recursive: true });
  return new AutomationStore(dir);
}

// At startup a schedule trigger reports its next fire time with its own snapshot write while
// start() writes one too. Both named their temp file after Date.now(); in the same millisecond
// the second rename found the file already moved and the runner died with ENOENT.
test("snapshot writes in the same millisecond both land, in the order they were made", async (t) => {
  const store = await freshStore(t);
  const realNow = Date.now;
  Date.now = () => 1_797_067_035_618;
  t.after(() => { Date.now = realNow; });

  await Promise.all([
    store.writeSnapshot({ heartbeatAt: 1, nextFireAt: 1 }),
    store.writeSnapshot({ heartbeatAt: 1, nextFireAt: 2 }),
    store.writeSnapshot({ heartbeatAt: 1, nextFireAt: 3 }),
  ]);
  assert.equal(JSON.parse(await readFile(store.stateFile, "utf8")).nextFireAt, 3);
  assert.deepEqual(await readdir(store.dataDir), ["state.json"], "no temporary files left behind");
});

test("config and inbox writes in the same millisecond both land", async (t) => {
  const store = await freshStore(t);
  const realNow = Date.now;
  Date.now = () => 1_797_067_035_618;
  t.after(() => { Date.now = realNow; });

  await Promise.all([
    store.writeConfig({ paused: true, maxConcurrency: 2, keepTabs: 15 }),
    store.writeConfig({ paused: false, maxConcurrency: 2, keepTabs: 15 }),
    store.writeInboxState({ read: { a: 1 }, archived: {} }),
    store.writeInboxState({ read: { b: 1 }, archived: {} }),
  ]);
  assert.deepEqual((await readdir(store.dataDir)).sort(), ["config.json", "inbox-state.json"]);
});
