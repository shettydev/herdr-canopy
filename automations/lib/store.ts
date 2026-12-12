import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Logger, RunRecord, RunnerConfig, StateStorage } from "./types.ts";

export const DEFAULT_CONFIG: RunnerConfig = {
  paused: false,
  maxConcurrency: 2,
  keepTabs: 15,
};

export interface InboxState {
  read: Record<string, number>;
  archived: Record<string, number>;
}

export interface RunnerNotification {
  id: string;
  at: number;
  title: string;
  body: string;
  level: "info" | "success" | "warning" | "error";
  terminal?: string | null;
  runId?: string;
  automationId?: string;
}

export interface UiCommand {
  id: string;
  at: number;
  type:
    | "run-now"
    | "pause-all"
    | "resume-all"
    | "kill-run"
    | "delete-run"
    | "reload"
    | "mark-read"
    | "archive-inbox"
    | "unarchive-inbox"
    | "set-config";
  automationId?: string;
  runId?: string;
  config?: Partial<RunnerConfig>;
}

let tempSeq = 0;

/**
 * Writes `file` by renaming a finished temp file over it, so readers never see half a file.
 * Each write gets its own temp name: writes started in the same millisecond used to share one,
 * and the second rename failed with ENOENT (at startup that killed the runner).
 */
