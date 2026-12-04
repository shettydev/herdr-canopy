// Worktree-per-run helper matching Herdr's shipped `worktree` mod convention:
// `<worktrees.directory>/<repo>/<branch-slug>` (default `~/.herdr/worktrees`).
// This ensures the Canopy Trees panel displays bot work automatically.

import * as fs from "node:fs/promises";
import * as path from "node:path";
import { APP_HOME, expandTilde, runExec } from "./hc.ts";

function slugify(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "run";
}

export async function getWorktreesRoot(): Promise<string> {
  try {
    const raw = await fs.readFile(path.join(APP_HOME, "settings.json"), "utf8");
    const parsed = JSON.parse(raw);
    const dir = parsed?.worktrees?.directory;
    if (typeof dir === "string" && dir.trim()) {
      return expandTilde(dir.trim()).replace(/\/+$/, "");
    }
  } catch {}
  return expandTilde("~/.herdr/worktrees");
}

export interface WorktreeInfo {
  worktreePath: string;
  branch: string;
  repoRoot: string;
  repoName: string;
}

export async function createPerRunWorktree(opts: {
  folder: string;
  automationId: string;
  runId: string;
  machine?: string | null;
}): Promise<WorktreeInfo | null> {
  const cwd = expandTilde(opts.folder);
  const top = await runExec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], {
    cwd,
    on: opts.machine,
    timeout: 15_000,
  });
  if (top.code !== 0) return null; // Not a git repo
  const common = await runExec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd,
    on: opts.machine,
    timeout: 15_000,
  });
  const repoRoot = top.stdout.trim();
  const commonDir = common.code === 0 ? common.stdout.trim() : `${repoRoot}/.git`;
  const baseDir = commonDir.endsWith("/.git") ? commonDir.slice(0, -5) : commonDir;
  const repoName = path.basename(baseDir).replace(/\.git$/, "");

  const shortRun = opts.runId.slice(-6);
  const branch = `auto/${slugify(opts.automationId)}/${shortRun}`;
  const folderSlug = slugify(branch);
  const root = await getWorktreesRoot();
  const worktreePath = `${root}/${repoName}/${folderSlug}`;

  if (!opts.machine) {
    await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  } else {
    await runExec("mkdir", ["-p", path.dirname(worktreePath)], { on: opts.machine, timeout: 10_000 });
  }

  const add = await runExec("git", ["worktree", "add", "-b", branch, worktreePath, "HEAD"], {
    cwd: repoRoot,
    on: opts.machine,
    timeout: 30_000,
  });
  if (add.code !== 0) {
    throw new Error(`git worktree add failed: ${add.stderr || add.stdout}`);
  }
  return { worktreePath, branch, repoRoot, repoName };
}
