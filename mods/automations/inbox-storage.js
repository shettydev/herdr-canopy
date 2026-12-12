// Runs in Bun: Herdr's mod `fs` can't rename, and inbox-state.json must never be read half
// written (the runner takes an unreadable file as empty and would write that back).
import { readFile, rename, writeFile } from "node:fs/promises";
import { applyInboxChange } from "./inbox-model.js";

export async function writeInboxChange(file, runId, change, now = Date.now()) {
  let raw = null;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const next = applyInboxChange(raw, runId, change, now);
  const tmp = `${file}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify(next, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

if (import.meta.main) {
  const [, , file, runId, change] = process.argv;
  try {
    await writeInboxChange(file, runId, change);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
