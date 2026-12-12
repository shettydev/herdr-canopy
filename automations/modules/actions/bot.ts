import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {
  ActionModule,
  HcTerminalSnapshot,
  ModuleContext,
  Outcome,
  OutcomeStatus,
  RunHandle,
  TriggerEvent,
} from "../../lib/types.ts";
import {
  detectTerminalSession,
  enrichedEnv,
  expandTilde,
  extractTerminalStatus,
  isHerdrAppRunning,
  resolveSpaceAndTab,
  shellQuote,
  stripAnsi,
} from "../../lib/hc.ts";
import { createPerRunWorktree } from "../../lib/worktree.ts";
import { parseDurationMs, parseFrontmatter } from "../../lib/yaml.ts";

function missingExecutable(result: { code: number; stderr: string; stdout: string }): boolean {
  if (result.code === 0) return false;
  try {
    const { error } = JSON.parse((result.stderr || result.stdout).trim());
    return error?.kind === "spawn_failed" && /\bos error 2\b/.test(error.message);
  } catch {
    return false;
  }
}

function parseAgent(raw: unknown): { key: string; name: string; argv: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const { key, name, argv } = raw as Record<string, unknown>;
  if (typeof key !== "string" || !key.trim() || typeof name !== "string" || !name.trim()) return null;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((arg) => typeof arg === "string") || !String(argv[0]).trim()) {
    return null;
  }
  return { key: key.trim(), name: name.trim(), argv: argv as string[] };
}

function sanitizeTerminalName(s: string): string {
  const clean = s.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (clean || "auto").slice(0, 32);
}

export function parseResultMarkdown(text: string): {
  status: OutcomeStatus;
  summary: string;
  details: string;
  memoryNote?: string;
} {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let status: OutcomeStatus = "report";
  const bodyLines: string[] = [];
  const memoryLines: string[] = [];
  let inMemory = false;

  for (const line of lines) {
    const statusMatch = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?STATUS(?:\*\*)?\s*:\s*([a-zA-Z_-]+)/i);
    if (statusMatch) {
      const val = statusMatch[1].toLowerCase();
      if (val === "nothing" || val === "none" || val === "ok" || val === "noop") status = "nothing";
      else if (val === "needs-you" || val === "needs_you" || val === "blocked" || val === "attention") status = "needs-you";
      else if (val === "error" || val === "failed") status = "error";
      else status = "report";
      continue;
    }
    if (/^\s*(?:#{1,3}\s*memory\b|MEMORY\s*:)/i.test(line)) {
      inMemory = true;
      const inline = line.replace(/^\s*(?:#{1,3}\s*memory\b|MEMORY\s*:)\s*/i, "").trim();
      if (inline) memoryLines.push(inline);
      continue;
    }
    if (inMemory) memoryLines.push(line);
    else bodyLines.push(line);
  }

  const details = bodyLines.join("\n").trim();
  const firstMeaningful = bodyLines
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s*/, "").trim())
    .find((l) => l.length > 0);
  const summary = firstMeaningful
    ? firstMeaningful.slice(0, 200)
    : status === "nothing"
      ? "Nothing to report"
      : status === "needs-you"
        ? "Needs your attention"
        : "Run completed";

  const memoryNote = memoryLines.join("\n").trim() || undefined;
  return { status, summary, details, memoryNote };
}

async function readBotTemplate(coreHome: string, botId: string): Promise<{
  exists: boolean;
  file: string;
  command: string;
  readonly: boolean;
  body: string;
}> {
  const file = path.join(coreHome, "templates", `${botId}.md`);
  try {
    const raw = await fs.readFile(file, "utf8");
    const { data, body } = parseFrontmatter(raw);
    const command = typeof data.command === "string" ? data.command.trim() : "";
    const readonly = Boolean(data.readonly);
    return { exists: true, file, command, readonly, body };
  } catch {
    return { exists: false, file, command: "", readonly: false, body: "" };
  }
}

async function readBotMemory(appHome: string, botId: string): Promise<{ file: string; text: string }> {
  const dir = path.join(appHome, "bots", botId);
  const file = path.join(dir, "memory.md");
  await fs.mkdir(dir, { recursive: true });
  try {
    const text = (await fs.readFile(file, "utf8")).trim();
    return { file, text };
  } catch {
    return { file, text: "" };
  }
}

