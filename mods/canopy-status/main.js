import { View, div, svg } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, exec, checking, shared, setShared, props, nextCommand } from "herdr";
import { USAGE_SCRIPT, parseClaudeUsage, ago, timeLeft } from "./usage.js";
import { Scanner, PortsPopup, portsButton, togglePopup, scannable } from "./ports-ui.js";

// Clone of the shipped workspace-status bar, plus a Ports button and a Claude usage chip
// at the bottom right. Time left is computed on every render.
//
// The chip shows Claude's plan limits as Claude Code's own `/usage` reports them, checked in
// the background with `claude -p /usage` (see usage.js): when the bar starts, every
// CHECK_MS while the window shows, and on the refresh button. The last numbers persist in
// shared "claude.usage", so the chip paints them at once on the next start too.

const CHECK_MS = 120000;
const MAX_BACKOFF_MS = 30 * 60000; // after failures: 4, 8, 16, then 30 minutes
const TICK_MS = 30000;
const PORTS_MS = 4000;
const SPIN_MS = 900; // one full turn of the refresh icon
const RESULT_MS = 2400; // how long the button shows what a click found

export default class MyStatus extends View {
  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  init(_props, cx) {
    // The Ports popup is this mod too, opened by the bar's Ports button.
    if (props()?.view === "ports") {
      this.popup = new PortsPopup();
      this.popup.init(cx);
      return;
    }
    this.ports = new Scanner();
    this.result = null; // what the last click found: "updated" | "failed"
    this.nextCheckAt = 0;
    this.failures = 0;
    if (checking()) return;
    this.refresh(cx);
    // Countdowns, and the next check when it's due. Only while the window shows: nobody reads
    // a hidden bar, and the first tick after it shows again catches up.
    cx.timer.every(TICK_MS, (cx) => {
      if (window()?.visible !== false && Date.now() >= this.nextCheckAt) this.refresh(cx);
      cx.notify();
    });
    this.pollPorts(cx, true);
    cx.timer.every(PORTS_MS, (cx) => { if (window()?.visible !== false) this.pollPorts(cx); });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "ports" && scannable()) togglePopup(this.ports);
      }
    });
  }

  close(cx) {
    this.popup?.close(cx);
  }

  pollPorts(cx, force = false) {
    cx.spawn(async (cx) => { if (await this.ports.poll(force)) cx.notify(); });
  }

  // One check at a time. A click holds the spinner for one full turn, then shows a check mark
  // or, when it failed, the reason. A failure keeps the last good numbers (marked stale) and
  // waits longer before the next automatic check.
  refresh(cx, manual = false) {
    if (this.busy) return;
    this.busy = true;
    if (manual) { this.loading = true; this.result = null; }
    cx.notify();
    cx.spawn(async (cx) => {
      const started = Date.now();
      let next;
      try {
        const r = await exec("sh", ["-c", USAGE_SCRIPT], { timeout: 60000 });
        next = r.code === 127 ? { error: "Claude Code isn't installed (the `claude` command wasn't found)" }
          : r.code !== 0 && !r.stdout.trim() ? { error: (r.stderr.trim().split("\n").pop() || `claude exited with ${r.code}`) }
          : parseClaudeUsage(r.stdout);
      } catch (e) {
        next = { error: `claude /usage didn't run: ${e?.message ?? e}` };
      }
      const prev = shared("claude.usage");
      const good = prev && !prev.error && prev.source === "claude" ? prev : null;
      setShared("claude.usage", next.error
        ? (good ? { ...good, stale: true, failure: next.error } : { source: "claude", error: next.error })
        : { source: "claude", ...next, fetchedAt: Date.now() });
      this.failures = next.error ? this.failures + 1 : 0;
      this.nextCheckAt = Date.now() + (this.failures ? Math.min(MAX_BACKOFF_MS, CHECK_MS * 2 ** this.failures) : CHECK_MS);
      if (manual) {
        await cx.sleep(Math.max(0, SPIN_MS - (Date.now() - started)));
        this.result = next.error ? "failed" : "updated";
      }
      this.loading = false;
      this.busy = false;
      cx.notify();
      if (manual) {
        const shown = this.result;
        await cx.sleep(RESULT_MS);
        if (this.result === shown) { this.result = null; cx.notify(); }
      }
    });
  }

  // One limit: "5h [bar] 47% · 3h 11m", the bar and number in `blocked` from 80%.
  win(t, name, w) {
    const used = w ? Math.min(100, Math.max(0, w.pct)) : 0;
    const color = used >= 80 ? t.blocked : t.accent;
    const W = 54;
    return h_flex().gap(6).items_center()
      .child(name)
      .child(div().w(W).h(5).rounded(3).bg(t.border)
        .child(div().w(used > 0 ? Math.max(3, (W * used) / 100) : 0).h(5).rounded(3).bg(color)))
      .child(div().text_color(used >= 80 ? t.blocked : t.foreground).child(w ? `${Math.round(w.pct)}%` : "?"))
      .when(Boolean(w?.resets_at), (el) => el.child(div().text_color(t.dim).child(`· ${timeLeft(w.resets_at)}`)));
  }

  // Every limit /usage reported, with when each resets, and how fresh the numbers are.
  details(u) {
    if (!u) return "Claude plan usage: checking…";
    if (u.error) return `Claude plan usage unavailable. ${u.error}`;
    const line = (name, w) => w && `${name}: ${Math.round(w.pct)}% used${w.resets_at ? `, resets in ${timeLeft(w.resets_at)}` : ""}`;
    return [
      "Claude plan usage, from Claude Code's /usage",
      line("Current session (5 hours)", u.five),
      line("This week, all models", u.seven),
      ...(u.models ?? []).map((m) => line(`This week, ${m.name}`, m)),
      u.stale ? `The last check failed (${u.failure}); these numbers are from ${ago(u.fetchedAt)}.`
        : u.fetchedAt ? `Checked ${ago(u.fetchedAt)}.` : "",
    ].filter(Boolean).join("\n");
  }

  chip(t) {
    const u = shared("claude.usage");
    return h_flex().id("claude-usage").gap(12).items_center()
      .tooltip(this.details(u))
      .child("Claude")
      .when(!u, (el) => el.child(div().text_color(t.dim).child("…")))
      .when(Boolean(u?.error), (el) => el.child(div().text_color(t.blocked).child("usage unavailable")))
      .when(Boolean(u && !u.error), (el) => el.child(this.win(t, "5h", u.five)).child(this.win(t, "7d", u.seven)));
  }

  refreshButton(t) {
    const u = shared("claude.usage");
    const done = t.done ?? t.ansi2;
    const label = this.loading ? "Checking Claude usage…"
      : this.result === "updated" ? "Claude usage updated"
      : this.result === "failed" ? `Couldn't check Claude usage: ${u?.failure ?? u?.error ?? "unknown error"}`
      : `Check Claude usage now${u?.fetchedAt ? ` (checked ${ago(u.fetchedAt)})` : ""}`;
    const tint = this.loading ? t.accent : this.result === "updated" ? done : this.result === "failed" ? t.blocked : null;
    return Button.new("claude-usage-refresh").size(20).flex_none().flex().items_center().justify_center().rounded(5)
      .text_color(tint ?? t.muted)
      .when(Boolean(tint), (el) => el.bg(tint.slice(0, 7) + "24"))
      .disabled(Boolean(this.loading))
      .when(!this.loading, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .focus((s) => s.bg(t.selected).text_color(t.foreground))
      .accessibility_label(label).tooltip(label)
      .on_click((_e, cx) => this.refresh(cx, true))
      .child(svg(`mods/canopy-status/${this.result === "updated" && !this.loading ? "check" : "refresh"}.svg`).size(12).flex_none()
        .when(Boolean(this.loading), (el) => el.spin(SPIN_MS)));
  }

  render(cx) {
    if (this.popup) return this.popup.render(cx);
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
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
      .child(h_flex().gap(4).items_center().child(this.chip(t)).child(this.refreshButton(t)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
