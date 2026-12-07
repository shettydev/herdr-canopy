// Plan usage in the status bar: a background checker for every agent's CLI, the
// bar's chip (the meter you picked) and the popover listing every meter. The
// popover is this same mod opened with props { view: "usage" }.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Button, ScrollHandle } from "gpui-base";
import { exec, theme, shared, setShared, settings, props, openOverlay, closeOverlay, window } from "herdr";
import { PROVIDERS, parseProvider, meters, activeMeter, ago, timeLeft } from "./usage.js";

const STATE = "plan.usage"; // { [provider]: { windows | groups | error | missing, fetchedAt, stale, failure } }
const CHOSEN = "plan.usage.active"; // the meter key shown in the bar

const ACTIVE_MS = 10 * 60000; // the agent in the bar
const OTHER_MS = 20 * 60000; // the rest
const MISSING_MS = 30 * 60000; // a CLI that isn't installed
const MAX_BACKOFF_MS = 30 * 60000; // after failures: twice as long each time, up to this
const FRESH_MS = 10 * 60000; // opening the popover checks anything older
const SPIN_MS = 900; // one full turn of the refresh icon
const RESULT_MS = 2400; // how long the bar's button shows what a click found

const WIDTH = 360;
const MAX_HEIGHT = 520;
const HEADER = 40;
const FOOTER = 28;
const alpha = (color, aa) => (color ?? "#888888").slice(0, 7) + aa;

// Shared by the bar and its popover copy (module code is shared by copies).
const popup = { id: null, closedAt: 0, checker: null };

export const usageState = () => shared(STATE) ?? {};
export const chosenKey = () => shared(CHOSEN) ?? null;
// Whether opening the popover re-checks agents whose numbers are older than FRESH_MS (on unless
// switched off in the popover's header). Each check runs that agent's CLI (Claude's: ~3 s, ~265 MB).
const ON_OPEN = "plan.usage.checkOnOpen";
export const checksOnOpen = () => shared(ON_OPEN) !== false;
const toggleChecksOnOpen = () => setShared(ON_OPEN, !checksOnOpen());

/**
 * Checks each agent's plan usage with its own CLI, one run per agent at a time.
 * The agent in the bar is checked every ACTIVE_MS, the others every OTHER_MS,
 * a CLI that isn't installed every MISSING_MS; failures back off. Nothing runs
 * while the window is hidden. Results persist in shared STATE, so the chip
 * paints the last numbers as soon as the app starts.
 */
export class UsageChecker {
  constructor() { this.busy = new Set(); this.nextAt = {}; this.failures = {}; this.result = null; }

  /** The meters, and the one in the bar. */
  view() {
    const list = meters(usageState());
    return { list, active: activeMeter(list, chosenKey()) };
  }

  /** Runs the checks that are due. `always`: even while the window is hidden (the first one). */
  tick(cx, always = false) {
    if (!always && window()?.visible === false) return;
    const active = this.view().active?.provider ?? "claude";
    const now = Date.now();
    for (const p of PROVIDERS) {
      if (this.nextAt[p.id] == null) this.nextAt[p.id] = 0;
      if (now >= this.nextAt[p.id] && !this.busy.has(p.id)) this.check(cx, p.id, false, p.id === active);
    }
  }

  /** Checks everything not checked in the last FRESH_MS (or everything, when `all`). */
  checkStale(cx, all = false) {
    const s = usageState();
    for (const p of PROVIDERS) {
      if (all || !s[p.id] || Date.now() - (s[p.id].fetchedAt ?? 0) > FRESH_MS) this.check(cx, p.id, all);
    }
  }

