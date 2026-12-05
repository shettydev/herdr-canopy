// Runs in Bun so the editor and runner read the same automation format.
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadDraft, renderMarkdown, validateDraft } from "./form-model.js";

function revision(raw) {
  return createHash("sha256").update(raw).digest("hex");
}

function ruleFile(name) {
  if (typeof name !== "string" || !/^[^/\\]+\.md$/.test(name) || name.toLowerCase() === "readme.md") {
    throw new Error("Invalid automation filename.");
  }
  return name;
}

export async function readRules(dir, parser) {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const rules = await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name.toLowerCase() !== "readme.md")
    .map(async ({ name }) => {
      const id = name.slice(0, -3);
      const file = join(dir, name);
      try {
        const raw = await readFile(file, "utf8");
        if (!parser) return { id, file, name: id, enabled: false, parseError: "Automation parser is unavailable" };
        const { body, rawFrontmatter, ...rule } = parser.parseAutomationMarkdown(id, file, raw);
        return rule;
      } catch (error) {
        if (error.code === "ENOENT") return null;
        return { id, file, name: id, enabled: false, parseError: "Could not read this file" };
      }
    }));
  return rules.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

async function readRule(dir, file, parser) {
  const raw = await readFile(join(dir, ruleFile(file)), "utf8");
  const loaded = parser ? loadDraft(raw, file.slice(0, -3), parser) : null;
  return { draft: loaded?.draft ?? null, machine: loaded?.rule?.target.machine ?? null, revision: revision(raw) };
}

async function readCurrent(path, expectedRevision) {
  const raw = await readFile(path, "utf8");
  if (revision(raw) !== expectedRevision) {
    throw new Error("This automation changed on disk. Reopen it before continuing.");
  }
  return raw;
}

export async function deleteRule(dir, request) {
  const file = ruleFile(request.file);
  const path = join(dir, file);
  const archive = join(dir, ".deleted", file);
  await readCurrent(path, request.revision);
  await mkdir(archive, { recursive: true });
  await readCurrent(path, request.revision);
  await rename(path, join(archive, `${randomUUID()}.md`));
}

export async function saveRule(dir, request, parser) {
  const { draft } = request;
  const errors = validateDraft(draft, parser);
  if (Object.keys(errors).length) return { errors };
  await mkdir(dir, { recursive: true });
  const temporary = join(dir, `.automation-${randomUUID()}.tmp`);
  try {
    if (request.file) {
      const file = ruleFile(request.file);
      const path = join(dir, file);
      const original = loadDraft(await readCurrent(path, request.revision), file.slice(0, -3), parser);
      if (!original.draft) throw new Error("Open this configuration in the Markdown editor.");
      const raw = renderMarkdown(draft, original);
      await writeFile(temporary, raw, { flag: "wx" });
      await readCurrent(path, request.revision);
      await rename(temporary, path);
      return { file, revision: revision(raw) };
    }

    const raw = renderMarkdown({ ...draft, enabled: false });
    const slug = draft.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
    const base = !slug || slug === "readme" ? "automation" : slug;
    await writeFile(temporary, raw, { flag: "wx" });
    const deleted = new Set(await readdir(join(dir, ".deleted")).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    }));
    for (let suffix = 1; ; suffix++) {
      const file = `${base}${suffix === 1 ? "" : `-${suffix}`}.md`;
      if (deleted.has(file)) continue;
      try {
        await link(temporary, join(dir, file));
        return { file, revision: revision(raw) };
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

if (import.meta.main) {
  const [, , operation, dir, argument] = process.argv;
  try {
    const parser = await import(join(dir, "lib", "yaml.ts")).catch(() => null);
    if (operation === "list") console.log(JSON.stringify(await readRules(dir, parser)));
    if (operation === "read") console.log(JSON.stringify(await readRule(dir, argument, parser)));
    if (operation === "save" || operation === "delete") {
      const request = JSON.parse(await readFile(argument, "utf8"));
      if (operation === "save") console.log(JSON.stringify(await saveRule(dir, request, parser)));
      else {
        await deleteRule(dir, request);
        console.log("{}");
      }
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
