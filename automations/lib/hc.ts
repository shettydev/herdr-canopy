import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import * as crypto from "node:crypto";
import type { ExecResult, HcEventMessage, HcTerminalSnapshot, Logger } from "./types.ts";

export const HOME = os.homedir();
export const APP_HOME = process.env.HERDR_APP_HOME || path.join(HOME, ".config", "herdr-app");
export const CORE_HOME = path.join(HOME, ".config", "herdr-core");

export function expandTilde(p: string | null | undefined): string {
  if (!p) return HOME;
  if (p === "~") return HOME;
  if (p.startsWith("~/")) return path.join(HOME, p.slice(2));
  return p;
}

export function enrichedEnv(extra?: Record<string, string>): Record<string, string> {
  const existingPath = process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
  const wanted = [
    path.join(HOME, ".local", "bin"),
    path.join(HOME, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ];
  const merged = [...new Set([...wanted, ...existingPath.split(":").filter(Boolean)])].join(":");
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) base[k] = v;
  }
  return {
    ...base,
    HOME,
    PATH: merged,
    ...(extra ?? {}),
  };
}

export async function runExec(
  cmd: string,
  args: string[] = [],
  opts: { cwd?: string; on?: string | null; timeout?: number; env?: Record<string, string> } = {},
): Promise<ExecResult> {
  if (opts.on) {
    // Run on remote machine via `hc exec --on <machine>`
    const remoteCmd = [cmd, ...args].map(shellQuote).join(" ");
    const full = opts.cwd ? `cd ${shellQuote(opts.cwd)} && ${remoteCmd}` : remoteCmd;
    return runHc(["exec", "--on", opts.on, "sh", "-lc", full], { timeout: opts.timeout });
  }
  const proc = Bun.spawn([cmd, ...args], {
    cwd: opts.cwd ? expandTilde(opts.cwd) : undefined,
    env: enrichedEnv(opts.env),
    stdout: "pipe",
    stderr: "pipe",
  });
  const timeoutMs = opts.timeout ?? 60_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill(); } catch {}
    }, timeoutMs);
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);
  if (timedOut) {
    return { code: 124, stdout, stderr: `${stderr}\nCommand timed out after ${timeoutMs}ms`.trim() };
  }
  return { code, stdout, stderr };
}

export async function runHc(args: string[], opts: { timeout?: number } = {}): Promise<ExecResult> {
  return runExec("hc", args, { timeout: opts.timeout ?? 60_000 });
}

export async function ensureHcServer(log: Logger): Promise<boolean> {
  const st = await runHc(["server", "status"], { timeout: 10_000 });
  if (st.code === 0) return true;
  log.info("hc server not running; starting it");
  const started = await runHc(["server", "start"], { timeout: 15_000 });
  if (started.code !== 0) {
    log.error("failed to start hc server", { stderr: started.stderr, stdout: started.stdout });
    return false;
  }
  return true;
}

export async function isHerdrAppRunning(): Promise<boolean> {
  const r = await runExec("herdr-app", ["status"], { timeout: 5_000 });
  return r.code === 0;
}

export function shellQuote(s: string): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function stripAnsi(text: string): string {
  // Strip CSI, OSC, and simple escape sequences
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-Z\\-_]/g, "")
    .replace(/\r/g, "");
}

export function randomHerdrId(prefix: "sp" | "tb"): string {
  return `${prefix}${crypto.randomBytes(16).toString("hex")}`;
}

// Find an existing local space in herdr-core's docs.json whose terminals live in `folder`
// or whose name matches `spaceName`, else generate a deterministic space ID for Automations.
export async function resolveSpaceAndTab(opts: {
  folder?: string | null;
  spaceHint?: string | null;
  machine?: string | null;
}): Promise<{ spaceId: string; tabId: string }> {
  const tabId = randomHerdrId("tb");
  if (opts.spaceHint && /^sp[a-zA-Z0-9]+$/.test(opts.spaceHint)) {
    return { spaceId: opts.spaceHint, tabId };
  }
  if (!opts.machine) {
    try {
      const docsPath = path.join(HOME, ".local", "state", "herdr-core", "default", "docs.json");
      const raw = await fs.readFile(docsPath, "utf8");
      const doc = JSON.parse(raw);
      const spaces = doc?.["herdr-app"]?.value?.spaces;
      if (Array.isArray(spaces) && spaces.length > 0) {
        const targetFolder = opts.folder ? path.resolve(expandTilde(opts.folder)) : null;
        if (opts.spaceHint) {
          const hint = opts.spaceHint.toLowerCase();
          const byName = spaces.find((s: any) =>
            String(s.name || "").toLowerCase() === hint || String(s.id || "").toLowerCase() === hint,
          );
          if (byName?.id) return { spaceId: byName.id, tabId };
        }
        // Check live terminals to match space by cwd
        if (targetFolder) {
          const ls = await runHc(["ls", "--json"], { timeout: 10_000 });
          if (ls.code === 0) {
            const parsed = JSON.parse(ls.stdout || "{}");
            const terms: HcTerminalSnapshot[] = parsed.terminals || [];
            // First check exact cwd match via hc get or ls cwd
            for (const t of terms) {
              if (!t.cwd) continue;
              const tCwd = path.resolve(expandTilde(t.cwd));
              if (tCwd === targetFolder || targetFolder.startsWith(tCwd + "/")) {
                const detail = await runHc(["get", t.address, "--json"], { timeout: 8_000 });
                if (detail.code === 0) {
                  const full = JSON.parse(detail.stdout || "{}");
                  const spId = full?.labels?.["herdr.space"];
                  if (spId) return { spaceId: spId, tabId };
                }
              }
            }
          }
        }
        // Fallback: use the first local space or deterministic automations space
        const autoSpace = spaces.find((s: any) => String(s.name || "").toLowerCase() === "automations");
        if (autoSpace?.id) return { spaceId: autoSpace.id, tabId };
      }
    } catch {}
  }
  // Deterministic fallback space ID for automations (Herdr creates a new space on next open)
  const hash = crypto
    .createHash("sha256")
    .update(`herdr-automations-space:${opts.machine || "local"}:${opts.spaceHint || "automations"}`)
    .digest("hex")
    .slice(0, 32);
  return { spaceId: `sp${hash}`, tabId };
}

