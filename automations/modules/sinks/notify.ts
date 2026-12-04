import * as os from "node:os";
import type { ModuleContext, Outcome, RunRecord, SinkModule } from "../../lib/types.ts";
import { isHerdrAppRunning } from "../../lib/hc.ts";
import { AutomationStore } from "../../lib/store.ts";

function asAppleScriptString(s: string): string {
  return `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ")}"`;
}

const notifySink: SinkModule = {
  kind: "sink",
  id: "notify",

  async deliver(
    ctx: ModuleContext,
    cfg: Record<string, unknown>,
    run: RunRecord,
    outcome: Outcome,
  ): Promise<void> {
    // Never spam notifications when there is nothing to report or precheck skipped
    if ((outcome.status === "nothing" || outcome.status === "skipped") && !cfg.always) {
      return;
    }

    const level =
      outcome.status === "needs-you"
        ? "warning"
        : outcome.status === "error" || outcome.status === "killed"
          ? "error"
          : "success";

    const prefix =
      outcome.status === "needs-you"
        ? "Needs you"
        : outcome.status === "error"
          ? "Failed"
          : outcome.status === "killed"
            ? "Stopped"
            : "Finished";

    const title = `${run.automationName} · ${prefix}`;
    const body = (outcome.summary || "Run finished").slice(0, 180);

    const appOpen = await isHerdrAppRunning();
    if (appOpen) {
      // Queue for the `automations` mod to display as a native clickable Herdr toast
      const store = new AutomationStore(ctx.dataDir);
      await store.appendNotification({
        id: `n-${run.id}-${Date.now()}`,
        at: Date.now(),
        title,
        body,
        level,
        terminal: run.terminal ?? null,
        runId: run.id,
        automationId: run.automationId,
      });
      return;
    }

    // Window is closed -> native macOS notification
    if (os.platform() === "darwin") {
      const script = `display notification ${asAppleScriptString(body)} with title ${asAppleScriptString("Herdr · " + title)}`;
      await ctx.exec("osascript", ["-e", script], { timeout: 5_000 }).catch((e) => {
        ctx.log.warn("macOS notification failed", { error: String(e) });
      });
    }
  },
};

export default notifySink;
