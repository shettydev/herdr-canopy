import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, exec, checking, shared, setShared } from "herdr";

// Clone of the shipped workspace-status bar, plus a Claude usage chip at the bottom right.
// It polls `jcode usage --json` (jcode already holds the Claude OAuth login and reads the
// same limits Claude Code shows). Time left is computed from resets_at on every render.

const POLL_MS = 120000;
const TICK_MS = 30000;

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

  refresh(cx) {
    cx.spawn(async (cx) => {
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
      cx.notify();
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
      .child(this.chip(t))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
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
