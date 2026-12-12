import { View, div, svg } from "gpui-kit";
import { Button, v_flex, h_flex } from "gpui-base";
import { checking, notify, props, run, terminals, theme, watchFolder, window } from "herdr";
import { SidebarTabsController } from "./sidebar-tabs.js";
import { FileEditorController } from "./editor.js";
import { AutomationForm } from "./form.js";
import { button } from "./form-view.js";
import { BotForm } from "./bot-form.js";
import {
  CHROME_ICON,
  ICON,
  automationFiles,
  automationsDir,
  countdown,
  dataDir,
  describeTriggers,
  formatDuration,
  isNarrow,
  isRunnerAlive,
  openAutomationForm,
  openFileInPane,
  outcomeMeta,
  readRunnerState,
  relativeTime,
  runLocation,
  runnerStateKey,
  runLaunchAgentCli,
  sendRunnerCommand,
  shortFolder,
  toggleAutomationEnabled,
} from "./utils.js";

// How long a "Run now" click shows as starting before the runner reports the run.
const PENDING_RUN_MS = 20_000;

export default class Automations extends View {
  init(_props, cx) {
    const p = props();
    this.mode = p?.sidebarTabs ? "tabs" : p?.automationForm ? "form" : p?.botForm ? "botForm" : p?.editFile ? "editor" : "panel";
    if (this.mode === "tabs") {
      this.tabs = new SidebarTabsController();
      if (!checking()) this.tabs.init(cx);
      return;
    }
    if (this.mode === "editor") {
      this.editor = new FileEditorController(p.editFile, p.title);
      if (!checking()) this.editor.init(cx);
      return;
    }
    if (this.mode === "form") {
      this.form = new AutomationForm(p.ruleFile);
      if (!checking()) this.form.init(cx);
      return;
    }
    if (this.mode === "botForm") {
      this.form = new BotForm(p.botId);
      if (!checking()) this.form.init(cx);
      return;
    }

    this.state = null;
    this.rules = null;
    this.loadingRules = true;
    this.loading = true;
    this.expanded = new Set();
    this.showArchived = false;
    this.inboxFolded = false;
    this.busyAction = null;
    this.watch = null;
    // automation id → when Run now was clicked, until the runner lists the run.
    this.pendingRuns = new Map();

    if (checking()) {
      this.loading = false;
      this.loadingRules = false;
      return;
    }

    this.refresh(cx);
    this.startWatch(cx);
    this.watchRules(cx);
    // Rules have their own folder watch; this only catches the runner starting or stopping
    // (its heartbeat) and keeps "in 5m" labels current, redrawing only when either changed.
    cx.timer.every(15_000, (cx) => {
      if (window()?.visible === false) return;
      if (this.prunePendingRuns(this.state?.running ?? [])) cx.notify();
      this.refreshState(cx);
    });
  }

  async close() {
    this.tabs?.close();
    this.editor?.close();
    this.form?.close();
    this.watch?.cancel();
    this.ruleWatch?.cancel();
  }