// Detect Claude / jcode session ID for a live terminal (mirrors session-keeper's logic)
export async function detectTerminalSession(
  address: string,
): Promise<{ kind: "claude" | "jcode"; sessionId: string; resumeArgv: string[] } | null> {
  try {
    const r = await runHc(["get", address, "--json"], { timeout: 8_000 });
    if (r.code !== 0) return null;
    const t: HcTerminalSnapshot = JSON.parse(r.stdout || "{}");
    const fg = t.foreground;
    if (!fg?.argv?.length) return null;
    const bin = path.basename(fg.argv[0]);
    const args = fg.argv.slice(1);
    const flagVal = (names: string[]) => {
      for (let i = 0; i < args.length - 1; i++) {
        if (names.includes(args[i])) return args[i + 1];
      }
      return null;
    };
    if (bin === "claude") {
      let id = flagVal(["--resume", "-r"]);
      if (!id && fg.pid) {
        try {
          const f = JSON.parse(await fs.readFile(path.join(HOME, ".claude", "sessions", `${fg.pid}.json`), "utf8"));
          id = f?.sessionId || null;
        } catch {}
      }
      if (id) return { kind: "claude", sessionId: id, resumeArgv: ["claude", "--resume", id] };
    }
    if (bin === "jcode") {
      let id: string | null = null;
      if (fg.pid) {
        try {
          id = (await fs.readFile(path.join(HOME, ".jcode", "client_sessions", String(fg.pid)), "utf8")).trim() || null;
        } catch {}
      }
      id = id || flagVal(["--resume"]);
      if (!id) {
        try {
          id = (await fs.readFile(path.join(APP_HOME, "sessions", `${address}.jcode`), "utf8")).trim() || null;
        } catch {}
      }
      if (id) return { kind: "jcode", sessionId: id, resumeArgv: ["jcode", "--resume", id] };
    }
  } catch {}
  return null;
}

// Single shared `hc events --json` subscriber with automatic reconnect
export class HcEventBus {
  private listeners = new Set<(ev: HcEventMessage) => void>();
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private running = false;
  private log: Logger;

  constructor(log: Logger) {
    this.log = log;
  }

  subscribe(fn: (ev: HcEventMessage) => void): () => void {
    this.listeners.add(fn);
    if (!this.running) this.start();
    return () => {
      this.listeners.delete(fn);
    };
  }

  stop(): void {
    this.running = false;
    try { this.proc?.kill(); } catch {}
    this.proc = null;
  }

  private async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let backoff = 1000;
    while (this.running) {
      try {
        const proc = Bun.spawn(["hc", "events", "--json"], {
          env: enrichedEnv(),
          stdout: "pipe",
          stderr: "pipe",
        });
        this.proc = proc;
        backoff = 1000;
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        while (this.running) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line) as HcEventMessage;
              for (const fn of this.listeners) {
                try { fn(msg); } catch (err) {
                  this.log.warn("hc event listener error", { error: String(err) });
                }
              }
            } catch {}
          }
        }
        await proc.exited;
      } catch (e) {
        this.log.warn("hc events stream disconnected", { error: String(e) });
      } finally {
        this.proc = null;
      }
      if (!this.running) break;
      await Bun.sleep(backoff);
      backoff = Math.min(backoff * 2, 15_000);
    }
  }
}

export function extractTerminalStatus(t: HcTerminalSnapshot): string | null {
  if (!t.status) return null;
  if (typeof t.status === "string") return t.status;
  return t.status.state ?? null;
}

export function extractTerminalApp(t: HcTerminalSnapshot): string | null {
  if (t.status && typeof t.status === "object" && t.status.app) return t.status.app;
  if (t.foreground?.name) return t.foreground.name;
  if (t.argv?.[0]) return path.basename(t.argv[0]);
  return null;
}
