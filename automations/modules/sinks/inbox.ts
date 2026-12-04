import type { ModuleContext, Outcome, RunRecord, SinkModule } from "../../lib/types.ts";
import { AutomationStore } from "../../lib/store.ts";

const inboxSink: SinkModule = {
  kind: "sink",
  id: "inbox",

  async deliver(
    ctx: ModuleContext,
    _cfg: Record<string, unknown>,
    run: RunRecord,
    outcome: Outcome,
  ): Promise<void> {
    const store = new AutomationStore(ctx.dataDir);
    const inbox = await store.readInboxState();

    // "nothing to report" and "skipped" runs auto-archive cleanly so the inbox stays focused
    if (outcome.status === "nothing" || outcome.status === "skipped") {
      inbox.archived[run.id] = Date.now();
      inbox.read[run.id] = Date.now();
      await store.writeInboxState(inbox);
    }
    // Unread items (report, needs-you, error, killed) naturally appear at the top of the inbox
    // because they are present in runs.jsonl and absent from inbox.archived.
  },
};

export default inboxSink;