async function appendBotMemory(file: string, automationName: string, note: string): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const entry = `\n## ${stamp} — ${automationName}\n${note.trim()}\n`;
  await fs.appendFile(file, entry, "utf8");
}

async function readBotState(appHome: string, botId: string): Promise<Record<string, any>> {
  try {
    return JSON.parse(await fs.readFile(path.join(appHome, "bots", botId, "state.json"), "utf8"));
  } catch {
    return {};
  }
}

async function writeBotState(appHome: string, botId: string, state: Record<string, any>): Promise<void> {
  const dir = path.join(appHome, "bots", botId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "state.json"), JSON.stringify(state, null, 2) + "\n", "utf8");
}

async function collectEventContext(ctx: ModuleContext, event: TriggerEvent): Promise<string> {
  const parts: string[] = [];
  parts.push("## Triggering Agent Event");
  if (event.sourceTerminal) parts.push(`- Terminal: ${event.sourceTerminal}`);
  if (event.sourceSpaceName || event.sourceSpace) {
    parts.push(`- Space: ${event.sourceSpaceName || event.sourceSpace}`);
  }
  if (event.sourceApp) parts.push(`- Agent: ${event.sourceApp}`);
  if (event.sourceTitle) parts.push(`- Title: ${event.sourceTitle}`);
  if (event.sourceCwd) parts.push(`- Folder: ${event.sourceCwd}`);

  if (event.sourceCwd) {
    const st = await ctx.exec("git", ["status", "-sb"], { cwd: event.sourceCwd, timeout: 10_000 }).catch(() => null);
    if (st && st.code === 0 && st.stdout.trim()) {
      parts.push("\n### Git status\n```\n" + st.stdout.trim().slice(0, 1500) + "\n```");
    }
    const diff = await ctx.exec("git", ["diff", "--stat"], { cwd: event.sourceCwd, timeout: 10_000 }).catch(() => null);
    if (diff && diff.code === 0 && diff.stdout.trim()) {
      parts.push("\n### Working tree diff stat\n```\n" + diff.stdout.trim().slice(0, 1500) + "\n```");
    }
  }

  if (event.sourceTerminal) {
    const screen = await ctx.hc(["read", "--lines", "50", event.sourceTerminal], { timeout: 10_000 }).catch(() => null);
    if (screen && screen.code === 0 && screen.stdout.trim()) {
      const cleaned = stripAnsi(screen.stdout).trim();
      const tail = cleaned.split("\n").slice(-45).join("\n");
      if (tail) {
        parts.push("\n### Recent terminal output\n```\n" + tail.slice(-3000) + "\n```");
      }
    }
  }
  return parts.join("\n");
}

function buildPrompt(opts: {
  body: string;
  runDir: string;
  resultPath: string;
  memoryFile: string;
  memoryText: string;
  eventContext: string;
  automationName: string;
  isReusedSession: boolean;
}): string {
  const expandedBody = opts.body.replace(/\$HERDR_RUN_DIR\b|\$\{HERDR_RUN_DIR\}/g, opts.runDir);
  const sections: string[] = [];

  if (opts.isReusedSession) {
    sections.push(`[Herdr Automation: ${opts.automationName}]`);
  }
  if (expandedBody) sections.push(expandedBody);
  if (opts.eventContext) sections.push(opts.eventContext);
  if (opts.memoryText && !opts.isReusedSession) {
    sections.push(`## Bot Memory (${opts.memoryFile})\n${opts.memoryText.slice(-3000)}`);
  }

  sections.push(
    [
      "## Automation Result Convention",
      `When finished, write your concise result to: ${opts.resultPath}`,
      "The first line MUST be one of:",
      "- `STATUS: nothing` (if there is nothing worth acting on)",
      "- `STATUS: report` (if you have findings/output to review)",
      "- `STATUS: needs-you` (if you need a human decision or intervention)",
      "Followed by a concise Markdown summary.",
      ...(opts.memoryFile
        ? [`If you learned lasting context for future runs, append a brief note to ${opts.memoryFile} (or include a \`## Memory\` section in result.md).`]
        : []),
    ].join("\n"),
  );

  return sections.join("\n\n");
}

