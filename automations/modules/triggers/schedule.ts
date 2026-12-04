import type { ModuleContext, TriggerEvent, TriggerModule } from "../../lib/types.ts";
import { nextCronAfter, parseCron, parseDurationMs, prevCronAtOrBefore } from "../../lib/yaml.ts";

const TICK_MS = 15_000;

const scheduleTrigger: TriggerModule = {
  kind: "trigger",
  id: "schedule",

  start(ctx: ModuleContext, cfg: Record<string, unknown>, fire: (event: Partial<TriggerEvent>) => void): () => void {
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const stateKey = `schedule:${ctx.automation.id}:${JSON.stringify(cfg)}`;

    const cronExpr = typeof cfg.cron === "string"
      ? cfg.cron
      : typeof cfg.preset === "string"
        ? cfg.preset
        : typeof cfg.value === "string"
          ? cfg.value
          : null;
    const everyMs = cfg.every ? parseDurationMs(cfg.every, 0) : 0;
    const onceRaw = typeof cfg.once === "string" ? cfg.once : typeof cfg.at === "string" ? cfg.at : null;
    const onceMs = onceRaw ? Date.parse(onceRaw) : NaN;
    const timeZone = typeof cfg.timezone === "string" ? cfg.timezone : undefined;
    const graceMs = parseDurationMs(cfg.grace, 15 * 60_000);

    let cronFields = null as ReturnType<typeof parseCron> | null;
    if (cronExpr && !everyMs && !Number.isFinite(onceMs)) {
      try {
        cronFields = parseCron(cronExpr);
      } catch (e) {
        ctx.log.error("Invalid cron expression", { automation: ctx.automation.id, cron: cronExpr, error: String(e) });
        return () => {};
      }
    }

    const reportNext = (ts: number | null) => {
      ctx.getNextFireReporter((fn) => fn(ts));
    };

    const tick = async () => {
      if (stopped) return;
      const now = Date.now();
      const saved = (await ctx.state.get<{ lastSlot?: number; firedOnce?: boolean; initializedAt?: number }>(stateKey)) ?? {};

      // 1. One-shot schedule (`once` / `at`)
      if (Number.isFinite(onceMs)) {
        if (saved.firedOnce) {
          reportNext(null);
          return;
        }
        if (now >= onceMs) {
          if (now - onceMs <= Math.max(graceMs, 60_000)) {
            await ctx.state.set(stateKey, { ...saved, firedOnce: true, lastSlot: onceMs });
            reportNext(null);
            fire({ trigger: "schedule", at: now, payload: { scheduledFor: onceMs, mode: "once" } });
          } else {
            // Missed beyond grace window; mark done so it doesn't fire late
            await ctx.state.set(stateKey, { ...saved, firedOnce: true });
            reportNext(null);
          }
        } else {
          reportNext(onceMs);
        }
        return;
      }

      // 2. Interval schedule (`every: 30m`)
      if (everyMs > 0) {
        const baseline = saved.lastSlot ?? saved.initializedAt ?? now;
        if (!saved.initializedAt && !saved.lastSlot) {
          await ctx.state.set(stateKey, { initializedAt: now });
        }
        const nextDue = baseline + everyMs;
        if (now >= nextDue) {
          const missedBy = now - nextDue;
          await ctx.state.set(stateKey, { ...saved, initializedAt: saved.initializedAt ?? now, lastSlot: now });
          reportNext(now + everyMs);
          if (missedBy <= Math.max(graceMs, everyMs)) {
            fire({ trigger: "schedule", at: now, payload: { scheduledFor: nextDue, mode: "every" } });
          }
        } else {
          reportNext(nextDue);
        }
        return;
      }

      // 3. Cron schedule (`cron` / preset) with wake catch-up within grace window
      if (cronFields) {
        const lastSlot = saved.lastSlot ?? 0;
        const prevSlot = prevCronAtOrBefore(cronFields, now, Math.max(graceMs, 60_000), timeZone);
        const nextSlot = nextCronAfter(cronFields, now, timeZone);
        reportNext(nextSlot);

        // First boot without prior state: only fire if we are right on the exact scheduled minute,
        // otherwise wait for the next scheduled slot (avoids surprise catch-up on brand-new automations).
        if (!saved.initializedAt && !lastSlot) {
          await ctx.state.set(stateKey, { initializedAt: now, lastSlot: prevSlot && now - prevSlot < 60_000 ? 0 : now });
          if (!prevSlot || now - prevSlot >= 60_000) return;
        }

        const effectiveLast = saved.lastSlot ?? saved.initializedAt ?? 0;
        if (prevSlot && prevSlot > effectiveLast && now - prevSlot <= Math.max(graceMs, 60_000)) {
          await ctx.state.set(stateKey, {
            ...saved,
            initializedAt: saved.initializedAt ?? now,
            lastSlot: prevSlot,
          });
          fire({
            trigger: "schedule",
            at: now,
            payload: {
              scheduledFor: prevSlot,
              caughtUp: now - prevSlot > 90_000,
              cron: cronExpr,
              timezone: timeZone ?? null,
            },
          });
        }
      }
    };

    tick().catch((e) => ctx.log.warn("schedule tick error", { error: String(e) }));
    timer = setInterval(() => {
      tick().catch((e) => ctx.log.warn("schedule tick error", { error: String(e) }));
    }, TICK_MS);

    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      reportNext(null);
    };
  },
};

export default scheduleTrigger;
