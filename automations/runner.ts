// Herdr Bots & Automations runner daemon (Bun).
// Schedules, guards, records and routes. Every capability lives in `automations/modules/`.

import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type {
  ActionModule,
  AutomationDef,
  ModuleContext,
  Outcome,
  RunRecord,
  RunnerConfig,
  RunnerModule,
  SinkModule,
  TriggerEvent,
  TriggerModule,
} from "./lib/types.ts";
import {
  APP_HOME,
  CORE_HOME,
  HcEventBus,
  ensureHcServer,
  expandTilde,
  isHerdrAppRunning,
  runExec,
  runHc,
} from "./lib/hc.ts";
import {
  dateKeyInTimezone,
  parseAutomationMarkdown,
  parseDurationMs,
} from "./lib/yaml.ts";
import { AutomationStore, type UiCommand } from "./lib/store.ts";
import { isLaunchAgentInstalled, isLaunchAgentLoaded } from "./lib/launchagent.ts";

const AUTOMATIONS_DIR = path.join(APP_HOME, "automations");
const MODULES_DIR = path.join(AUTOMATIONS_DIR, "modules");
const DATA_DIR = path.join(APP_HOME, "data", "automations");
const MODE = process.argv.find((a) => a.startsWith("--mode="))?.slice(7) || "foreground";

interface ActiveRun {
  record: RunRecord;
  automation: AutomationDef;
  abort?: () => Promise<void>;
}

interface QueuedTrigger {
  automationId: string;
  event: TriggerEvent;
}

class AutomationRunner {
  private store = new AutomationStore(DATA_DIR);
  private log = this.store.createLogger("runner");
  private hcBus = new HcEventBus(this.log);

  private triggers = new Map<string, TriggerModule>();
  private actions = new Map<string, ActionModule>();
  private sinks = new Map<string, SinkModule>();

  private automations = new Map<string, AutomationDef>();
  private stopFns = new Map<string, (() => void)[]>();
  private nextFireAt = new Map<string, number | null>();
  private activeRuns = new Map<string, ActiveRun>();
  private queue: QueuedTrigger[] = [];
  private runsCache: RunRecord[] = [];
  private finishingRuns = new Set<string>();
  private config: RunnerConfig = { paused: false, maxConcurrency: 2, keepTabs: 15 };
  private startedAt = Date.now();
  private watchers: fsSync.FSWatcher[] = [];
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private cmdBusy = false;
  private shuttingDown = false;