  check(cx, id, manual = false, active = false) {
    if (this.busy.has(id)) return;
    const provider = PROVIDERS.find((p) => p.id === id);
    this.busy.add(id);
    if (manual) this.result = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const started = Date.now();
      let next;
      try {
        const r = await exec("sh", ["-c", provider.script], { timeout: 60000 });
        next = r.code === 127 ? { missing: true }
          : !r.stdout.trim() ? { error: r.stderr.trim().split("\n").pop() || `${provider.name}'s CLI exited with ${r.code}` }
          : parseProvider(id, r.stdout);
      } catch (e) {
        next = { error: `${provider.name}'s CLI didn't run: ${e?.message ?? e}` };
      }
      const now = Date.now();
      const all = usageState();
      const prev = all[id];
      const good = prev && !prev.error && !prev.missing ? prev : null;
      const value = next.missing ? { missing: true, fetchedAt: now }
        : next.error ? (good ? { ...good, stale: true, failure: next.error } : { error: next.error, fetchedAt: now })
        : { ...next, fetchedAt: now };
      setShared(STATE, { ...usageState(), [id]: value });
      this.failures[id] = next.error ? (this.failures[id] ?? 0) + 1 : 0;
      const base = next.missing ? MISSING_MS : active ? ACTIVE_MS : OTHER_MS;
      this.nextAt[id] = now + (this.failures[id] ? Math.min(MAX_BACKOFF_MS, base * 2 ** this.failures[id]) : base);
      if (manual) await cx.sleep(Math.max(0, SPIN_MS - (now - started)));
      this.busy.delete(id);
      if (manual) this.result = { id, ok: !next.error && !next.missing, at: Date.now() };
      cx.notify();
      if (manual) {
        await cx.sleep(RESULT_MS);
        if (this.result?.id === id && Date.now() - this.result.at >= RESULT_MS - 50) { this.result = null; cx.notify(); }
      }
    });
  }
}

/** One window in the bar: "5h [bar] 47% · 3h 11m", in `blocked` from 80%. */
function barWindow(t, w) {
  const W = 54;
  if (w.paused) return h_flex().gap(6).items_center().child(w.label).child(div().text_color(t.dim).child("paused"));
  const used = Math.min(100, Math.max(0, w.pct));
  const hot = used >= 80;
  return h_flex().gap(6).items_center()
    .child(w.label)
    .child(div().w(W).h(5).rounded(3).bg(t.border)
      .child(div().w(used > 0 ? Math.max(3, (W * used) / 100) : 0).h(5).rounded(3).bg(hot ? t.blocked : t.accent)))
    .child(div().text_color(hot ? t.blocked : t.foreground).child(`${Math.round(w.pct)}%`))
    .when(Boolean(w.resets_at), (el) => el.child(div().text_color(t.dim).child(`· ${timeLeft(w.resets_at)}`)));
}

/** Every limit of a meter, for tooltips and screen readers. */
export function describe(m) {
  if (!m) return "Plan usage";
  if (m.error) return `${m.name}: usage unavailable. ${m.error}`;
  const line = (name, w) => `${name}: ${w.paused ? "paused" : `${Math.round(w.pct)}% used`}${w.resets_at ? `, resets in ${timeLeft(w.resets_at)}` : ""}`;
  return [
    `${m.name}${m.plan ? ` (${m.plan})` : ""}`,
    ...m.windows.map((w) => line(w.label === "5h" ? "5-hour window" : w.label === "7d" ? "Week" : w.label, w)),
    ...m.extra.map((x) => line(x.name, x)),
    m.about ?? m.note,
    m.stale ? `The last check failed (${m.failure}); these numbers are from ${ago(m.fetchedAt)}.` : m.fetchedAt ? `Checked ${ago(m.fetchedAt)}.` : null,
  ].filter(Boolean).join("\n");
}

