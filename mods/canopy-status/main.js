import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, checking, props, nextCommand } from "herdr";
import { Scanner, PortsPopup, portsButton, togglePopup, scannable } from "./ports-ui.js";
import { UsageChecker, UsagePopover, usageChip, usageRefresh, toggleUsage } from "./usage-ui.js";

// Clone of the shipped workspace-status bar, plus a Ports button and a plan usage chip at
// the bottom right. The chip shows one agent's limits (Claude Code, Codex or an Antigravity
// quota group), checked in the background with each agent's own CLI (see usage.js and
// usage-ui.js); clicking it opens a popover with every agent's usage, where you pick the
// one the bar shows. Time left is computed on every render.

const TICK_MS = 30000;
const PORTS_MS = 15_000;

export default class MyStatus extends View {
  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying. keys() copies every binding
  // into the script (about 1.4 ms, measured), so the text is kept for 30s instead of being
  // worked out on each of the bar's renders.
  hint(t) {
    if (this.hintText && Date.now() - this.hintAt < 30000) return this.hintText;
    this.hintAt = Date.now();
    return (this.hintText = this.paletteHint());
  }

  paletteHint() {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  init(_props, cx) {
    // The Ports and Plan usage popovers are this mod too, opened from the bar.
    const view = props()?.view;
    if (view === "ports" || view === "usage") {
      this.popup = view === "ports" ? new PortsPopup() : new UsagePopover();
      this.popup.init(cx);
      return;
    }
    this.ports = new Scanner();
    this.usage = new UsageChecker();
    if (checking()) return;
    // Usage checks that are due, and countdowns. The checker skips a hidden window, and the
    // first tick after it shows again catches up.
    this.usage.tick(cx, true);
    cx.timer.every(TICK_MS, (cx) => { this.usage.tick(cx); cx.notify(); });
    this.pollPorts(cx, true);
    cx.timer.every(PORTS_MS, (cx) => { if (window()?.visible !== false) this.pollPorts(cx); });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "ports" && scannable()) togglePopup(this.ports);
        else if (command === "usage") toggleUsage(this.usage);
      }
    });
  }

  close(cx) {
    this.popup?.close(cx);
  }

  pollPorts(cx, force = false) {
    cx.spawn(async (cx) => { if (await this.ports.poll(force)) cx.notify(); });
  }

  render(cx) {
    if (this.popup) return this.popup.render(cx);
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    const chip = usageChip(t, this.usage);
    const refresh = chip ? usageRefresh(t, this.usage) : null;
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} agents`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().flex_1())
      .when(scannable(), (el) => el.child(portsButton(t, this.ports)))
      .child(h_flex().id("open-board").gap(6).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .tooltip("Workspace board (⌘⇧B)").on_click(() => run("mod.open", { name: "board" }))
        .child(svg("mods/board/icons/board.svg").size(13)).child("Board"))
      .when(Boolean(chip), (el) => el.child(h_flex().gap(2).items_center().child(chip)
        .when(Boolean(refresh), (el) => el.child(refresh))))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
