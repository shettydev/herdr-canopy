import * as path from "node:path";
import type { HcTerminalSnapshot, ModuleContext, TriggerEvent, TriggerModule } from "../../lib/types.ts";
import { extractTerminalApp, extractTerminalStatus } from "../../lib/hc.ts";

function normalizeApp(app: string | null): string {
  const s = (app || "").toLowerCase();
  if (s === "claude-code" || s === "claude_code") return "claude";
  return s;
}

function matchesApp(filter: unknown, app: string | null): boolean {
  if (!filter) return true;
  const list = (Array.isArray(filter) ? filter : [filter]).map((x) => normalizeApp(String(x)));
  const cur = normalizeApp(app);
  return list.some((want) => cur === want || cur.includes(want));
}

function matchesSpace(filter: unknown, t: HcTerminalSnapshot): boolean {
  if (!filter) return true;
  const wants = (Array.isArray(filter) ? filter : [filter]).map((x) => String(x).toLowerCase());
  const candidates = [
    t.labels?.["herdr.space"],
    t.labels?.["where"],
    t.cwd ? path.basename(t.cwd) : null,
    t.foreground?.cwd ? path.basename(t.foreground.cwd) : null,
  ]
    .filter(Boolean)
    .map((x) => String(x).toLowerCase());
  return wants.some((w) => candidates.some((c) => c === w || c.includes(w)));
}

function matchesLabels(filter: unknown, labels: Record<string, string> | undefined): boolean {
  if (!filter || typeof filter !== "object") return true;
  const map = labels ?? {};
  for (const [k, v] of Object.entries(filter as Record<string, unknown>)) {
    if (v === "*") {
      if (!(k in map)) return false;
    } else if (map[k] !== String(v)) {
      return false;
    }
  }
  return true;
}

const agentTrigger: TriggerModule = {
  kind: "trigger",
  id: "agent",

  start(ctx: ModuleContext, cfg: Record<string, unknown>, fire: (event: Partial<TriggerEvent>) => void): () => void {
    const prev = new Map<string, { status: string | null; turn: number; state: string }>();
    let primed = false;

    const wantStatuses = (Array.isArray(cfg.status) ? cfg.status : [cfg.status ?? "done"]).map((s) =>
      String(s).toLowerCase(),
    );
    const notFromRuns = cfg.not_from_runs === undefined ? true : Boolean(cfg.not_from_runs);
    const maxChainDepth = typeof ctx.automation.guards.chain_depth === "number"
      ? ctx.automation.guards.chain_depth
      : 2;

    const inspect = (t: HcTerminalSnapshot) => {
      const status = extractTerminalStatus(t);
      const turn = Number(t.turn ?? 0);
      const state = t.state;
      const old = prev.get(t.address);
      prev.set(t.address, { status, turn, state });

      if (!primed || !old) return;

      // Never trigger on runner's own internal terminal
      if (t.labels?.["herdr.runner"]) return;
      // Optional exclusion of terminals spawned by automation runs
      if (notFromRuns && t.labels?.["herdr.run"]) return;

      // Chain depth guard
      const sourceDepth = Number(t.labels?.["herdr.chain_depth"] ?? 0);
      if (Number.isFinite(sourceDepth) && sourceDepth >= maxChainDepth) return;

      // Match transition!
      // For `status: done`, match either explicit `done` OR `working -> idle` (jcode & claude
      // report `working -> idle` when the user was looking or when a turn finishes).
      let matched = false;
      for (const want of wantStatuses) {
        if (want === "done") {
          const becameDone = status === "done" && old.status !== "done";
          const finishedWork = old.status === "working" && (status === "idle" || status === "done");
          if (becameDone || finishedWork) { matched = true; break; }
        } else if (want === "finished" || want === "exit") {
          if (old.state === "live" && state === "finished") { matched = true; break; }
        } else if (status === want && old.status !== want) {
          matched = true;
          break;
        }
      }
      if (!matched) return;

      const app = extractTerminalApp(t);
      if (!matchesApp(cfg.app, app)) return;
      if (!matchesSpace(cfg.space, t)) return;
      if (!matchesLabels(cfg.labels ?? cfg.label, t.labels)) return;

      fire({
        trigger: "agent",
        at: Date.now(),
        chainDepth: sourceDepth + 1,
        sourceTerminal: t.address,
        sourceSpace: t.labels?.["herdr.space"] ?? undefined,
        sourceSpaceName: t.labels?.["where"] ?? undefined,
        sourceTab: t.labels?.["herdr.tab"] ?? undefined,
        sourceApp: app ?? undefined,
        sourceTitle: t.title ?? undefined,
        sourceCwd: t.foreground?.cwd || t.cwd || undefined,
        sourceStatus: status ?? state,
      });
    };

    const unsub = ctx.subscribeHcEvents((msg) => {
      if (Array.isArray(msg.terminals)) {
        for (const t of msg.terminals) inspect(t);
        primed = true;
      } else if (msg.terminal) {
        inspect(msg.terminal);
        primed = true;
      }
    });

    return () => {
      unsub();
    };
  },
};

export default agentTrigger;