/** The bar's chip: the chosen meter's agent and windows. Clicking it opens the popover. */
export function usageChip(t, checker) {
  const { list, active: m } = checker.view();
  const s = usageState();
  // None of the CLIs is installed: nothing to show.
  if (!list.length && PROVIDERS.every((p) => s[p.id]?.missing)) return null;
  const open = Boolean(popup.id);
  const tip = (m ? describe(m) : "Plan usage: checking…") + "\nClick for every agent's usage.";
  return h_flex().id("usage-chip").h(20).px(6).gap(10).items_center().rounded(5).cursor_pointer()
    .text_color(open ? t.foreground : t.muted).when(open, (el) => el.bg(t.hover))
    .hover((st) => st.bg(t.hover))
    .tooltip(tip).accessibility_label(tip)
    .on_mouse_move((e) => { if (e.bounds) checker.anchor = e.bounds; })
    .on_mouse_down("left", (e) => { checker.anchor = e.bounds ?? checker.anchor ?? null; })
    .on_click(() => toggleUsage(checker))
    .child(h_flex().gap(6).items_center()
      .when(Boolean(m), (el) => el.child(image(m.icon).size(12).flex_none()))
      .child(m ? m.short : "Usage"))
    .when(!m, (el) => el.child(div().text_color(t.dim).child("…")))
    .when(Boolean(m?.error), (el) => el.child(div().text_color(t.blocked).child("unavailable")))
    .when(Boolean(m && !m.error), (el) => el.children(m.windows.slice(0, 2).map((w) => barWindow(t, w))));
}