  async start(): Promise<void> {
    await this.store.init();
    await fs.writeFile(this.store.pidFile, String(process.pid), "utf8");
    this.log.info("Herdr automation runner starting", { pid: process.pid, mode: MODE, appHome: APP_HOME });

    // Ensure herdr-core is up (critical when started by LaunchAgent at login)
    await ensureHcServer(this.log);

    this.config = await this.store.readConfig();
    this.runsCache = await this.store.loadRuns(500);

    // Reconcile any runs left in "running" state from a previous crash/restart
    await this.reconcileStaleRuns();

    await this.loadModules();
    await this.reloadAutomations();
    await this.store.writeHeartbeat();
    await this.writeStateSnapshot();

    this.startWatchers();

    // Periodic command polling (backup to fs.watch) & snapshot heartbeat
    const cmdInterval = setInterval(() => {
      this.processCommands().catch((e) => this.log.warn("command poll error", { error: String(e) }));
    }, 1000);

    const heartbeatInterval = setInterval(() => {
      // Liveness every 10s in its own file; state.json only when something in it changed.
      this.store.writeHeartbeat().catch((e) => this.log.warn("heartbeat error", { error: String(e) }));
      this.writeStateSnapshot().catch((e) => this.log.warn("snapshot error", { error: String(e) }));
    }, 10_000);

    const shutdown = async (sig: string) => {
      if (this.shuttingDown) return;
      this.shuttingDown = true;
      this.log.info("Runner shutting down", { signal: sig });
      clearInterval(cmdInterval);
      clearInterval(heartbeatInterval);
      for (const w of this.watchers) {
        try { w.close(); } catch {}
      }
      this.stopAllTriggers();
      this.hcBus.stop();
      try { await fs.unlink(this.store.pidFile); } catch {}
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  }

  private async reconcileStaleRuns(): Promise<void> {
    const stale = this.runsCache.filter((r) => r.state === "running");
    if (!stale.length) return;
    let liveSet = new Set<string>();
    try {
      const ls = await runHc(["ls", "--json"], { timeout: 10_000 });
      if (ls.code === 0) {
        const parsed = JSON.parse(ls.stdout || "{}");
        for (const t of parsed.terminals || []) {
          if (t.state === "live") liveSet.add(t.address);
        }
      }
    } catch {}

    for (const r of stale) {
      if (r.terminal && liveSet.has(r.terminal)) continue;
      const updated: RunRecord = {
        ...r,
        state: "finished",
        finishedAt: Date.now(),
        outcome: {
          status: "error",
          summary: "Runner restarted before run completed",
          source: "runner",
        },
      };
      await this.store.appendRun(updated);
      this.upsertRunCache(updated);
    }
  }

  private async loadModules(): Promise<void> {
    this.triggers.clear();
    this.actions.clear();
    this.sinks.clear();

    const files = await this.collectModuleFiles(MODULES_DIR);
    for (const file of files) {
      try {
        const mod = (await import(`${file}?v=${Date.now()}`)).default as RunnerModule;
        if (!mod || !mod.kind || !mod.id) continue;
        if (mod.kind === "trigger") this.triggers.set(mod.id, mod);
        else if (mod.kind === "action") this.actions.set(mod.id, mod);
        else if (mod.kind === "sink") this.sinks.set(mod.id, mod);
        this.log.info("Loaded module", { kind: mod.kind, id: mod.id });
      } catch (e) {
        this.log.error("Failed to load module", { file, error: String(e) });
      }
    }
  }

  private async collectModuleFiles(dir: string): Promise<string[]> {
    const out: string[] = [];
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return out;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name.startsWith("_")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        out.push(...(await this.collectModuleFiles(full)));
      } else if (e.isFile() && /\.(ts|js|mjs)$/.test(e.name)) {
        out.push(full);
      }
    }
    return out;
  }

  private startWatchers(): void {
    const scheduleReload = () => {
      if (this.reloadTimer) clearTimeout(this.reloadTimer);
      this.reloadTimer = setTimeout(() => {
        this.reloadAutomations()
          .then(() => this.writeStateSnapshot())
          .catch((e) => this.log.warn("reload failed", { error: String(e) }));
      }, 250);
    };

    try {
      const w1 = fsSync.watch(AUTOMATIONS_DIR, { persistent: false }, (_ev, filename) => {
        if (filename && filename.endsWith(".md")) scheduleReload();
      });
      this.watchers.push(w1);
    } catch {}

    try {
      const w2 = fsSync.watch(DATA_DIR, { persistent: false }, (_ev, filename) => {
        if (filename === "commands.jsonl" || filename === "config.json" || filename === "inbox-state.json") {
          this.processCommands().catch(() => {});
        }
      });
      this.watchers.push(w2);
    } catch {}
  }

  private stopAllTriggers(): void {
    for (const fns of this.stopFns.values()) {
      for (const fn of fns) {
        try { fn(); } catch {}
      }
    }
    this.stopFns.clear();
    this.nextFireAt.clear();
  }

  private createContext(
    automation: AutomationDef,
    extra?: { runId?: string; runDir?: string; reportLaunched?: ModuleContext["reportLaunched"] },
  ): ModuleContext {
    return {
      appHome: APP_HOME,
      coreHome: CORE_HOME,
      dataDir: DATA_DIR,
      automation,
      runId: extra?.runId,
      runDir: extra?.runDir,
      hc: (args, opts) => runHc(args, opts),
      exec: (cmd, args, opts) => runExec(cmd, args, opts),
      log: this.store.createLogger(`auto:${automation.id}`),
      state: this.store.createStateStorage(`auto-${automation.id}`),
      subscribeHcEvents: (fn) => this.hcBus.subscribe(fn),
      reportLaunched: extra?.reportLaunched,
      getNextFireReporter: (cb) => {
        cb((ts) => {
          const prev = this.nextFireAt.get(automation.id) ?? null;
          if (prev !== ts) {
            this.nextFireAt.set(automation.id, ts);
            this.writeStateSnapshot().catch(() => {});
          }
        });
      },
    };
  }

  async reloadAutomations(): Promise<void> {
    this.stopAllTriggers();
    // Build the new set aside and swap it in at the end: a snapshot written mid-reload must
    // never see an empty list, or the UI loses every rule (and the runs inside them).
    const next = new Map<string, AutomationDef>();
    this.config = await this.store.readConfig();

    let entries: fsSync.Dirent[] = [];
    try {
      entries = await fs.readdir(AUTOMATIONS_DIR, { withFileTypes: true });
    } catch {}

    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      if (e.name.toLowerCase() === "readme.md") continue;
      const id = e.name.slice(0, -3);
      const file = path.join(AUTOMATIONS_DIR, e.name);
      try {
        const [content, stat] = await Promise.all([fs.readFile(file, "utf8"), fs.stat(file)]);
        const def = parseAutomationMarkdown(id, file, content, stat.mtimeMs);
        next.set(id, def);
      } catch (err) {
        this.log.warn("Failed reading automation file", { file, error: String(err) });
      }
    }
    this.automations = next;

    if (!this.config.paused) {
      for (const def of this.automations.values()) {
        if (!def.enabled || def.parseError) continue;
        this.startTriggersFor(def);
      }
    }
    this.log.info("Loaded automations", { count: this.automations.size, paused: this.config.paused });
  }

  private startTriggersFor(def: AutomationDef): void {
    const stops: (() => void)[] = [];
    for (const trig of def.triggers) {
      const mod = this.triggers.get(trig.id);
      if (!mod) {
        this.log.warn("Unknown trigger module", { automation: def.id, trigger: trig.id });
        continue;
      }
      try {
        const ctx = this.createContext(def);
        const stop = mod.start(ctx, trig.cfg, (partialEvent) => {
          const ev: TriggerEvent = {
            trigger: trig.id,
            at: Date.now(),
            ...partialEvent,
          };
          this.enqueueTrigger(def.id, ev);
        });
        stops.push(stop);
      } catch (e) {
        this.log.error("Failed starting trigger", { automation: def.id, trigger: trig.id, error: String(e) });
      }
    }
    this.stopFns.set(def.id, stops);
  }

  private enqueueTrigger(automationId: string, event: TriggerEvent): void {
    if (this.config.paused && !event.manual) {
      this.log.info("Ignoring trigger while globally paused", { automationId, trigger: event.trigger });
      return;
    }
    const def = this.automations.get(automationId);
    if (!def) return;
    if (!event.manual && (!def.enabled || def.parseError)) return;

    // Avoid duplicate queued automatic triggers for the same automation
    if (!event.manual && this.queue.some((q) => q.automationId === automationId)) return;

    this.queue.push({ automationId, event });
    this.drainQueue().catch((e) => this.log.error("drainQueue error", { error: String(e) }));
  }

  private async drainQueue(): Promise<void> {
    while (this.queue.length > 0 && this.activeRuns.size < Math.max(1, this.config.maxConcurrency)) {
      const next = this.queue.shift();
      if (!next) break;
      const def = this.automations.get(next.automationId);
      if (!def) continue;
      if (this.config.paused && !next.event.manual) continue;
      // Don't double-run the same automation concurrently unless manually forced
      const alreadyRunning = [...this.activeRuns.values()].some((r) => r.automation.id === def.id);
      if (alreadyRunning && !next.event.manual) continue;

      void this.executeRun(def, next.event);
    }
  }

  private checkGuards(def: AutomationDef, event: TriggerEvent): string | null {
    if (event.manual) return null; // Manual "Run now" bypasses cooldown & daily cap
    const now = Date.now();

    // 1. Chain depth
    const maxDepth = typeof def.guards.chain_depth === "number" ? def.guards.chain_depth : 2;
    if ((event.chainDepth ?? 0) > maxDepth) {
      return `Chain depth ${event.chainDepth} exceeds limit ${maxDepth}`;
    }

    // 2. Cooldown
    const cooldownMs = parseDurationMs(def.guards.cooldown, 0);
    if (cooldownMs > 0) {
      const last = this.runsCache.find(
        (r) =>
          r.automationId === def.id &&
          r.outcome?.status !== "skipped" &&
          r.startedAt > 0,
      );
      if (last && now - last.startedAt < cooldownMs) {
        return `Cooldown active (${def.guards.cooldown})`;
      }
    }

    // 3. Max per day
    const maxPerDay = typeof def.guards.max_per_day === "number" ? def.guards.max_per_day : 0;
    if (maxPerDay > 0) {
      const schedTrig = def.triggers.find((t) => t.id === "schedule");
      const tz = typeof schedTrig?.cfg.timezone === "string" ? schedTrig.cfg.timezone : undefined;
      const todayKey = dateKeyInTimezone(now, tz);
      const countToday = this.runsCache.filter(
        (r) =>
          r.automationId === def.id &&
          !r.manual &&
          r.outcome?.status !== "skipped" &&
          dateKeyInTimezone(r.startedAt, tz) === todayKey,
      ).length;
      if (countToday >= maxPerDay) {
        return `Daily cap reached (${countToday}/${maxPerDay})`;
      }
    }

    return null;
  }

  private async executeRun(def: AutomationDef, event: TriggerEvent): Promise<void> {
    const guardBlock = this.checkGuards(def, event);
    if (guardBlock) {
      this.log.info("Run blocked by guard", { automation: def.id, reason: guardBlock });
      return;
    }

    const runId = `r-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const runDir = await this.store.createRunDir(runId);

    // Precheck before spawning any terminal/agent
    if (def.precheck && !event.manual) {
      const cwd = def.target.folder ? expandTilde(def.target.folder) : event.sourceCwd ? expandTilde(event.sourceCwd) : undefined;
      const pre = await runExec("/bin/zsh", ["-lc", def.precheck], {
        cwd,
        on: def.target.machine || null,
        timeout: 60_000,
      });
      if (pre.code !== 0) {
        this.log.info("Precheck exited non-zero; skipping run", { automation: def.id, code: pre.code });
        const skippedRecord: RunRecord = {
          id: runId,
          automationId: def.id,
          automationName: def.name,
          bot: typeof def.action.cfg.bot === "string" ? def.action.cfg.bot : null,
          trigger: event.trigger,
          manual: Boolean(event.manual),
          startedAt: Date.now(),
          finishedAt: Date.now(),
          state: "finished",
          outcome: {
            status: "skipped",
            summary: "Precheck condition not met",
            exitCode: pre.code,
            source: "precheck",
          },
          cwd: cwd ?? null,
          machine: def.target.machine ?? null,
          chainDepth: event.chainDepth ?? 0,
          runDir,
        };
        await this.store.appendRun(skippedRecord);
        await this.deliverSinks(def, skippedRecord, skippedRecord.outcome!);
        this.upsertRunCache(skippedRecord);
        await this.writeStateSnapshot();
        return;
      }
    }

    const actionMod = this.actions.get(def.action.id);
    if (!actionMod) {
      this.log.error("Unknown action module", { automation: def.id, action: def.action.id });
      return;
    }

    const record: RunRecord = {
      id: runId,
      automationId: def.id,
      automationName: def.name,
      bot: typeof def.action.cfg.bot === "string" ? def.action.cfg.bot : null,
      trigger: event.trigger,
      manual: Boolean(event.manual),
      startedAt: Date.now(),
      finishedAt: null,
      state: "running",
      outcome: null,
      terminal: null,
      space: null,
      tab: null,
      cwd: def.target.folder ? expandTilde(def.target.folder) : event.sourceCwd ?? null,
      worktreePath: null,
      branch: null,
      machine: def.target.machine ?? null,
      chainDepth: event.chainDepth ?? 0,
      runDir,
      resultPath: path.join(runDir, "result.md"),
    };

    const active: ActiveRun = { record, automation: def };
    this.activeRuns.set(runId, active);
    this.upsertRunCache(record);
    await this.store.appendRun(record);
    await fs.writeFile(path.join(runDir, "meta.json"), JSON.stringify({ record, event }, null, 2), "utf8");
    await this.writeStateSnapshot();

    const ctx = this.createContext(def, {
      runId,
      runDir,
      reportLaunched: (where) => {
        if (!this.activeRuns.has(runId)) return;
        record.terminal = where.terminal ?? record.terminal ?? null;
        record.space = where.space ?? record.space ?? null;
        record.tab = where.tab ?? record.tab ?? null;
        this.store.appendRun(record).catch(() => {});
        this.upsertRunCache(record);
        this.writeStateSnapshot().catch(() => {});
      },
    });

    try {
      const handle = await actionMod.run(ctx, def.action.cfg, event);
      record.terminal = handle.terminal ?? null;
      record.space = handle.space ?? null;
      record.tab = handle.tab ?? null;
      record.worktreePath = handle.worktreePath ?? null;
      record.branch = handle.branch ?? null;
      if (handle.worktreePath) record.cwd = handle.worktreePath;
      await this.store.appendRun(record);
      this.upsertRunCache(record);
      await this.writeStateSnapshot();

      const outcome = await handle.done;
      // Check if killed while running
      if (!this.activeRuns.has(runId)) return;

      this.finishingRuns.add(runId);
      record.state = "finished";
      record.finishedAt = Date.now();
      record.outcome = outcome;
      if (outcome.resultPath) record.resultPath = outcome.resultPath;

      this.activeRuns.delete(runId);
      await this.store.appendRun(record);
      this.upsertRunCache(record);
      await fs.writeFile(path.join(runDir, "meta.json"), JSON.stringify({ record, event }, null, 2), "utf8");

      await this.deliverSinks(def, record, outcome);
      await this.autoSettleOldTabs();
    } catch (e) {
      if (this.activeRuns.has(runId)) {
        const outcome: Outcome = {
          status: "error",
          summary: String(e instanceof Error ? e.message : e).slice(0, 200),
          source: "runner",
        };
        this.finishingRuns.add(runId);
        record.state = "finished";
        record.finishedAt = Date.now();
        record.outcome = outcome;
        this.activeRuns.delete(runId);
        await this.store.appendRun(record);
        this.upsertRunCache(record);
        await this.deliverSinks(def, record, outcome);
      }
    } finally {
      this.finishingRuns.delete(runId);
      await this.writeStateSnapshot();
      await this.drainQueue();
    }
  }

  private async deliverSinks(def: AutomationDef, run: RunRecord, outcome: Outcome): Promise<void> {
    const ctx = this.createContext(def, { runId: run.id, runDir: run.runDir });
    for (const sinkSpec of def.results) {
      const mod = this.sinks.get(sinkSpec.id);
      if (!mod) {
        this.log.warn("Unknown sink module", { automation: def.id, sink: sinkSpec.id });
        continue;
      }
      try {
        await mod.deliver(ctx, sinkSpec.cfg, run, outcome);
      } catch (e) {
        this.log.error("Sink delivery error", { sink: sinkSpec.id, runId: run.id, error: String(e) });
      }
    }
  }

  private async autoSettleOldTabs(): Promise<void> {
    const keep = this.config.keepTabs ?? 15;
    if (keep <= 0) return;
    if (!(await isHerdrAppRunning())) return;
    const finishedWithTabs = this.runsCache.filter(
      (r) => r.state === "finished" && r.tab && r.outcome?.status !== "needs-you",
    );
    const toSettle = finishedWithTabs.slice(keep, keep + 5);
    for (const r of toSettle) {
      if (!r.tab) continue;
      await runExec("herdr-app", ["do", "tab.settle", "--id", r.tab], { timeout: 5_000 }).catch(() => {});
    }
  }

  private async killRun(runId: string, reason = "Stopped by user"): Promise<void> {
    const active = this.activeRuns.get(runId);
    if (!active) return;
    this.activeRuns.delete(runId);
    const rec = active.record;
    if (rec.terminal) {
      await runHc(["kill", rec.terminal], { timeout: 10_000 }).catch(() => {});
    }
    rec.state = "finished";
    rec.finishedAt = Date.now();
    rec.outcome = { status: "killed", summary: reason, source: "runner" };
    await this.store.appendRun(rec);
    this.upsertRunCache(rec);
    await this.deliverSinks(active.automation, rec, rec.outcome);
  }

  private async pauseAll(): Promise<void> {
    this.config.paused = true;
    await this.store.writeConfig(this.config);
    this.stopAllTriggers();
    this.queue = [];
    const activeIds = [...this.activeRuns.keys()];
    for (const id of activeIds) {
      await this.killRun(id, "Stopped by Pause all");
    }
    this.log.info("Paused all automations", { killed: activeIds.length });
  }

  private async resumeAll(): Promise<void> {
    this.config.paused = false;
    await this.store.writeConfig(this.config);
    await this.reloadAutomations();
    this.log.info("Resumed all automations");
  }

  private async processCommands(): Promise<void> {
    if (this.cmdBusy) return;
    this.cmdBusy = true;
    try {
      const cmds = await this.store.consumeCommands();
      if (!cmds.length) return;
      for (const cmd of cmds) {
        await this.handleCommand(cmd);
      }
      await this.writeStateSnapshot();
    } finally {
      this.cmdBusy = false;
    }
  }

  private async handleCommand(cmd: UiCommand): Promise<void> {
    this.log.info("Handling UI command", { type: cmd.type, automationId: cmd.automationId, runId: cmd.runId });
    if (cmd.type === "run-now" && cmd.automationId) {
      await this.reloadAutomations();
      this.enqueueTrigger(cmd.automationId, { trigger: "manual", at: Date.now(), manual: true, chainDepth: 0 });
    } else if (cmd.type === "pause-all") {
      await this.pauseAll();
    } else if (cmd.type === "resume-all") {
      await this.resumeAll();
    } else if (cmd.type === "kill-run" && cmd.runId) {
      await this.killRun(cmd.runId);
    } else if (cmd.type === "delete-run" && cmd.runId) {
      const record = this.runsCache.find((run) => run.id === cmd.runId && run.automationId === cmd.automationId);
      if (!record || record.deleted) return;
      try {
        if (this.finishingRuns.has(record.id)) throw new Error("This run is still finishing. Try again in a moment.");
        this.upsertRunCache(await this.store.deleteRun(record));
      } catch (error) {
        const body = error instanceof Error ? error.message : String(error);
        this.log.warn("Could not delete run", { runId: record.id, error: body });
        await this.store.appendNotification({
          id: `delete-failed-${cmd.id}`,
          at: Date.now(),
          title: "Could not delete run",
          body,
          level: "error",
        }).catch(() => {});
      }
    } else if (cmd.type === "reload") {
      await this.reloadAutomations();
    } else if (cmd.type === "mark-read" && cmd.runId) {
      const inbox = await this.store.readInboxState();
      inbox.read[cmd.runId] = Date.now();
      await this.store.writeInboxState(inbox);
    } else if (cmd.type === "archive-inbox" && cmd.runId) {
      const inbox = await this.store.readInboxState();
      inbox.archived[cmd.runId] = Date.now();
      inbox.read[cmd.runId] = Date.now();
      await this.store.writeInboxState(inbox);
    } else if (cmd.type === "unarchive-inbox" && cmd.runId) {
      const inbox = await this.store.readInboxState();
      delete inbox.archived[cmd.runId];
      await this.store.writeInboxState(inbox);
    } else if (cmd.type === "set-config" && cmd.config) {
      this.config = { ...this.config, ...cmd.config };
      await this.store.writeConfig(this.config);
    }
  }

  private upsertRunCache(rec: RunRecord): void {
    const idx = this.runsCache.findIndex((r) => r.id === rec.id);
    if (idx >= 0) this.runsCache[idx] = rec;
    else this.runsCache.unshift(rec);
    this.runsCache.sort((a, b) => b.startedAt - a.startedAt);
    if (this.runsCache.length > 500) this.runsCache.length = 500;
  }

  private async writeStateSnapshot(): Promise<void> {
    const [inboxState, laInstalled, laLoaded] = await Promise.all([
      this.store.readInboxState(),
      isLaunchAgentInstalled(),
      isLaunchAgentLoaded(),
    ]);

    const visibleRuns = this.runsCache.filter((run) => !run.deleted && !this.finishingRuns.has(run.id));
    const automations = [...this.automations.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a) => {
        const myRuns = visibleRuns.filter((r) => r.automationId === a.id);
        const running = [...this.activeRuns.values()].find((ar) => ar.automation.id === a.id)?.record ?? null;
        const lastRun = myRuns.find((r) => r.state === "finished") ?? null;
        return {
          id: a.id,
          file: a.file,
          name: a.name,
          enabled: a.enabled,
          triggers: a.triggers,
          precheck: a.precheck,
          action: a.action,
          target: a.target,
          guards: a.guards,
          results: a.results,
          parseError: a.parseError ?? null,
          nextFireAt: a.enabled && !this.config.paused ? (this.nextFireAt.get(a.id) ?? null) : null,
          runningRun: running,
          lastRun,
          recentRuns: myRuns.slice(0, 12),
        };
      });

    const finishedRuns = visibleRuns.filter((r) => r.state === "finished" && r.outcome);
    const inbox = finishedRuns.slice(0, 80).map((r) => ({
      runId: r.id,
      automationId: r.automationId,
      automationName: r.automationName,
      bot: r.bot ?? null,
      status: r.outcome!.status,
      summary: r.outcome!.summary,
      finishedAt: r.finishedAt ?? r.startedAt,
      terminal: r.terminal ?? null,
      space: r.space ?? null,
      tab: r.tab ?? null,
      resultPath: r.resultPath ?? null,
      worktreePath: r.worktreePath ?? null,
      branch: r.branch ?? null,
      read: Boolean(inboxState.read[r.id]),
      archived: Boolean(inboxState.archived[r.id]),
    }));

    const snapshot = {
      version: 1,
      pid: process.pid,
      mode: MODE,
      startedAt: this.startedAt,
      heartbeatAt: Date.now(),
      canDeleteRuns: true,
      paused: this.config.paused,
      config: this.config,
      launchAgent: { installed: laInstalled, loaded: laLoaded },
      modules: {
        triggers: [...this.triggers.keys()],
        actions: [...this.actions.keys()],
        sinks: [...this.sinks.keys()],
      },
      running: [...this.activeRuns.values()].map((ar) => ar.record),
      queued: this.queue.length,
      automations,
      inbox,
      recentRuns: visibleRuns.slice(0, 60),
    };

    await this.store.writeSnapshot(snapshot);
  }
}

const runner = new AutomationRunner();
runner.start().catch((e) => {
  console.error("Runner fatal error:", e);
  process.exit(1);
});