async function waitForBotCompletion(opts: {
  ctx: ModuleContext;
  address: string;
  resultPath: string;
  initialTurn: number;
  timeoutMs: number;
}): Promise<Outcome> {
  const { ctx, address, resultPath, initialTurn, timeoutMs } = opts;
  const startedAt = Date.now();
  let sawWorking = false;
  let lastStatus: string | null = null;
  let settled = false;
  let resultDetectedAt: number | null = null;

  return new Promise<Outcome>((resolve) => {
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let unsub = () => {};

    const finish = async (reason: "completed" | "blocked" | "exited" | "timeout", exitCode?: number | null) => {
      if (settled) return;
      settled = true;
      unsub();
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);

      // Give a tiny grace moment for file flush
      await Bun.sleep(400);

      // 1. Check result.md first
      try {
        const text = await fs.readFile(resultPath, "utf8");
        if (text.trim()) {
          const parsed = parseResultMarkdown(text);
          if (reason === "blocked" && parsed.status === "report") parsed.status = "needs-you";
          resolve({
            status: parsed.status,
            summary: parsed.summary,
            details: parsed.details,
            resultPath,
            exitCode: exitCode ?? null,
            source: "result-file",
          });
          return;
        }
      } catch {}

      // 2. Fallback: summarize from `hc read --lines 80 <address>`
      let excerpt = "";
      try {
        const rd = await ctx.hc(["read", "--lines", "80", address], { timeout: 10_000 });
        if (rd.code === 0 && rd.stdout) {
          const cleaned = stripAnsi(rd.stdout)
            .split("\n")
            .map((l) => l.trimEnd())
            .filter((l) => l.trim().length > 0);
          excerpt = cleaned.slice(-25).join("\n");
        }
      } catch {}

      const fallbackStatus: OutcomeStatus =
        reason === "blocked"
          ? "needs-you"
          : reason === "timeout"
            ? "error"
            : exitCode && exitCode !== 0
              ? "error"
              : "report";

      const lastLine = excerpt
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 2 && !/^[❯>$#%]+$/.test(l))
        .slice(-1)[0];

      const summary =
        reason === "timeout"
          ? `Timed out after ${Math.round(timeoutMs / 60_000)}m`
          : reason === "blocked"
            ? lastLine || "Agent is blocked and needs your input"
            : lastLine?.slice(0, 180) || (exitCode ? `Exited with code ${exitCode}` : "Completed (no result.md written)");

      const fallbackMd = `STATUS: ${fallbackStatus}\n\n${summary}\n\n${excerpt ? "### Terminal excerpt (fallback)\n```\n" + excerpt.slice(-2500) + "\n```\n" : ""}`;
      await fs.writeFile(resultPath, fallbackMd, "utf8").catch(() => {});

      resolve({
        status: fallbackStatus,
        summary,
        details: excerpt,
        resultPath,
        exitCode: exitCode ?? null,
        source: "screen-fallback",
      });
    };

    const inspectTerminal = (t: HcTerminalSnapshot) => {
      if (settled || t.address !== address) return;
      if (t.state === "finished") {
        finish("exited", t.exit_code ?? null);
        return;
      }
      const status = extractTerminalStatus(t);
      const turn = Number(t.turn ?? 0);
      const elapsed = Date.now() - startedAt;

      if (status === "working") {
        sawWorking = true;
      } else if (status === "blocked") {
        finish("blocked", null);
        return;
      } else if (status === "done") {
        if (sawWorking || turn > initialTurn || elapsed > 5000) {
          finish("completed", null);
          return;
        }
      } else if (status === "idle") {
        if (sawWorking || (turn > initialTurn && elapsed > 4000)) {
          finish("completed", null);
          return;
        }
      }
      lastStatus = status;
    };

    unsub = ctx.subscribeHcEvents((msg) => {
      if (Array.isArray(msg.terminals)) {
        const hit = msg.terminals.find((t) => t.address === address);
        if (hit) inspectTerminal(hit);
      } else if (msg.terminal && msg.terminal.address === address) {
        inspectTerminal(msg.terminal);
      }
    });

    // Safety poll every 5s: checks hc get AND checks if result.md was written and settled
    pollTimer = setInterval(async () => {
      if (settled) return;
      try {
        const st = await fs.stat(resultPath).catch(() => null);
        if (st && st.size > 0) {
          if (!resultDetectedAt) resultDetectedAt = Date.now();
          // If result.md exists and agent is idle or 10s elapsed since file write
          if (lastStatus !== "working" && Date.now() - resultDetectedAt > 4000) {
            finish("completed", null);
            return;
          }
        }
        const g = await ctx.hc(["get", address, "--json"], { timeout: 8_000 });
        if (g.code === 0 && g.stdout.trim()) {
          inspectTerminal(JSON.parse(g.stdout) as HcTerminalSnapshot);
        }
      } catch {}
    }, 5000);

    timeoutTimer = setTimeout(() => {
      finish("timeout", null);
    }, timeoutMs);
  });
}

