import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme, notify, watchFolder, readTextFile, window, settings } from "herdr";
import { CHROME_ICON, ICON, dataDir, findNode, isNarrow, readRunnerState, runnerStateKey } from "./utils.js";

const TABS = [
  { id: "spaces", label: "Spaces", short: "Spaces", icon: CHROME_ICON("layers") },
  { id: "bots", label: "Bots", short: "Bots", icon: ICON("bot") },
  { id: "automations", label: "Automations", short: "Auto", icon: ICON("zap") },
];

export class SidebarTabsController {
  constructor() {
    this.state = null;
    this.width = 268;
    this.seenNotifIds = new Set();
    this.notifPrimed = false;
    this.watch = null;
  }

  init(cx) {
    this.reload(cx);
    this.startWatch(cx);
    cx.timer.every(15_000, (cx) => {
      if (window()?.visible === false) return;
      this.reload(cx);
    });
  }

  close() {
    this.watch?.cancel();
  }

  startWatch(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          this.watch = watchFolder(dataDir());
          const changed = await this.watch;
          if (!changed.length) break;
          if (await this.loadNow()) cx.notify();
          await this.drainNotifications();
        } catch {
          await cx.sleep(3000);
        }
      }
    });
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      if (await this.loadNow()) cx.notify();
      await this.drainNotifications();
    });
  }

  // True when the tab bar would draw differently (it shows running and unread counts).
  // Every redraw of a mod redraws the whole window, so an unchanged state skips it.
  async loadNow() {
    this.state = await readRunnerState();
    const key = runnerStateKey(this.state);
    if (key === this.stateKey) return false;
    this.stateKey = key;
    return true;
  }

  async drainNotifications() {
    const raw = await readTextFile(`${dataDir()}/notifications.jsonl`);
    if (!raw) {
      this.notifPrimed = true;
      return;
    }
    const lines = raw.split("\n").filter(Boolean);
    for (const line of lines.slice(-30)) {
      try {
        const n = JSON.parse(line);
        if (!n?.id || this.seenNotifIds.has(n.id)) continue;
        this.seenNotifIds.add(n.id);
        // Only toast fresh notifications created after this window started watching
        if (this.notifPrimed && Date.now() - (n.at || 0) < 120_000) {
          notify({
            title: n.title || "Automation finished",
            body: n.body || "",
            level: n.level || "info",
            timeout: 7000,
            ...(n.terminal ? { action: { name: "pane.focus", args: { terminal: n.terminal } } } : {}),
          });
        }
      } catch {}
    }
    this.notifPrimed = true;
  }

  render() {
    const t = theme();
    const collapsed = isNarrow();
    const stack = findNode(layout(), "sidebar-stack");
    const active = stack?.active || "spaces";

    const inbox = this.state?.inbox ?? [];
    const unread = inbox.filter((i) => !i.archived && !i.read);
    const hasNeedsYou = unread.some((i) => i.status === "needs-you");
    const runningCount = (this.state?.running ?? []).length;
    const paused = Boolean(this.state?.paused);

    if (collapsed) {
      return h_flex()
        .id("sidebar-tabs-root")
        .size_full()
        .bg(t.chrome)
        .px(4)
        .gap(2)
        .items_center()
        .justify_center()
        .border_b(1)
        .border_color(t.border)
        .children(
          TABS.map((tab) => {
            const on = active === tab.id;
            const badgeDot =
              tab.id === "automations" && (unread.length > 0 || runningCount > 0 || paused)
                ? div()
                    .absolute()
                    .top(3)
                    .right(3)
                    .size(5)
                    .rounded_full()
                    .bg(hasNeedsYou || paused ? t.blocked : runningCount > 0 ? t.working : t.accent)
                : null;
            return div()
              .id(`stab-rail-${tab.id}`)
              .relative()
              .w(21)
              .h(24)
              .rounded(5)
              .flex()
              .items_center()
              .justify_center()
              .cursor_pointer()
              .text_color(on ? t.foreground : t.dim)
              .when(on, (el) => el.bg(t.selected))
              .when(!on, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
              .tooltip(
                tab.id === "automations" && unread.length > 0
                  ? `${tab.label} (${unread.length} unread)`
                  : tab.label,
              )
              .on_click(() => run("layout.select", { stack: "sidebar-stack", child: tab.id }))
              .child(svg(tab.icon).size(12).flex_none())
              .when(Boolean(badgeDot), (el) => el.child(badgeDot));
          }),
        );
    }

    // Segmented control: three equal icon cells and one sliding pill.
    // Widths come from the measured track so the pill lands exactly on a cell.
    const zoom = settings()?.zoom || 1;
    const PAD = 2;
    const GAP = 2;
    const trackW = this.trackW ?? Math.max(0, this.width - 16 - 2);
    const cellW = Math.max(0, (trackW - PAD * 2 - GAP * (TABS.length - 1)) / TABS.length);
    const activeIdx = Math.max(0, TABS.findIndex((tab) => tab.id === active));
    const pillLeft = PAD + activeIdx * (cellW + GAP);

    const autoBadge = () => {
      if (runningCount > 0) {
        return div()
          .absolute()
          .top(3)
          .right(5)
          .size(6)
          .rounded_full()
          .bg(t.working)
          .loop("opacity", { from: 0.35, to: 1, period: 1200 });
      }
      if (unread.length > 0) {
        return div()
          .absolute()
          .top(-3)
          .right(1)
          .min_w(12)
          .h(12)
          .px(3)
          .rounded_full()
          .flex()
          .items_center()
          .justify_center()
          .text_size(8.5)
          .font_semibold()
          .bg(hasNeedsYou ? t.blocked : t.accent)
          .text_color(hasNeedsYou ? t.background : t.accent_foreground)
          .child(unread.length > 9 ? "9+" : String(unread.length));
      }
      if (paused) {
        return div().absolute().top(3).right(5).size(6).rounded_full().bg(t.blocked);
      }
      return null;
    };

    return h_flex()
      .id("sidebar-tabs-root")
      .size_full()
      .bg(t.chrome)
      .px(8)
      .pb(4)
      .pt(2)
      .items_center()
      .on_size_change((size, cx) => {
        const w = size.width / zoom;
        if (Math.abs(w - this.width) > 1) {
          this.width = w;
          cx.notify();
        }
      })
      .child(
        h_flex()
          .id("stab-track")
          .relative()
          .flex_1()
          .h(26)
          .p(PAD)
          .gap(GAP)
          .rounded(7)
          .bg(t.surface)
          .border_1()
          .border_color(t.border)
          .items_center()
          .on_size_change((size, cx) => {
            // Border is 1px each side; the pill is positioned inside it.
            const w = size.width / zoom - 2;
            if (this.trackW == null || Math.abs(w - this.trackW) > 0.5) {
              this.trackW = w;
              cx.notify();
            }
          })
          .child(
            div()
              .id("stab-pill")
              .absolute()
              .top(PAD)
              .left(pillLeft)
              .w(cellW)
              .h(20)
              .rounded(5)
              .bg(t.raised)
              .border_1()
              .border_color(t.border)
              .transition("left", { duration: 200, easing: "ease-out" })
              .transition("width", { duration: 200, easing: "ease-out" }),
          )
          .children(
            TABS.map((tab) => {
              const on = active === tab.id;
              const badge = tab.id === "automations" ? autoBadge() : null;
              // Full label when it fits the cell (~6.2px per char at 11.5px), else the short one.
              const label = tab.label.length * 6.2 + 10 <= cellW ? tab.label : tab.short;
              const fade = { duration: 160, easing: "ease-out" };
              return div()
                .id(`stab-${tab.id}`)
                .relative()
                .flex_1()
                .min_w(0)
                .h(20)
                .rounded(5)
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .text_color(on ? t.foreground : t.muted)
                .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
                .tooltip(
                  tab.id === "automations" && unread.length > 0
                    ? `${tab.label} (${unread.length} unread)`
                    : tab.id === "automations" && runningCount > 0
                      ? `${tab.label} (${runningCount} running)`
                      : tab.label,
                )
                .accessibility_label(tab.label)
                .on_click(() => run("layout.select", { stack: "sidebar-stack", child: tab.id }))
                // Icon and label share the cell and cross-fade, so the cell never changes size.
                .child(
                  div()
                    .id(`stab-icon-${tab.id}`)
                    .absolute()
                    .inset_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .opacity(on ? 0 : 1)
                    .transition("opacity", fade)
                    .child(svg(tab.icon).size(13).flex_none()),
                )
                .child(
                  div()
                    .id(`stab-label-${tab.id}`)
                    .absolute()
                    .inset_0()
                    .px(4)
                    .flex()
                    .items_center()
                    .justify_center()
                    .opacity(on ? 1 : 0)
                    .transition("opacity", fade)
                    .text_size(11.5)
                    .font_medium()
                    .child(div().truncate().child(label)),
                )
                .when(Boolean(badge), (el) => el.child(badge));
            }),
          ),
      );
  }
}