  startWatch(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          this.watch = watchFolder(dataDir());
          const changed = await this.watch;
          if (!changed.length) break;
          this.setState(await readRunnerState(), cx);
        } catch {
          await cx.sleep(3000);
        }
      }
    });
  }

  refresh(cx) {
    this.refreshState(cx, true);
    this.refreshRules(cx);
  }

  refreshState(cx, force = false) {
    cx.spawn(async (cx) => this.setState(await readRunnerState(), cx, force));
  }

  // Every redraw of a mod redraws the whole window: skip it when the runner shows the same,
  // except once a minute for the relative times.
  setState(state, cx, force = false) {
    const key = runnerStateKey(state);
    const stale = Date.now() - (this.drawnAt ?? 0) >= 60_000;
    this.state = state;
    if (!force && !this.loading && key === this.stateKey && !stale) return;
    this.stateKey = key;
    this.drawnAt = Date.now();
    this.loading = false;
    cx.notify();
  }

  watchRules(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          this.ruleWatch = watchFolder(automationsDir());
          const changed = await this.ruleWatch;
          if (!changed.length) break;
          if (changed.some((file) => file === automationsDir() || file.endsWith(".md"))) this.refreshRules(cx);
        } catch {
          await cx.sleep(3000);
        }
      }
    });
  }

  refreshRules(cx) {
    const request = (this.ruleRequest ?? 0) + 1;
    this.ruleRequest = request;
    cx.spawn(async (cx) => {
      try {
        const rules = await automationFiles("list");
        if (request !== this.ruleRequest) return;
        this.rules = rules;
        this.rulesError = null;
      } catch (error) {
        if (request !== this.ruleRequest) return;
        this.rulesError = String(error?.message ?? error);
      } finally {
        if (request === this.ruleRequest) {
          this.loadingRules = false;
          cx.notify();
        }
      }
    });
  }

  doAsync(label, fn, cx) {
    if (this.busyAction) return;
    this.busyAction = label;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await fn();
      } catch (e) {
        notify({ title: "Automation action failed", body: String(e?.message ?? e), level: "error", timeout: 4000 });
      } finally {
        await cx.sleep(200);
        this.state = await readRunnerState();
        this.busyAction = null;
        cx.notify();
      }
    });
  }

  /** Drops pending "Run now" clicks the runner has picked up or that timed out; true if any went. */
  prunePendingRuns(running) {
    let changed = false;
    for (const [id, at] of this.pendingRuns) {
      const picked = running.some((r) => r.automationId === id && r.startedAt >= at - 5_000);
      if (picked || Date.now() - at > PENDING_RUN_MS) {
        this.pendingRuns.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  startRun(auto, cx) {
    this.pendingRuns.set(auto.id, Date.now());
    this.doAsync("run-now", () => sendRunnerCommand({ type: "run-now", automationId: auto.id }), cx);
  }

  /** Brings a running run's tab forward: its terminal's pane, else its tab, else says why not. */
  focusRun(r, liveSet, name) {
    if (r.terminal && liveSet.has(r.terminal)) {
      run("pane.focus", { terminal: r.terminal });
      return;
    }
    if (r.tab && runLocation(r)) {
      if (r.space) run("space.select", { id: r.space });
      run("tab.select", { id: r.tab });
      return;
    }
    notify({
      title: name || r.automationName || "Automation",
      body: r.terminal ? "Its tab is closed. The run keeps going in the background." : "Still starting: its tab opens in a moment.",
      level: "info",
      timeout: 3000,
    });
  }

  /** "core › 8 · gamersberg-core", or what is happening when there is no tab yet. */
  describeRunWhere(r, liveSet) {
    const where = runLocation(r);
    const folder = shortFolder(r.worktreePath || r.cwd);
    const head = !r.terminal
      ? "Starting agent…"
      : where
        ? where.label
        : liveSet.has(r.terminal)
          ? `Terminal ${r.terminal}`
          : "Tab closed";
    return [head, folder, r.branch].filter(Boolean).join(" · ");
  }

  renderRunningNow(activeRuns, pending, automations, t, liveSet) {
    const nameOf = (id) => automations.find((a) => a.id === id)?.name ?? id;
    return v_flex()
      .flex_none()
      .gap(3)
      .pb(6)
      .child(
        h_flex()
          .h(24)
          .px(8)
          .gap(6)
          .items_center()
          .text_size(11)
          .font_medium()
          .text_color(t.working)
          .child("Running now")
          .child(div().text_color(t.dim).child(String(activeRuns.length + pending.length))),
      )
      .children(
        activeRuns.map((r) => {
          const kind = r.manual ? "Manual" : r.trigger === "schedule" ? "Scheduled" : r.trigger === "agent" ? "Relay" : r.trigger;
          return v_flex()
            .id(`running-${r.id}`)
            .px(8)
            .py(6)
            .gap(2)
            .rounded(8)
            .cursor_pointer()
            .bg(t.working + "14")
            .border_1()
            .border_color(t.working + "55")
            .hover((s) => s.bg(t.hover))
            .tooltip("Go to this run's tab")
            .on_click(() => this.focusRun(r, liveSet))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(svg(CHROME_ICON("spinner")).size(11).flex_none().text_color(t.working).spin(900))
                .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(r.automationName))
                .child(div().flex_none().text_size(10.5).text_color(t.dim).child(relativeTime(r.startedAt)))
                .child(this.iconBtn(`running-go-${r.id}`, CHROME_ICON("terminal"), "Go to tab", false, null, () => this.focusRun(r, liveSet)))
                .child(this.iconBtn(`running-stop-${r.id}`, ICON("stop"), "Stop run", false, null, (_e, cx) =>
                  this.doAsync("stop", () => sendRunnerCommand({ type: "kill-run", runId: r.id }), cx),
                )),
            )
            .child(
              h_flex()
                .pl(17)
                .gap(5)
                .items_center()
                .text_size(10.5)
                .child(div().flex_1().min_w(0).truncate().text_color(r.terminal ? t.muted : t.working).child(this.describeRunWhere(r, liveSet)))
                .when(Boolean(kind), (el) => el.child(div().flex_none().text_color(t.dim).child(kind))),
            );
        }),
      )
      .children(
        pending.map((id) =>
          h_flex()
            .id(`running-pending-${id}`)
            .px(8)
            .py(6)
            .gap(6)
            .rounded(8)
            .items_center()
            .border_1()
            .border_color(t.border)
            .child(svg(CHROME_ICON("spinner")).size(11).flex_none().text_color(t.dim).spin(900))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(nameOf(id)))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child("Queued…")),
        ),
      );
  }

  focusOrOpenResult(item, liveSet, cx) {
    if (item.runId && !item.read) {
      sendRunnerCommand({ type: "mark-read", runId: item.runId }).catch(() => {});
    }
    if (item.terminal && liveSet.has(item.terminal)) {
      run("pane.focus", { terminal: item.terminal });
      return;
    }
    if (item.resultPath) {
      openFileInPane(item.resultPath, `${item.automationName} · result`);
      return;
    }
    notify({ title: item.automationName, body: item.summary || "No terminal or result file", level: "info", timeout: 3000 });
    cx.notify();
  }

  iconBtn(id, iconPath, tooltip, active, tone, onClick) {
    const t = theme();
    return Button.new(id)
      .size(22)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(5)
      .cursor_pointer()
      .text_color(active ? (tone || t.accent) : t.muted)
      .when(active, (el) => el.bg((tone || t.accent) + "24"))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .focus((s) => s.bg(t.selected).text_color(t.foreground))
      .accessibility_label(tooltip)
      .tooltip(tooltip)
      .on_click((e, cx) => {
        cx.stop_propagation();
        onClick(e, cx);
      })
      .child(svg(iconPath).size(12.5).flex_none());
  }

  renderInbox(t, liveSet, cx) {
    const all = this.state?.inbox ?? [];
    const activeItems = all.filter((i) => !i.archived);
    const archivedItems = all.filter((i) => i.archived);
    const unreadCount = activeItems.filter((i) => !i.read).length;
    const shown = this.showArchived ? archivedItems.slice(0, 10) : activeItems.slice(0, 8);

    return v_flex()
      .flex_none()
      .gap(2)
      .pb(6)
      .child(
        h_flex()
          .id("auto-inbox-head")
          .h(26)
          .px(8)
          .gap(6)
          .items_center()
          .text_size(11)
          .font_medium()
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => {
            this.inboxFolded = !this.inboxFolded;
            cx.notify();
          })
          .child(svg(CHROME_ICON(this.inboxFolded ? "chevron-right" : "chevron-down")).size(11).flex_none())
          .child("Inbox")
          .when(unreadCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .h(15)
                .rounded(4)
                .flex()
                .items_center()
                .text_size(10)
                .font_semibold()
                .bg(t.accent + "26")
                .text_color(t.accent)
                .child(String(unreadCount)),
            ),
          )
          .child(div().flex_1())
          .when(archivedItems.length > 0 && !this.inboxFolded, (el) =>
            el.child(
              div()
                .id("auto-toggle-archived")
                .px(5)
                .h(17)
                .rounded(4)
                .flex()
                .items_center()
                .text_size(10)
                .text_color(this.showArchived ? t.foreground : t.dim)
                .when(this.showArchived, (s) => s.bg(t.raised))
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip("Show auto-archived runs (including nothing to report)")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.showArchived = !this.showArchived;
                  cx.notify();
                })
                .child(this.showArchived ? `Active (${activeItems.length})` : `Archived (${archivedItems.length})`),
            ),
          ),
      )
      .when(!this.inboxFolded && shown.length === 0, (el) =>
        el.child(
          div()
            .px(10)
            .py(4)
            .text_size(11.5)
            .text_color(t.dim)
            .child(this.showArchived ? "No archived runs yet" : "All caught up"),
        ),
      )
      .when(!this.inboxFolded && shown.length > 0, (el) =>
        el.children(
          shown.map((item) => {
            const meta = outcomeMeta(t, item.status);
            const live = Boolean(item.terminal && liveSet.has(item.terminal));
            const where = live ? runLocation(item) : null;
            return v_flex()
              .id(`inbox-${item.runId}`)
              .px(8)
              .py(6)
              .gap(3)
              .rounded(8)
              .cursor_pointer()
              .bg(item.read || item.archived ? t.chrome : t.surface)
              .border_1()
              .border_color(item.status === "needs-you" && !item.archived ? t.blocked + "55" : t.border)
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.focusOrOpenResult(item, liveSet, cx))
              .child(
                h_flex()
                  .gap(5)
                  .items_center()
                  .child(
                    div()
                      .px(4)
                      .h(15)
                      .rounded(4)
                      .flex()
                      .items_center()
                      .text_size(9.5)
                      .font_semibold()
                      .bg(meta.color + "24")
                      .text_color(meta.color)
                      .child(meta.label),
                  )
                  .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(item.automationName))
                  .child(div().flex_none().text_size(10.5).text_color(t.dim).child(relativeTime(item.finishedAt)))
                  .child(
                    this.iconBtn(
                      `inbox-arch-${item.runId}`,
                      CHROME_ICON(item.archived ? "chevron-left" : "x"),
                      item.archived ? "Restore to inbox" : "Archive",
                      false,
                      null,
                      (_e, cx) =>
                        this.doAsync(
                          "archive",
                          () => sendRunnerCommand({ type: item.archived ? "unarchive-inbox" : "archive-inbox", runId: item.runId }),
                          cx,
                        ),
                    ),
                  ),
              )
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.muted)
                  .truncate()
                  .child(item.summary || "Completed"),
              )
              .when(live || Boolean(item.branch), (el) =>
                el.child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .text_size(10)
                    .text_color(t.dim)
                    .when(live, (s) => s.child(div().flex_none().text_color(t.accent).child(`● ${where?.label ?? "Live tab"}`)))
                    .when(Boolean(item.branch), (s) => s.child(div().truncate().child(item.branch))),
                ),
              );
          }),
        ),
      );
  }

  renderAutomationRow(auto, runs, pending, t, liveSet, alive, cx) {
    const running = runs[0] ?? null;
    const isExpanded = this.expanded.has(auto.id);
    const lastStatus = auto.lastRun?.outcome?.status ?? null;
    const lastMeta = outcomeMeta(t, lastStatus);
    const triggerSummary = describeTriggers(auto.triggers);
    const nextText = auto.nextFireAt ? countdown(auto.nextFireAt) : "";
    const subline = auto.parseError
      ? `Parse error: ${auto.parseError}`
      : running
        ? `${runs.length > 1 ? `${runs.length} running` : "Running"} ${relativeTime(running.startedAt)} · ${this.describeRunWhere(running, liveSet)}`
        : pending
          ? "Starting…"
          : [auto.enabled ? null : "Disabled", triggerSummary, nextText].filter(Boolean).join(" · ");

    const statusGlyph = running || pending
      ? svg(CHROME_ICON("spinner")).size(12).flex_none().text_color(running ? t.working : t.dim).spin(900)
      : auto.parseError
        ? div().size(7).rounded_full().flex_none().bg(t.blocked)
        : lastStatus === "nothing" || !lastStatus
          ? div().size(7).rounded_full().flex_none().border(1.5).border_color(auto.enabled ? t.muted : t.dim)
          : div().size(7).rounded_full().flex_none().bg(lastMeta.color);

    return v_flex()
      .flex_none()
      .gap(2)
      .child(
        h_flex()
          .id(`auto-row-${auto.id}`)
          .px(8)
          .py(6)
          .gap(7)
          .rounded(8)
          .items_center()
          .cursor_pointer()
          .when(Boolean(running), (el) => el.bg(t.selected))
          .when(!running && isExpanded, (el) => el.bg(t.surface))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (this.expanded.has(auto.id)) this.expanded.delete(auto.id);
            else this.expanded.add(auto.id);
            cx.notify();
          })
          .child(
            div()
              .w(14)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .tooltip(running ? `Running in ${this.describeRunWhere(running, liveSet)}` : pending ? "Starting…" : lastStatus ? `Last run: ${lastMeta.label}` : "No runs yet")
              .child(statusGlyph),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(
                div()
                  .truncate()
                  .text_size(12.5)
                  .font_medium()
                  .text_color(auto.enabled || running ? t.foreground : t.muted)
                  .child(auto.name),
              )
              .child(
                div()
                  .truncate()
                  .text_size(10.5)
                  .text_color(auto.parseError ? t.blocked : running ? t.working : t.muted)
                  .child(subline),
              ),
          )
          .when(Boolean(running), (el) => el.child(
            this.iconBtn(`auto-go-${auto.id}`, CHROME_ICON("terminal"), "Go to the run's tab", false, null, () =>
              this.focusRun(running, liveSet, auto.name),
            ),
          ))
          .when(alive, (el) => el.child(
            running
              ? this.iconBtn(`auto-stop-${auto.id}`, ICON("stop"), runs.length > 1 ? "Stop latest run" : "Stop run", true, t.blocked, (_e, cx) =>
                  this.doAsync("stop", () => sendRunnerCommand({ type: "kill-run", runId: running.id }), cx),
                )
              : this.iconBtn(`auto-run-${auto.id}`, ICON("play"), pending ? "Starting…" : "Run now", Boolean(pending), null, (_e, cx) => {
                  if (!pending) this.startRun(auto, cx);
                }),
          ))
          .child(this.iconBtn(`auto-edit-icon-${auto.id}`, CHROME_ICON("square-pen"), "Edit automation", false, null, () =>
            openAutomationForm(auto.file, auto.name),
          ))
          .child(
            Button.new(`auto-toggle-${auto.id}`)
              .w(26)
              .h(14)
              .px(2)
              .rounded_full()
              .flex_none()
              .flex()
              .items_center()
              .cursor_pointer()
              .bg(auto.enabled ? t.accent : t.raised)
              .border_1()
              .border_color(auto.enabled ? t.accent : t.input)
              .justify_start()
              .selected(auto.enabled)
              .when(auto.enabled, (el) => el.justify_end())
              .focus((s) => s.border_color(t.foreground))
              .accessibility_label(`${auto.enabled ? "Disable" : "Enable"} ${auto.name}`)
              .tooltip(auto.enabled ? "Disable automation" : "Enable automation")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.doAsync("toggle", () => toggleAutomationEnabled(auto.file, !auto.enabled), cx);
              })
              .child(div().size(9).rounded_full().bg(auto.enabled ? t.accent_foreground : t.muted)),
          ),
      )
      .when(isExpanded, (el) => el.child(this.renderAutomationDetails(auto, runs, pending, t, liveSet, alive, cx)));
  }

  renderAutomationDetails(auto, runs, pending, t, liveSet, alive, cx) {
    // Live runs first, from the runner's own list, so they show even if the rule's history lags.
    const activeIds = new Set(runs.map((r) => r.id));
    const history = [...runs, ...(auto.recentRuns ?? []).filter((r) => !activeIds.has(r.id) && r.state !== "running")].slice(0, 5);
    const running = runs[0] ?? null;
    const agentName = auto.action?.cfg?.agent?.name;
    const botName = auto.action?.cfg?.bot;
    const wt = auto.target?.worktree;
    const guards = [
      auto.guards?.cooldown ? `cooldown ${auto.guards.cooldown}` : null,
      auto.guards?.max_per_day ? `max ${auto.guards.max_per_day}/day` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    return v_flex()
      .mx(6)
      .mb(4)
      .p(8)
      .gap(6)
      .rounded(8)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .child(
            h_flex()
              .id(`auto-edit-${auto.id}`)
              .h(22)
              .px(7)
              .gap(5)
              .rounded(5)
              .bg(t.raised)
              .text_size(11)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click(() => openAutomationForm(auto.file, auto.name))
              .child(svg(CHROME_ICON("square-pen")).size(11))
              .child("Edit rule"),
          )
          .when(Boolean(running), (el) => el.child(
            h_flex()
              .id(`auto-go2-${auto.id}`)
              .h(22)
              .px(7)
              .gap(5)
              .rounded(5)
              .bg(t.working + "24")
              .text_size(11)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click(() => this.focusRun(running, liveSet, auto.name))
              .child(svg(CHROME_ICON("terminal")).size(11))
              .child("Go to run"),
          ))
          .when(alive, (el) => el.child(
            h_flex()
              .id(`auto-run2-${auto.id}`)
              .h(22)
              .px(7)
              .gap(5)
              .rounded(5)
              .bg(t.raised)
              .text_size(11)
              .text_color(pending ? t.dim : t.foreground)
              .when(!pending, (s) => s.cursor_pointer().hover((s) => s.bg(t.hover)))
              .tooltip(running ? "Starts a second run alongside the one already going" : "Run this automation now")
              .on_click((_e, cx) => {
                if (!pending) this.startRun(auto, cx);
              })
              .child(svg(ICON("play")).size(10))
              .child(pending ? "Starting…" : running ? "Run again" : "Run now"),
          )),
      )
      .child(
        v_flex()
          .gap(2)
          .text_size(10.5)
          .text_color(t.dim)
          .when(Boolean(agentName), (s) => s.child(`Agent: ${agentName}`))
          .when(Boolean(botName), (s) => s.child(`Bot: ${botName}${auto.action?.cfg?.session ? ` (${auto.action.cfg.session})` : ""}`))
          .when(Boolean(auto.target?.folder), (s) => s.child(`Target: ${auto.target.folder}${wt === "per-run" ? " · worktree" : ""}`))
          .when(Boolean(guards), (s) => s.child(`Guards: ${guards}`)),
      )
      .child(
        v_flex()
          .gap(2)
          .child(div().text_size(10.5).font_medium().text_color(t.muted).child("Recent runs"))
          .when(history.length === 0, (s) => s.child(div().text_size(11).text_color(t.dim).child("No runs yet")))
          .when(history.length > 0, (s) =>
            s.children(
              history.map((r) => {
                const st = r.state === "running" ? null : outcomeMeta(t, r.outcome?.status);
                const dur = r.finishedAt && r.startedAt ? formatDuration(r.finishedAt - r.startedAt) : "";
                const live = Boolean(r.terminal && liveSet.has(r.terminal));
                const canDelete = alive && this.state?.canDeleteRuns && r.state === "finished";
                const row = h_flex()
                  .id(`run-hist-${r.id}`)
                  .h(24)
                  .px(6)
                  .gap(6)
                  .rounded(5)
                  .items_center()
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    if (r.state === "running") {
                      this.focusRun(r, liveSet, auto.name);
                      return;
                    }
                    this.focusOrOpenResult(
                      {
                        runId: r.id,
                        automationName: auto.name,
                        terminal: r.terminal,
                        resultPath: r.resultPath,
                        summary: r.outcome?.summary,
                        read: true,
                      },
                      liveSet,
                      cx,
                    );
                  })
                  .child(
                    r.state === "running"
                      ? svg(CHROME_ICON("spinner")).size(10).flex_none().text_color(t.working).spin(900)
                      : div().size(6).rounded_full().flex_none().bg(st.color),
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .text_size(11)
                      .text_color(r.state === "running" ? t.working : t.foreground)
                      .child(r.state === "running" ? `Running · ${this.describeRunWhere(r, liveSet)}` : r.outcome?.summary || st.label),
                  )
                  .when(live && r.state !== "running", (el) => el.child(div().flex_none().text_size(9.5).text_color(t.accent).child(runLocation(r)?.label ?? "tab")))
                  .child(div().flex_none().text_size(10).text_color(t.dim).child(dur || relativeTime(r.startedAt)))
                  .when(Boolean(canDelete), (el) => el.child(this.iconBtn(
                    `run-delete-${r.id}`, ICON("trash"), `Delete run: ${r.outcome?.summary || st.label}`,
                    this.confirmRunDelete === r.id, t.ansi1, (_e, cx) => {
                      this.confirmRunDelete = this.confirmRunDelete === r.id ? null : r.id;
                      cx.notify();
                    },
                  )));
                return v_flex().gap(2).child(row)
                  .when(Boolean(canDelete) && this.confirmRunDelete === r.id, (el) =>
                    el.child(this.renderRunDeleteConfirmation(auto.id, r.id, t)),
                  );
              }),
            ),
          ),
      );
  }

  renderRunDeleteConfirmation(automationId, runId, t) {
    return v_flex().gap(5).px(6).py(6).rounded(5).bg(t.chrome).border_1().border_color(t.border)
      .child(div().text_size(11).text_color(t.foreground).child("Permanently delete this run and its result files?"))
      .child(h_flex().gap(5).flex_wrap()
        .child(button(t, `run-cancel-${runId}`, "Cancel", (_e, cx) => {
          this.confirmRunDelete = null;
          cx.notify();
        }))
        .child(button(t, `run-confirm-${runId}`, "Delete run", (_e, cx) => {
          this.confirmRunDelete = null;
          this.doAsync("delete-run", () => sendRunnerCommand({ type: "delete-run", automationId, runId }), cx);
        }, { danger: true, disabled: Boolean(this.busyAction) })));
  }

  renderCollapsed(t, alive, paused, runningCount, unreadCount, cx) {
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .py(6)
      .gap(6)
      .items_center()
      .child(
        div()
          .id("auto-rail-status")
          .w(32)
          .h(26)
          .rounded(6)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(
            !alive
              ? "Runner offline — click to start"
              : paused
                ? "Automations paused — click to resume"
                : runningCount > 0
                  ? `${runningCount} running`
                  : `${unreadCount} unread in inbox`,
          )
          .on_click((_e, cx) => {
            if (!alive) this.doAsync("start", () => runLaunchAgentCli("start"), cx);
            else if (paused) this.doAsync("resume", () => sendRunnerCommand({ type: "resume-all" }), cx);
            else run("layout.resize", { id: "sidebar", px: 268 });
          })
          .child(
            runningCount > 0
              ? svg(CHROME_ICON("spinner")).size(13).text_color(t.working).spin(900)
              : div().size(8).rounded_full().bg(!alive ? t.dim : paused ? t.blocked : unreadCount > 0 ? t.accent : t.ansi2),
          ),
      )
      .when(unreadCount > 0, (el) =>
        el.child(
          div()
            .id("auto-rail-unread")
            .w(32)
            .h(22)
            .rounded(6)
            .bg(t.accent + "24")
            .flex()
            .items_center()
            .justify_center()
            .text_size(10.5)
            .font_semibold()
            .text_color(t.accent)
            .tooltip(`${unreadCount} unread inbox results`)
            .on_click(() => run("layout.resize", { id: "sidebar", px: 268 }))
            .child(String(unreadCount)),
        ),
      )
      .child(
        this.iconBtn("auto-rail-new", CHROME_ICON("plus"), "New automation", false, null, () => openAutomationForm()),
      );
  }

  render(cx) {
    if (this.mode === "tabs") return this.tabs.render(cx);
    if (this.mode === "editor") return this.editor.render(cx);
    if (this.mode === "form" || this.mode === "botForm") return this.form.render();

    const t = theme();
    const collapsed = isNarrow();
    const liveSet = new Set(terminals().filter((x) => x.state === "live").map((x) => x.address));
    const alive = isRunnerAlive(this.state);
    const paused = Boolean(this.state?.paused);
    const laInstalled = Boolean(this.state?.launchAgent?.installed);
    const runnerRules = this.state?.automations ?? [];
    const byId = new Map(runnerRules.map((rule) => [rule.id, rule]));
    const automations = (this.rules ?? runnerRules).map((rule) => ({
      ...byId.get(rule.id),
      ...rule,
      ...(!alive ? { runningRun: null, nextFireAt: null } : {}),
    }));
    // The runner's own list of live runs is the one source of truth for "what is running":
    // a stopped runner runs nothing, whatever its last state file says.
    const activeRuns = alive ? [...(this.state?.running ?? [])].sort((a, b) => b.startedAt - a.startedAt) : [];
    const runsByAuto = new Map();
    for (const r of activeRuns) runsByAuto.set(r.automationId, [...(runsByAuto.get(r.automationId) ?? []), r]);
    this.prunePendingRuns(activeRuns);
    const pendingIds = alive ? [...this.pendingRuns.keys()].filter((id) => !runsByAuto.has(id)) : [];
    const runningCount = activeRuns.length;
    const unreadCount = (this.state?.inbox ?? []).filter((i) => !i.archived && !i.read).length;

    if (collapsed) {
      return this.renderCollapsed(t, alive, paused, runningCount, unreadCount, cx);
    }

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(14)
          .pr(8)
          .gap(4)
          .flex_none()
          .items_center()
          .child(
            div()
              .size(6)
              .rounded_full()
              .flex_none()
              .bg(!alive ? t.dim : paused ? t.blocked : t.ansi2)
              .tooltip(
                !alive
                  ? "Runner offline"
                  : paused
                    ? `Runner paused (PID ${this.state.pid})`
                    : `Runner active (${this.state.mode} · PID ${this.state.pid})`,
              ),
          )
          .child(div().pl(3).flex_1().truncate().text_size(11.5).font_medium().text_color(t.dim).child("Automations"))
          .child(
            this.iconBtn(
              "auto-bg-toggle",
              ICON("power"),
              laInstalled
                ? "Run when Herdr is closed: ON (LaunchAgent installed) — click to disable"
                : "Run when Herdr is closed: OFF — click to install LaunchAgent",
              laInstalled,
              t.accent,
              (_e, cx) =>
                this.doAsync(
                  "launchagent",
                  async () => {
                    const res = await runLaunchAgentCli(laInstalled ? "remove" : "install");
                    notify({
                      title: laInstalled ? "Background LaunchAgent removed" : "Run when Herdr is closed: ON",
                      body: res.error || (laInstalled ? "Runner now stops when you quit Herdr" : "dev.herdr.runner LaunchAgent installed"),
                      level: res.error ? "error" : "success",
                      timeout: 3500,
                    });
                  },
                  cx,
                ),
            ),
          )
          .child(
            this.iconBtn(
              "auto-pause-all",
              ICON(paused ? "play" : "pause"),
              paused ? "Resume all automations" : "Pause all automations & stop running tasks",
              paused,
              t.blocked,
              (_e, cx) =>
                this.doAsync("pause", () => sendRunnerCommand({ type: paused ? "resume-all" : "pause-all" }), cx),
            ),
          )
          .child(
            this.iconBtn("auto-new", CHROME_ICON("plus"), "New automation", false, null, () => openAutomationForm()),
          ),
      )
      .when(!this.loading && !alive, (el) =>
        el.child(
          h_flex()
            .mx(8)
            .mb(6)
            .px(8)
            .py(6)
            .gap(6)
            .rounded(7)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .items_center()
            .child(div().flex_1().text_size(11).text_color(t.muted).child("Runner is stopped"))
            .child(
              div()
                .id("auto-start-runner")
                .px(7)
                .h(20)
                .rounded(5)
                .bg(t.accent)
                .text_color(t.accent_foreground)
                .flex()
                .items_center()
                .text_size(10.5)
                .font_medium()
                .cursor_pointer()
                .on_click((_e, cx) => this.doAsync("start", () => runLaunchAgentCli("start"), cx))
                .child(this.busyAction === "start" ? "Starting…" : "Start"),
            ),
        ),
      )
      .when(alive && paused, (el) =>
        el.child(
          h_flex()
            .mx(8)
            .mb(6)
            .px(8)
            .py(5)
            .gap(6)
            .rounded(7)
            .bg(t.blocked + "1c")
            .border_1()
            .border_color(t.blocked + "44")
            .items_center()
            .child(div().flex_1().text_size(11).font_medium().text_color(t.blocked).child("All automations paused"))
            .child(
              div()
                .id("auto-resume-banner")
                .px(7)
                .h(20)
                .rounded(5)
                .bg(t.raised)
                .text_color(t.foreground)
                .flex()
                .items_center()
                .text_size(10.5)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.doAsync("resume", () => sendRunnerCommand({ type: "resume-all" }), cx))
                .child("Resume"),
            ),
        ),
      )
      .child(
        v_flex()
          .id("auto-scroll")
          .flex_1()
          .min_h(0)
          .px(6)
          .pb(12)
          .gap(2)
          .overflow_y_scrollbar()
          .mode("always")
          .when(this.loading || this.loadingRules, (el) =>
            el.child(div().px(10).py(8).text_size(11.5).text_color(t.dim).child("Loading automations…")),
          )
          .when(!this.loading && !this.loadingRules, (el) =>
            el
              .when(activeRuns.length > 0 || pendingIds.length > 0, (s) =>
                s.child(this.renderRunningNow(activeRuns, pendingIds, automations, t, liveSet)),
              )
              .child(this.renderInbox(t, liveSet, cx))
              .child(
                h_flex()
                  .h(24)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .text_size(11)
                  .font_medium()
                  .text_color(t.dim)
                  .child("Rules")
                  .child(div().text_color(t.dim).child(String(automations.length)))
                  .when(runningCount > 0, (s) =>
                    s.child(div().text_color(t.working).child(`· ${runningCount} running`)),
                  ),
              )
              .when(Boolean(this.rulesError), (s) =>
                s.child(div().px(8).py(4).text_size(11).text_color(t.blocked).child(this.rulesError)),
              )
              .when(automations.length === 0 && !this.rulesError, (s) =>
                s.child(
                  v_flex()
                    .mx(4)
                    .mt(4)
                    .p(10)
                    .gap(6)
                    .rounded(8)
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.border)
                    .child(div().text_size(12).font_medium().text_color(t.foreground).child("No automations yet"))
                    .child(
                      div()
                        .text_size(11)
                        .text_color(t.dim)
                        .child("Set up a bot to run on a schedule, when an agent finishes, or on demand."),
                    )
                    .child(
                      Button.new("auto-empty-create")
                        .self_start()
                        .px(8)
                        .h(24)
                        .rounded(6)
                        .bg(t.accent)
                        .text_color(t.accent_foreground)
                        .flex()
                        .items_center()
                        .text_size(11.5)
                        .font_medium()
                        .cursor_pointer()
                        .focus((st) => st.border_1().border_color(t.foreground))
                        .accessibility_label("New automation")
                        .on_click(() => openAutomationForm())
                        .child("New automation"),
                    ),
                ),
              )
              .when(automations.length > 0, (s) =>
                s.children(automations.map((auto) => this.renderAutomationRow(
                  auto, runsByAuto.get(auto.id) ?? [], pendingIds.includes(auto.id), t, liveSet, alive, cx,
                ))),
              ),
          ),
      );
  }
}