const botAction: ActionModule = {
  kind: "action",
  id: "bot",

  async run(ctx: ModuleContext, cfg: Record<string, unknown>, event: TriggerEvent): Promise<RunHandle> {
    const agent = cfg.agent === undefined ? null : parseAgent(cfg.agent);
    const botId = String(cfg.bot || "").trim();
    if (cfg.agent !== undefined && !agent) {
      return {
        done: Promise.resolve({
          status: "error",
          summary: "Automation action has an invalid `agent` (needs key, name and argv)",
          source: "runner",
        }),
      };
    }
    if (!agent && !botId) {
      return {
        done: Promise.resolve({
          status: "error",
          summary: "Automation action is missing `bot` name",
          source: "runner",
        }),
      };
    }

    const runId = ctx.runId || `run-${Date.now()}`;
    const runDir = ctx.runDir || path.join(ctx.dataDir, "runs", runId);
    const resultPath = path.join(runDir, "result.md");
    const promptPath = path.join(runDir, "prompt.md");
    // A chosen agent has no saved session or memory; every run starts fresh.
    const sessionMode = agent ? "fresh" : String(cfg.session || "fresh").toLowerCase();
    const taskFrom = String(cfg.task_from || "").toLowerCase();
    const machine = ctx.automation.target.machine || null;
    const timeoutMs = parseDurationMs(ctx.automation.guards.timeout, 30 * 60_000);

    const template = agent
      ? { exists: false, file: "", command: "", readonly: false, body: "" }
      : await readBotTemplate(ctx.coreHome, botId);
    const memory = agent ? { file: "", text: "" } : await readBotMemory(ctx.appHome, botId);
    const eventContext = taskFrom === "event" ? await collectEventContext(ctx, event) : "";

    // Determine target folder
    let baseFolder = ctx.automation.target.folder
      ? expandTilde(ctx.automation.target.folder)
      : event.sourceCwd
        ? expandTilde(event.sourceCwd)
        : expandTilde("~");

    // Worktree-per-run policy
    let worktreePath: string | null = null;
    let branch: string | null = null;
    const wtSetting = ctx.automation.target.worktree;
    const shouldCreateWorktree =
      wtSetting === "per-run" || wtSetting === true
        ? true
        : wtSetting === "none" || wtSetting === false
          ? false
          : !template.readonly && taskFrom !== "event" && Boolean(ctx.automation.target.folder);

    if (shouldCreateWorktree) {
      try {
        const wt = await createPerRunWorktree({
          folder: baseFolder,
          automationId: ctx.automation.id,
          runId,
          machine,
        });
        if (wt) {
          worktreePath = wt.worktreePath;
          branch = wt.branch;
          baseFolder = wt.worktreePath;
        }
      } catch (e) {
        ctx.log.warn("worktree creation failed; falling back to target folder", { error: String(e) });
      }
    }

    // Check `session: reuse` for a live idle terminal of this bot + automation
    let reusedAddress: string | null = null;
    let initialTurn = 0;
    if (sessionMode === "reuse") {
      const ls = await ctx.hc(["ls", "--json"], { timeout: 10_000 });
      if (ls.code === 0) {
        const terms: HcTerminalSnapshot[] = JSON.parse(ls.stdout || "{}").terminals || [];
        for (const t of terms) {
          if (t.state !== "live") continue;
          const detail = await ctx.hc(["get", t.address, "--json"], { timeout: 8_000 });
          if (detail.code !== 0) continue;
          const full = JSON.parse(detail.stdout || "{}") as HcTerminalSnapshot;
          if (
            full.labels?.["herdr.bot"] === botId &&
            full.labels?.["herdr.automation"] === ctx.automation.id
          ) {
            const st = extractTerminalStatus(full);
            if (st !== "working") {
              reusedAddress = full.address;
              initialTurn = Number(full.turn ?? 0);
              break;
            }
          }
        }
      }
    }

    const prompt = buildPrompt({
      body: ctx.automation.body,
      runDir,
      resultPath,
      memoryFile: memory.file,
      memoryText: memory.text,
      eventContext,
      automationName: ctx.automation.name,
      isReusedSession: Boolean(reusedAddress),
    });
    await fs.writeFile(promptPath, prompt, "utf8");

    const chainDepth = Number(event.chainDepth ?? 0);

    if (reusedAddress) {
      ctx.log.info("Reusing live bot terminal", { bot: botId, terminal: reusedAddress, runId });
      await ctx.hc([
        "label",
        reusedAddress,
        `herdr.run=${runId}`,
        `herdr.chain_depth=${chainDepth}`,
      ]);
      const sent = await ctx.hc(["send", reusedAddress, prompt], { timeout: 30_000 });
      if (sent.code !== 0) {
        return {
          terminal: reusedAddress,
          worktreePath,
          branch,
          done: Promise.resolve({
            status: "error",
            summary: `Failed to send task to reused terminal ${reusedAddress}: ${sent.stderr || sent.stdout}`,
            source: "runner",
          }),
        };
      }
      const done = waitForBotCompletion({
        ctx,
        address: reusedAddress,
        resultPath,
        initialTurn,
        timeoutMs,
      }).then(async (outcome) => {
        await finalizeBotMemoryAndSession(ctx, botId, reusedAddress!, resultPath, memory.file);
        return outcome;
      });
      return { terminal: reusedAddress, worktreePath, branch, done };
    }

    // Start a fresh terminal (or resume saved session if `session: reuse`)
    const { spaceId, tabId } = await resolveSpaceAndTab({
      folder: baseFolder,
      spaceHint: ctx.automation.target.space || event.sourceSpace || null,
      machine,
    });

    const termName = sanitizeTerminalName(`${agent ? agent.key : botId}-${runId.slice(-6)}`);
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
      baseFolder,
      "--label",
      `herdr.space=${spaceId}`,
      "--label",
      `herdr.tab=${tabId}`,
      "--label",
      `herdr.run=${runId}`,
      "--label",
      `herdr.automation=${ctx.automation.id}`,
      "--label",
      agent ? `herdr.agent=${agent.key}` : `herdr.bot=${botId}`,
      "--label",
      `herdr.chain_depth=${chainDepth}`,
    ];
    if (machine) hcArgs.push("--on", machine);

    // Check saved session resume for `session: reuse`
    let resumedViaArgv = false;
    if (sessionMode === "reuse") {
      const botState = await readBotState(ctx.appHome, botId);
      const saved = botState?.sessions?.[ctx.automation.id] ?? botState?.lastSession;
      if (saved?.resumeArgv && Array.isArray(saved.resumeArgv) && saved.resumeArgv.length > 0) {
        hcArgs.push("--", ...saved.resumeArgv);
        resumedViaArgv = true;
      }
    }

    if (agent) {
      // Start the agent bare; the prompt is typed in once it is ready.
      hcArgs.push("--", ...agent.argv);
    } else if (!resumedViaArgv) {
      if (template.exists) {
        hcArgs.push(botId, prompt);
      } else {
        // Fallback if template file wasn't created yet: launch jcode/claude directly with prompt
        hcArgs.push("claude", prompt);
      }
    }

    let launched = await ctx.hc(hcArgs, { timeout: 75_000 });
    if (agent && !machine && !/[/\\]/.test(agent.argv[0]) && missingExecutable(launched)) {
      // The core may have started from the desktop with a shorter PATH than the runner.
      const executable = Bun.which(agent.argv[0], { PATH: enrichedEnv().PATH, cwd: baseFolder });
      if (executable) {
        const commandIndex = hcArgs.length - agent.argv.length;
        launched = await ctx.hc([...hcArgs.slice(0, commandIndex), executable, ...agent.argv.slice(1)], { timeout: 75_000 });
      }
    }
    if (launched.code !== 0) {
      return {
        worktreePath,
        branch,
        done: Promise.resolve({
          status: "error",
          summary: `Failed to start ${agent ? agent.name : `bot "${botId}"`}: ${(launched.stderr || launched.stdout).trim().slice(0, 200)}`,
          details: launched.stderr || launched.stdout,
          source: "runner",
        }),
      };
    }

    let address: string | null = null;
    let firstMessageSent = true;
    try {
      const parsed = JSON.parse(launched.stdout || "{}");
      address = parsed.address || parsed.terminal || null;
      if (parsed.first_message && parsed.first_message.sent === false) {
        firstMessageSent = false;
      }
    } catch {
      const m = launched.stdout.match(/\b(?:[a-zA-Z0-9_-]+\/)?t[a-z0-9]+\b/);
      address = m ? m[0] : null;
    }

    if (!address) {
      return {
        worktreePath,
        branch,
        done: Promise.resolve({
          status: "error",
          summary: `Bot "${botId}" started but returned no terminal address`,
          details: launched.stdout,
          source: "runner",
        }),
      };
    }

    ctx.reportLaunched?.({ terminal: address, space: spaceId, tab: tabId });

    if (agent) {
      await ctx.hc(["wait", address, "--timeout", "20"], { timeout: 25_000 }).catch(() => {});
      const sent = await ctx.hc(["send", address, prompt], { timeout: 30_000 });
      if (sent.code !== 0) {
        return {
          terminal: address,
          space: spaceId,
          tab: tabId,
          worktreePath,
          branch,
          done: Promise.resolve({
            status: "error",
            summary: `${agent.name} started but did not accept the task: ${(sent.stderr || sent.stdout).trim().slice(0, 200)}`,
            details: sent.stderr || sent.stdout,
            source: "runner",
          }),
        };
      }
    } else if (resumedViaArgv || !firstMessageSent) {
      // If resumed via raw argv (no template task), wait briefly and send the prompt
      await ctx.hc(["wait", address, "--timeout", "20"], { timeout: 25_000 }).catch(() => {});
      await ctx.hc(["send", address, prompt], { timeout: 30_000 }).catch(() => {});
    }

    // Best-effort tab rename if Herdr window is open
    isHerdrAppRunning()
      .then((open) => {
        if (!open) return;
        const tabLabel = `🤖 ${ctx.automation.name}`.slice(0, 36);
        setTimeout(() => {
          ctx.exec("herdr-app", ["do", "tab.rename", "--id", tabId, "--name", tabLabel], { timeout: 5_000 }).catch(() => {});
        }, 1200);
      })
      .catch(() => {});

    const done = waitForBotCompletion({
      ctx,
      address,
      resultPath,
      initialTurn: 0,
      timeoutMs,
    }).then(async (outcome) => {
      if (!agent) await finalizeBotMemoryAndSession(ctx, botId, address!, resultPath, memory.file);
      return outcome;
    });

    return {
      terminal: address,
      space: spaceId,
      tab: tabId,
      worktreePath,
      branch,
      done,
    };
  },
};

async function finalizeBotMemoryAndSession(
  ctx: ModuleContext,
  botId: string,
  address: string,
  resultPath: string,
  memoryFile: string,
): Promise<void> {
  try {
    const raw = await fs.readFile(resultPath, "utf8").catch(() => "");
    if (raw) {
      const parsed = parseResultMarkdown(raw);
      if (parsed.memoryNote) {
        await appendBotMemory(memoryFile, ctx.automation.name, parsed.memoryNote);
      }
    }
  } catch {}

  try {
    const sess = await detectTerminalSession(address);
    const botState = await readBotState(ctx.appHome, botId);
    botState.lastRunAt = Date.now();
    botState.lastTerminal = address;
    botState.runCount = Number(botState.runCount || 0) + 1;
    if (sess) {
      botState.lastSession = sess;
      botState.sessions = botState.sessions || {};
      botState.sessions[ctx.automation.id] = sess;
    }
    await writeBotState(ctx.appHome, botId, botState);
  } catch {}
}

export default botAction;