/** The bar's refresh button: checks the agent in the bar again. */
export function usageRefresh(t, checker) {
  const { active: m } = checker.view();
  if (!m) return null;
  const busy = checker.busy.has(m.provider);
  const r = checker.result?.id === m.provider ? checker.result : null;
  const done = t.done ?? t.ansi2;
  const label = busy ? `Checking ${m.name} usage…`
    : r?.ok ? `${m.name} usage updated`
    : r ? `Couldn't check ${m.name} usage: ${m.failure ?? m.error ?? "unknown error"}`
    : `Check ${m.name} usage now${m.fetchedAt ? ` (checked ${ago(m.fetchedAt)})` : ""}`;
  const tint = busy ? t.accent : r?.ok ? done : r ? t.blocked : null;
  return Button.new("usage-refresh").size(20).flex_none().flex().items_center().justify_center().rounded(5)
    .text_color(tint ?? t.muted)
    .when(Boolean(tint), (el) => el.bg(alpha(tint, "24")))
    .disabled(busy)
    .when(!busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .focus((s) => s.bg(t.selected).text_color(t.foreground))
    .accessibility_label(label).tooltip(label)
    .on_click((_e, cx) => checker.check(cx, m.provider, true, true))
    .child(svg(`mods/canopy-status/${r?.ok && !busy ? "check" : "refresh"}.svg`).size(12).flex_none()
      .when(busy, (el) => el.spin(SPIN_MS)));
}

/** Opens the popover above the chip, or closes it when it's open. */
export function toggleUsage(checker) {
  if (popup.id) { closeOverlay(popup.id); return; }
  // The press that dismissed the popover lands here as a click: let it just close.
  if (Date.now() - popup.closedAt < 400) return;
  const height = popoverHeight(checker.view().list);
  const zoom = Number(settings().zoom ?? 1);
  const b = checker.anchor;
  // Above the chip, right edges aligned (event bounds are window px).
  const at = b && { x: Math.max(8, b.x + b.width - WIDTH * zoom), y: Math.max(8, b.y - height * zoom - 6) };
  popup.checker = checker;
  popup.id = openOverlay({ mod: "canopy-status", kind: at ? "popup" : "dialog", width: WIDTH, height, ...(at ? { at } : {}), props: { view: "usage", height } });
}

const meterHeight = (m) => 34 + (m.error && !m.windows.length ? 18 : m.windows.length * 22) + (m.extra.length + (m.note ? 1 : 0) + (m.stale ? 1 : 0)) * 18 + 8;

function popoverHeight(list) {
  const body = list.length ? list.reduce((h, m) => h + meterHeight(m) + 4, 8) : 84;
  return Math.min(MAX_HEIGHT, HEADER + FOOTER + body);
}

/** The popover: every meter, the one in the bar marked; pick another to show it there. */
export class UsagePopover {
  init(cx) {
    this.checker = popup.checker ?? new UsageChecker();
    this.sel = null;
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    popup.id = props().overlay;
    // Fresh numbers for whatever wasn't checked a while ago, unless that's switched off.
    if (checksOnOpen()) this.checker.checkStale(cx);
    cx.timer.after(30, () => this.focus.focus());
  }

  close() {
    if (popup.id === props().overlay) popup.id = null;
    popup.closedAt = Date.now();
  }

  choose(key, cx) {
    setShared(CHOSEN, key);
    cx.notify();
  }

  key(e, cx) {
    const k = e.keystroke;
    const { list } = this.checker.view();
    const keys = list.map((m) => m.key);
    const at = keys.indexOf(this.sel);
    if (k === "down" || k === "j" || k === "tab") this.sel = keys[at < 0 ? 0 : Math.min(keys.length - 1, at + 1)] ?? null;
    else if (k === "up" || k === "k" || k === "shift-tab") this.sel = keys[at < 0 ? keys.length - 1 : Math.max(0, at - 1)] ?? null;
    else if ((k === "enter" || k === "space") && this.sel) this.choose(this.sel, cx);
    else if (k === "r") this.checker.checkStale(cx, true);
    else if (k === "a") toggleChecksOnOpen();
    else return;
    if (this.sel) this.scroll.scroll_to_item(Math.max(0, keys.indexOf(this.sel)));
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const { list, active } = this.checker.view();
    const height = Number(props().height) || MAX_HEIGHT;
    const busy = this.checker.busy.size > 0;
    if (this.sel && !list.some((m) => m.key === this.sel)) this.sel = null;
    const body = list.length ? list.map((m) => this.meter(t, m, m.key === active?.key))
      : [v_flex().px(14).py(16).gap(4)
        .child(div().text_size(12.5).child(busy ? "Checking your agents…" : "No agent logins found"))
        .child(div().text_size(11.5).text_color(t.dim).child(busy ? "Claude Code, Codex and Antigravity are asked for their plan limits."
          : "Install and log in to Claude Code, Codex or Antigravity to see plan limits here."))];
    return v_flex().id("usage-root").w(WIDTH).h(height).text_color(t.foreground)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(HEADER).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(13).font_semibold().child("Plan usage"))
        .child(div().flex_1())
        .child(onOpenSwitch(t))
        .child(div().id("usage-refresh-all").size(24).flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(busy ? t.accent : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(busy ? "Checking…" : "Check every agent again (r)").accessibility_label("Check every agent again")
          .on_click((_e, cx) => this.checker.checkStale(cx, true))
          .child(svg("mods/canopy-status/refresh.svg").size(12).when(busy, (el) => el.spin(SPIN_MS)))))
      .child(v_flex().id("usage-body").h(height - HEADER - FOOTER).py(4).overflow_y_scrollbar().track_scroll(this.scroll).children(body))
      .child(h_flex().h(FOOTER).flex_none().px(14).gap(12).items_center().border_t(1).border_color(t.border).text_size(10.5)
        .child(hint(t, "↑↓", "select")).child(hint(t, "↵", "show in bar")).child(hint(t, "r", "check again"))
        .child(hint(t, "a", "on open")));
  }

  // One meter: radio, agent mark, name and plan, when it was checked; a bar per window; extra limits and notes.
  meter(t, m, inBar) {
    const on = this.sel === m.key;
    const checking = this.checker.busy.has(m.provider);
    const right = checking ? svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900)
      : div().text_size(11).text_color(m.stale ? t.blocked : t.dim).child(m.fetchedAt ? ago(m.fetchedAt) : "");
    const label = `${inBar ? "Shown" : "Show"} ${m.name} in the status bar`;
    return v_flex().id(`meter-${m.key}`).mx(6).mb(4).px(10).pt(8).pb(8).rounded(8).cursor_pointer()
      .when(on, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
      .on_hover((h, cx) => { const next = h ? m.key : this.sel === m.key ? null : this.sel; if (next !== this.sel) { this.sel = next; cx.notify(); } })
      .on_click((_e, cx) => this.choose(m.key, cx))
      .tooltip(describe(m)).accessibility_label(`${label}. ${describe(m)}`)
      .child(h_flex().h(26).gap(8).items_center()
        .child(radio(t, inBar))
        .child(image(m.icon).size(16).flex_none())
        .child(div().min_w(0).truncate().text_size(12.5).font_medium().text_color(inBar ? t.foreground : t.muted).child(m.name))
        .when(Boolean(m.plan), (el) => el.child(div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border)
          .text_size(10).text_color(t.dim).child(m.plan)))
        .child(div().flex_1())
        .child(right))
      .when(Boolean(m.error) && !m.windows.length, (el) => el.child(div().pl(36).h(18).text_size(11).text_color(t.blocked).truncate().child(m.error)))
      .children(m.windows.map((w) => windowRow(t, w)))
      .children(m.extra.map((x) => detail(t, `${x.name} ${Math.round(x.pct)}%${x.resets_at ? `, resets in ${timeLeft(x.resets_at)}` : ""}`)))
      .when(Boolean(m.note), (el) => el.child(detail(t, m.note)))
      .when(m.stale, (el) => el.child(detail(t, `Last check failed: ${m.failure}`, t.blocked)));
  }
}

