// Runs in Bun: bot templates live outside the app folder, which Herdr's own file API can't write.
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadBot, renderBot, validateBot } from "./bot-model.js";

const revision = (raw) => createHash("sha256").update(raw).digest("hex");

function botId(id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) throw new Error("Invalid bot name.");
  return id;
}

async function exists(path) {
  return stat(path).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

async function readCurrent(path, expectedRevision) {
  const raw = await readFile(path, "utf8");
  if (revision(raw) !== expectedRevision) throw new Error("This bot changed on disk. Reopen it before continuing.");
  return raw;
}

export async function readBot(dirs, id) {
  const raw = await readFile(join(dirs.templates, `${botId(id)}.md`), "utf8");
  return { draft: loadBot(raw, id).draft, revision: revision(raw) };
}

export async function saveBot(dirs, request) {
  const creating = !request.id;
  const errors = validateBot(request.draft, creating);
  if (Object.keys(errors).length) return { errors };
  await mkdir(dirs.templates, { recursive: true });

  if (!creating) {
    // The name is the file name that automations and memory refer to, so it never changes.
    const id = botId(request.id);
    const path = join(dirs.templates, `${id}.md`);
    const original = loadBot(await readCurrent(path, request.revision), id);
    if (!original.draft) throw new Error("Open this configuration in the Markdown editor.");
    const raw = renderBot({ ...request.draft, id }, original);
    const temporary = join(dirs.templates, `.bot-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, raw, { flag: "wx" });
      await readCurrent(path, request.revision);
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
    return { id, revision: revision(raw) };
  }

  const { id } = request.draft;
  const taken = { errors: { id: `A bot named “${id}” already exists.` } };
  // A memory folder alone is already listed as a bot, so it counts as taken too.
  if (await exists(join(dirs.bots, id))) return taken;
  const raw = renderBot(request.draft);
  const temporary = join(dirs.templates, `.bot-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, raw, { flag: "wx" });
    try {
      await link(temporary, join(dirs.templates, `${id}.md`));
    } catch (error) {
      if (error.code === "EEXIST") return taken;
      throw error;
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
  await mkdir(join(dirs.bots, id), { recursive: true });
  await writeFile(join(dirs.bots, id, "memory.md"), `# ${id} Memory\n\nLasting notes learned across runs.\n`, { flag: "wx" }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  return { id, revision: revision(raw) };
}

// Moves the template and memory folder into bots/.deleted/<id>/<copy>/ so nothing is lost.
export async function deleteBot(dirs, request) {
  const id = botId(request.id);
  const path = join(dirs.templates, `${id}.md`);
  await readCurrent(path, request.revision);
  const archive = join(dirs.bots, ".deleted", id, randomUUID());
  await mkdir(archive, { recursive: true });
  await readCurrent(path, request.revision);
  await rename(path, join(archive, "template.md"));
  if (await exists(join(dirs.bots, id))) await rename(join(dirs.bots, id), join(archive, "bot-folder"));
}

if (import.meta.main) {
  const [, , operation, templates, bots, argument] = process.argv;
  const dirs = { templates, bots };
  try {
    if (operation === "read") console.log(JSON.stringify(await readBot(dirs, argument)));
    else {
      const request = JSON.parse(await readFile(argument, "utf8"));
      if (operation === "save") console.log(JSON.stringify(await saveBot(dirs, request)));
      if (operation === "delete") {
        await deleteBot(dirs, request);
        console.log("{}");
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
