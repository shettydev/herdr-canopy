import { View, div, svg } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, exec, checking, shared, setShared } from "herdr";

// Clone of the shipped workspace-status bar, plus a Claude usage chip at the bottom right.
// It polls `jcode usage --json` (jcode already holds the Claude OAuth login and reads the
// same limits Claude Code shows). Time left is computed from resets_at on every render.

const POLL_MS = 120000;
const TICK_MS = 30000;
const SPIN_MS = 900; // one full turn of the refresh icon

export function parseUsage(json) {
  const p = (json.providers || []).find((x) => /^anthropic/i.test(x.provider_name || ""));
  if (!p) return { error: "Claude isn't connected in jcode (run: jcode login)" };
  if (p.error) return { error: String(p.error) };
  const pick = (re) => {
    const l = (p.limits || []).find((x) => re.test(x.name || ""));
    return l ? { pct: l.usage_percent, resets_at: l.resets_at } : null;
  };
  return { five: pick(/5-hour/i), seven: pick(/7-day/i), account: p.provider_name };
}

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
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
    cx.timer.every(TICK_MS, (cx) => cx.notify()); // countdowns
  }

  // Polled every POLL_MS and on demand from the refresh button. One fetch at a time:
  // a click while one is running is ignored, and the button shows it is working.
  // A manual refresh also holds the spinner for one full turn, even when the fetch is instant,
  // and confirms with a brief check mark when the numbers came back.
  refresh(cx, manual = false) {
    if (this.loading) return;
    this.loading = true;
    this.updated = false;
    cx.notify();
    cx.spawn(async (cx) => {
      const started = Date.now();
      let next;
      try {
        const r = await exec("jcode", ["usage", "--json"], { timeout: 30000 });
        next = parseUsage(JSON.parse(r.stdout));
      } catch (e) {
        next = { error: `jcode usage failed: ${e?.message ?? e}` };
      }
      const prev = shared("claude.usage");
      // Keep the last good numbers through a transient failure.
      setShared("claude.usage", next.error && prev && !prev.error ? { ...prev, stale: true, fetchedAt: prev.fetchedAt } : { ...next, fetchedAt: Date.now() });
      if (manual) await cx.sleep(Math.max(0, SPIN_MS - (Date.now() - started)));
      this.loading = false;
      this.updated = manual && !next.error;
      cx.notify();
      if (this.updated) {
        await cx.sleep(1400);
        this.updated = false;
        cx.notify();
      }
    });
  }

  // One usage window: "5h [bar] 15% · 4h 40m".
  win(t, name, w) {
    const BAR = 54;
    const used = w ? Math.min(100, Math.max(0, w.pct)) : 0;
    const color = used >= 80 ? t.blocked : t.accent;
    return h_flex().gap(6).items_center()
      .child(name)
      .child(div().w(BAR).h(5).rounded(3).bg(t.border)
        .child(div().w(used > 0 ? Math.max(3, (BAR * used) / 100) : 0).h(5).rounded(3).bg(color)))
      .child(div().text_color(used >= 80 ? t.blocked : t.foreground).child(w ? `${Math.round(used)}%` : "?"))
      .child(div().text_color(t.dim).child(w ? `· ${timeLeft(w.resets_at)}` : ""));
  }

  chip(t) {
    const u = shared("claude.usage");
    return h_flex().id("claude-usage").gap(12).items_center()
      .tooltip("Claude usage: percent used and time until reset (5-hour and 7-day windows)")
      .child("Claude")
      .when(!u, (el) => el.child("…"))
      .when(Boolean(u?.error), (el) => el.child(div().text_color(t.blocked).child("usage unavailable")))
      .when(Boolean(u && !u.error), (el) => el.child(this.win(t, "5h", u.five)).child(this.win(t, "7d", u.seven)));
  }

  refreshButton(t) {
    const u = shared("claude.usage");
    const age = u?.fetchedAt ? ago(u.fetchedAt) : null;
    const done = t.done ?? t.ansi2;
    const label = this.loading ? "Refreshing Claude usage…"
      : this.updated ? "Claude usage updated"
      : u?.stale ? `Refresh Claude usage (showing older numbers${age ? `, last updated ${age}` : ""})`
      : age ? `Refresh Claude usage (updated ${age})` : "Refresh Claude usage";
    return Button.new("claude-usage-refresh").size(20).flex_none().flex().items_center().justify_center().rounded(5)
      .text_color(this.loading ? t.accent : this.updated ? done : t.muted)
      .when(this.loading, (el) => el.bg(t.accent + "24"))
      .when(!this.loading && this.updated, (el) => el.bg(done + "24"))
      .disabled(Boolean(this.loading))
      .when(!this.loading, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .focus((s) => s.bg(t.selected).text_color(t.foreground))
      .accessibility_label(label).tooltip(label)
      .on_click((_e, cx) => this.refresh(cx, true))
      .child(this.updated && !this.loading
        ? svg("mods/canopy-status/check.svg").size(12).flex_none()
        : svg("mods/canopy-status/refresh.svg").size(12).flex_none().when(Boolean(this.loading), (el) => el.spin(SPIN_MS)));
  }

  render() {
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
      .child(h_flex().id("open-board").gap(6).items_center().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .tooltip("Workspace board (⌘⇧B)").on_click(() => run("mod.open", { name: "board" }))
        .child(svg("mods/board/icons/board.svg").size(13)).child("Board"))
      .child(h_flex().gap(4).items_center().child(this.chip(t)).child(this.refreshButton(t)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}

// "just now", "5m ago", "2h ago"
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

// "4h 50m", "3d 22h", "12m", "now"
function timeLeft(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return "?";
  if (ms <= 0) return "now";
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${mm}m`;
  return `${mm}m`;
}
