import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ActionModule, HcTerminalSnapshot, ModuleContext, Outcome, RunHandle, TriggerEvent } from "../../lib/types.ts";
import { expandTilde, isHerdrAppRunning, resolveSpaceAndTab, shellQuote, stripAnsi } from "../../lib/hc.ts";
import { createPerRunWorktree } from "../../lib/worktree.ts";
import { parseDurationMs } from "../../lib/yaml.ts";
import { parseResultMarkdown } from "./bot.ts";

function sanitizeTerminalName(s: string): string {
  const clean = s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (clean || "cmd").slice(0, 32);
}

const commandAction: ActionModule = {
  kind: "action",
  id: "command",

  async run(ctx: ModuleContext, cfg: Record<string, unknown>, event: TriggerEvent): Promise<RunHandle> {
    const rawCmd = cfg.command;
    if (!rawCmd || (Array.isArray(rawCmd) && rawCmd.length === 0)) {
      return {
        done: Promise.resolve({
          status: "error",
          summary: "Command action is missing `command`",
          source: "runner",
        }),
      };
    }

    const runId = ctx.runId || `run-${Date.now()}`;
    const runDir = ctx.runDir || path.join(ctx.dataDir, "runs", runId);
    const resultPath = path.join(runDir, "result.md");
    const exitFile = path.join(runDir, "exit_code");
    const machine = ctx.automation.target.machine || null;
    const timeoutMs = parseDurationMs(ctx.automation.guards.timeout, 15 * 60_000);

    let cwd = ctx.automation.target.folder
      ? expandTilde(ctx.automation.target.folder)
      : event.sourceCwd
        ? expandTilde(event.sourceCwd)
        : expandTilde("~");

    let worktreePath: string | null = null;
    let branch: string | null = null;
    if (ctx.automation.target.worktree === "per-run" || ctx.automation.target.worktree === true) {
      try {
        const wt = await createPerRunWorktree({
          folder: cwd,
          automationId: ctx.automation.id,
          runId,
          machine,
        });
        if (wt) {
          worktreePath = wt.worktreePath;
          branch = wt.branch;
          cwd = wt.worktreePath;
        }
      } catch (e) {
        ctx.log.warn("command worktree failed; using target folder", { error: String(e) });
      }
    }

    const { spaceId, tabId } = await resolveSpaceAndTab({
      folder: cwd,
      spaceHint: ctx.automation.target.space || event.sourceSpace || null,
      machine,
    });

    const cmdString = Array.isArray(rawCmd)
      ? rawCmd.map((a) => shellQuote(String(a))).join(" ")
      : String(rawCmd);

    // Run in an interactive login shell that records its exit code and stays open so you can inspect/take over
    const wrapped = [
      `export HERDR_RUN_DIR=${shellQuote(runDir)}`,
      `export HERDR_RUN_ID=${shellQuote(runId)}`,
      `export HERDR_AUTOMATION_ID=${shellQuote(ctx.automation.id)}`,
      `${cmdString}; __rc=$?`,
      `printf '%s' "$__rc" > ${shellQuote(exitFile)}`,
      `echo ""`,
      `echo "[herdr automation finished · exit $__rc]"`,
      `exec \${SHELL:-/bin/zsh} -li`,
    ].join("; ");

    const chainDepth = Number(event.chainDepth ?? 0);
    const termName = sanitizeTerminalName(`cmd-${ctx.automation.id}-${runId.slice(-4)}`);
    const hcArgs = [
      "run",
      "--bg",
      "--keep",
      "--no-parent",
      "--no-notify",
      "--json",
      "--name",
      termName,
      "--cwd",
      cwd,
      "--label",
      `herdr.space=${spaceId}`,
      "--label",
      `herdr.tab=${tabId}`,
      "--label",
      `herdr.run=${runId}`,
      "--label",
      `herdr.automation=${ctx.automation.id}`,
      "--label",
      `herdr.chain_depth=${chainDepth}`,
    ];
    if (machine) hcArgs.push("--on", machine);
    hcArgs.push("--", "/bin/zsh", "-lic", wrapped);

    const launched = await ctx.hc(hcArgs, { timeout: 30_000 });
    if (launched.code !== 0) {
      return {
        worktreePath,
        branch,
        done: Promise.resolve({
          status: "error",
          summary: `Failed to start command: ${(launched.stderr || launched.stdout).trim().slice(0, 200)}`,
          source: "runner",
        }),
      };
    }

    let address: string | null = null;
    try {
      const parsed = JSON.parse(launched.stdout || "{}");
      address = parsed.address || parsed.terminal || null;
    } catch {}

    if (!address) {
      return {
        worktreePath,
        branch,
        done: Promise.resolve({
          status: "error",
          summary: "Command started without a terminal address",
          source: "runner",
        }),
      };
    }

    isHerdrAppRunning()
      .then((open) => {
        if (!open) return;
        const tabLabel = `⚡ ${ctx.automation.name}`.slice(0, 36);
        setTimeout(() => {
          ctx.exec("herdr-app", ["do", "tab.rename", "--id", tabId, "--name", tabLabel], { timeout: 5_000 }).catch(() => {});
        }, 1200);
      })
      .catch(() => {});

    const done = new Promise<Outcome>((resolve) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = async (exitCode: number | null, timedOut = false) => {
        if (settled) return;
        settled = true;
        if (pollTimer) clearInterval(pollTimer);
        if (timeoutTimer) clearTimeout(timeoutTimer);

        try {
          const text = await fs.readFile(resultPath, "utf8");
          if (text.trim()) {
            const parsed = parseResultMarkdown(text);
            resolve({
              status: parsed.status,
              summary: parsed.summary,
              details: parsed.details,
              resultPath,
              exitCode,
              source: "result-file",
            });
            return;
          }
        } catch {}

        let excerpt = "";
        try {
          const rd = await ctx.hc(["read", "--lines", "60", address!], { timeout: 10_000 });
          if (rd.code === 0) {
            excerpt = stripAnsi(rd.stdout)
              .split("\n")
              .filter((l) => l.trim() && !l.includes("[herdr automation finished"))
              .slice(-20)
              .join("\n");
          }
        } catch {}

        const status = timedOut ? "error" : exitCode && exitCode !== 0 ? "error" : "report";
        const lastLine = excerpt.split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0];
        const summary = timedOut
          ? `Command timed out after ${Math.round(timeoutMs / 60_000)}m`
          : exitCode && exitCode !== 0
            ? `Exited with code ${exitCode}${lastLine ? ` — ${lastLine.slice(0, 120)}` : ""}`
            : lastLine?.slice(0, 180) || "Command completed (exit 0)";

        await fs.writeFile(
          resultPath,
          `STATUS: ${status}\n\n${summary}\n\n${excerpt ? "```\n" + excerpt.slice(-2000) + "\n```\n" : ""}`,
          "utf8",
        ).catch(() => {});

        resolve({
          status,
          summary,
          details: excerpt,
          resultPath,
          exitCode,
          source: "screen-fallback",
        });
      };

      pollTimer = setInterval(async () => {
        if (settled) return;
        try {
          const rcRaw = await fs.readFile(exitFile, "utf8").catch(() => null);
          if (rcRaw !== null) {
            const rc = Number(rcRaw.trim());
            finish(Number.isFinite(rc) ? rc : 0, false);
            return;
          }
          const g = await ctx.hc(["get", address!, "--json"], { timeout: 8_000 });
          if (g.code === 0) {
            const snap = JSON.parse(g.stdout || "{}") as HcTerminalSnapshot;
            if (snap.state === "finished") finish(snap.exit_code ?? 0, false);
          }
        } catch {}
      }, 1500);

      timeoutTimer = setTimeout(() => finish(124, true), timeoutMs);
    });

    return { terminal: address, space: spaceId, tab: tabId, worktreePath, branch, done };
  },
};

export default commandAction;