// "Check on open": a small switch in the header; off, opening only shows the last numbers.
function onOpenSwitch(t) {
  const on = checksOnOpen();
  const tip = on ? "Opening this re-checks agents not checked in the last 10 minutes (a)" : "Opening this shows the last numbers without checking (a)";
  return h_flex().id("usage-check-on-open").h(24).px(6).gap(6).items_center().rounded(5).cursor_pointer()
    .text_size(11).text_color(on ? t.muted : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip).accessibility_label(`Check on open: ${on ? "on" : "off"}`)
    .on_click((_e, cx) => { toggleChecksOnOpen(); cx.notify(); })
    .child("Check on open")
    .child(div().w(24).h(14).flex_none().rounded(7).relative().bg(on ? t.accent : t.input)
      .child(div().absolute().top(2).left(on ? 12 : 2).size(10).rounded(5).bg(on ? t.accent_foreground : t.muted).transition("left", 140)));
}

// The "shown in the bar" mark: a ring, filled when chosen.
function radio(t, on) {
  return div().size(12).flex_none().flex().items_center().justify_center().rounded(6).border_1()
    .border_color(on ? t.accent : t.dim)
    .when(on, (el) => el.child(div().size(6).rounded(3).bg(t.accent)));
}

// A window inside the popover: label, a full-width bar, percent, time to reset.
function windowRow(t, w) {
  const used = Math.min(100, Math.max(0, w.pct));
  const hot = used >= 80;
  return h_flex().h(22).pl(36).gap(8).items_center().text_size(11)
    .child(div().w(20).flex_none().text_color(t.dim).child(w.label))
    .child(div().flex_1().h(4).rounded(2).bg(t.border)
      .when(!w.paused && used > 0, (el) => el.child(div().h(4).rounded(2).w(`${Math.max(2, used)}%`).bg(hot ? t.blocked : t.accent))))
    .child(div().w(38).flex_none().text_right().text_color(w.paused ? t.dim : hot ? t.blocked : t.foreground)
      .child(w.paused ? "paused" : `${Math.round(w.pct)}%`))
    .child(div().w(46).flex_none().text_right().text_color(t.dim).child(w.resets_at ? timeLeft(w.resets_at) : ""));
}

function detail(t, text, color) {
  return div().pl(36).h(18).flex().items_center().text_size(11).text_color(color ?? t.dim).truncate().child(text);
}

function hint(t, key, what) {
  return h_flex().gap(4).items_center().child(div().text_color(t.muted).child(key)).child(div().text_color(t.dim).child(what));
}