async function writeAtomic(file: string, text: string): Promise<void> {
  const tmp = `${file}.tmp.${process.pid}.${++tempSeq}`;
  try {
    await fs.writeFile(tmp, text, "utf8");
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export class AutomationStore {
  readonly dataDir: string;
  readonly runsFile: string;
  readonly configFile: string;
  readonly inboxStateFile: string;
  readonly stateFile: string;
  readonly commandsFile: string;
  readonly notificationsFile: string;
  readonly kvDir: string;
  readonly runsDir: string;
  readonly pidFile: string;
  readonly logFile: string;
  readonly heartbeatFile: string;
  private lastSnapshot: string | null = null;
  private snapshotWrites: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.runsFile = path.join(dataDir, "runs.jsonl");
    this.configFile = path.join(dataDir, "config.json");
    this.inboxStateFile = path.join(dataDir, "inbox-state.json");
    this.stateFile = path.join(dataDir, "state.json");
    // A sibling of the data folder, so the mods' folder watches don't fire every 10s.
    this.heartbeatFile = path.join(path.dirname(dataDir), "automations-heartbeat");
    this.commandsFile = path.join(dataDir, "commands.jsonl");
    this.notificationsFile = path.join(dataDir, "notifications.jsonl");
    this.kvDir = path.join(dataDir, "kv");
    this.runsDir = path.join(dataDir, "runs");
    this.pidFile = path.join(dataDir, "runner.pid");
    this.logFile = path.join(dataDir, "runner.log");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.mkdir(this.kvDir, { recursive: true });
    await fs.mkdir(this.runsDir, { recursive: true });
  }

  createLogger(scope: string): Logger {
    const write = (level: string, msg: string, meta?: Record<string, unknown>) => {
      const line = JSON.stringify({
        ts: new Date().toISOString(),
        level,
        scope,
        msg,
        ...(meta ? { meta } : {}),
      });
      console.log(line);
      fs.appendFile(this.logFile, line + "\n").catch(() => {});
    };
    return {
      info: (msg, meta) => write("info", msg, meta),
      warn: (msg, meta) => write("warn", msg, meta),
      error: (msg, meta) => write("error", msg, meta),
    };
  }

  createStateStorage(namespace: string): StateStorage {
    const safeNs = namespace.replace(/[^a-zA-Z0-9._-]/g, "_");
    const file = path.join(this.kvDir, `${safeNs}.json`);
    const readMap = async (): Promise<Record<string, unknown>> => {
      try {
        return JSON.parse(await fs.readFile(file, "utf8"));
      } catch {
        return {};
      }
    };
    const writeMap = (m: Record<string, unknown>) => writeAtomic(file, JSON.stringify(m, null, 2));
    return {
      async get<T = unknown>(key: string): Promise<T | null> {
        const m = await readMap();
        return (key in m ? (m[key] as T) : null);
      },
      async set(key: string, value: unknown): Promise<void> {
        const m = await readMap();
        m[key] = value;
        await writeMap(m);
      },
      async delete(key: string): Promise<void> {
        const m = await readMap();
        delete m[key];
        await writeMap(m);
      },
    };
  }

  async readConfig(): Promise<RunnerConfig> {
    try {
      const raw = JSON.parse(await fs.readFile(this.configFile, "utf8"));
      return { ...DEFAULT_CONFIG, ...raw };
    } catch {
      await this.writeConfig(DEFAULT_CONFIG);
      return { ...DEFAULT_CONFIG };
    }
  }

  async writeConfig(cfg: RunnerConfig): Promise<void> {
    await writeAtomic(this.configFile, JSON.stringify(cfg, null, 2) + "\n");
  }

  async readInboxState(): Promise<InboxState> {
    try {
      const raw = JSON.parse(await fs.readFile(this.inboxStateFile, "utf8"));
      return {
        read: raw?.read && typeof raw.read === "object" ? raw.read : {},
        archived: raw?.archived && typeof raw.archived === "object" ? raw.archived : {},
      };
    } catch {
      return { read: {}, archived: {} };
    }
  }

  async writeInboxState(st: InboxState): Promise<void> {
    await writeAtomic(this.inboxStateFile, JSON.stringify(st, null, 2) + "\n");
  }

  async appendRun(record: RunRecord): Promise<void> {
    await fs.appendFile(this.runsFile, JSON.stringify(record) + "\n", "utf8");
  }

  async deleteRun(record: RunRecord): Promise<RunRecord> {
    if (record.state !== "finished") throw new Error("Only finished runs can be deleted.");
    if (!/^r-[a-z0-9]+-[a-z0-9]+$/.test(record.id)) throw new Error("Invalid run ID.");
    const dir = path.resolve(this.runsDir, record.id);
    if (dir !== path.resolve(record.runDir)) throw new Error("Invalid run folder.");
    if (record.deleted) return record;

    // Remove only the runner-owned folder, never a result path supplied by an action.
    await fs.rm(dir, { recursive: true, force: true });
    const deleted: RunRecord = {
      ...record,
      deleted: true,
      resultPath: null,
      outcome: record.outcome ? { status: record.outcome.status, summary: "" } : null,
    };
    // Keep the record for cooldowns and daily limits. The latest log entry wins after restart.
    await this.appendRun(deleted);
    return deleted;
  }

  // Loads recent run records (deduplicating by run.id so the latest state wins)
  async loadRuns(limit = 500): Promise<RunRecord[]> {
    try {
      const text = await fs.readFile(this.runsFile, "utf8");
      const lines = text.split("\n").filter(Boolean);
      const map = new Map<string, RunRecord>();
      for (const line of lines) {
        try {
          const rec = JSON.parse(line) as RunRecord;
          if (rec?.id) map.set(rec.id, rec);
        } catch {}
      }
      return [...map.values()]
        .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
        .slice(0, limit);
    } catch {
      return [];
    }
  }

  async appendNotification(n: RunnerNotification): Promise<void> {
    await fs.appendFile(this.notificationsFile, JSON.stringify(n) + "\n", "utf8");
  }

  async consumeCommands(): Promise<UiCommand[]> {
    try {
      const text = await fs.readFile(this.commandsFile, "utf8");
      if (!text.trim()) return [];
      await fs.writeFile(this.commandsFile, "", "utf8");
      const out: UiCommand[] = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as UiCommand);
        } catch {}
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Writes state.json only when something besides `heartbeatAt` changed. The sidebar mods
   * watch this folder and redraw Herdr's whole window on every write, so a heartbeat-only
   * rewrite every 10s cost three redraws and a Bots reload. Liveness goes to
   * `heartbeatFile` instead, which sits outside the watched folder.
   *
   * Writes run one at a time in call order, so an older snapshot never lands over a newer one.
   */
  writeSnapshot(snapshot: Record<string, unknown>): Promise<boolean> {
    const write = this.snapshotWrites.then(async () => {
      const { heartbeatAt: _beat, ...rest } = snapshot;
      const key = JSON.stringify(rest);
      if (key === this.lastSnapshot) return false;
      await writeAtomic(this.stateFile, JSON.stringify(snapshot, null, 2) + "\n");
      this.lastSnapshot = key;
      return true;
    });
    this.snapshotWrites = write.catch(() => {});
    return write;
  }

  async writeHeartbeat(at: number = Date.now()): Promise<void> {
    await writeAtomic(this.heartbeatFile, `${at}\n`);
  }

  async createRunDir(runId: string): Promise<string> {
    const dir = path.join(this.runsDir, runId);
    await fs.mkdir(dir, { recursive: true });
    return dir;
  }
}
