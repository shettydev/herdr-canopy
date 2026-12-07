// The Ports button in the status bar and the popup it opens. The popup is this
// same mod opened with props { view: "ports" } (main.js hands it to PortsPopup).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { exec, theme, run, spaces, terminals, panes, settings, shared, props, openOverlay, closeOverlay, window } from "herdr";
import {
  PROC_SCRIPT, listenSignature, listenerSignature, parseSs, parseLsof, parseProcs, parsePsTree, parseDocker,
  needsDocker, collect, attribute, group, navOrder, url,
} from "./ports.js";

const I = (name) => `mods/canopy-status/${name}.svg`;
const W = (name) => `mods/workspace-chrome/${name}.svg`;
const WIDTH = 360;
const MAX_HEIGHT = 460;
const HEADER = 40;
const FOOTER = 28;
const ROW = 44;
const OTHER_ROW = 34;
const GROUP = 30;
const OTHER_TOGGLE = 34;
const LEFT_HEAD = 48;
const alpha = (color, aa) => (color ?? "#888888").slice(0, 7) + aa;

// Shared by the bar and its popup copy (module code is shared by copies): the
// open popup, so a second click on the button closes it instead of reopening,
// and the bar's scanner, so the popup opens with its list instead of a spinner.
const popup = { id: null, closedAt: 0, source: null };

/** Whether this computer can be scanned: Linux (ss, /proc) or macOS (lsof, ps). */
export const scannable = () => ["linux", "macos"].includes(window()?.platform);

/**
 * Listening ports, kept current cheaply. On Linux /proc/net/tcp* is read on
 * every poll and the full scan (ss -p, process facts, docker ps) runs only when
 * the set of listening sockets changed. On macOS lsof is the check itself.
 * Facts about a process never change, so each pid is read once while it listens.
 */
export class Scanner {
  constructor() { this.sig = null; this.procs = new Map(); this.ports = null; this.busy = false; this.error = null; }

  /** Starts from another scanner's last result; the next poll checks it is still current. */
  seed(from) {
    if (!from?.ports) return;
    this.sig = from.sig;
    this.procs = new Map(from.procs);
    this.ports = from.ports;
  }

  /** Resolves true when the list changed. `force` skips the cheap check. */
  async poll(force = false) {
    if (this.busy || !scannable()) return false;
    this.busy = true;
    try {
      const mac = window()?.platform === "macos";
      let listeners, sig;
      if (mac) {
        // Exits 1 with no output when nothing listens.
        listeners = parseLsof((await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], { timeout: 10000 })).stdout);
        sig = listenerSignature(listeners);
        if (!force && sig === this.sig && this.ports) return false;
      } else {
        sig = listenSignature((await exec("cat", ["/proc/net/tcp", "/proc/net/tcp6"])).stdout);
        if (!force && sig === this.sig && this.ports) return false;
        listeners = parseSs((await exec("ss", ["-ltnpH"])).stdout);
      }
      const pids = new Set(listeners.map((l) => l.pid).filter((p) => p != null));
      for (const pid of this.procs.keys()) if (!pids.has(pid)) this.procs.delete(pid);
      const fresh = [...pids].filter((p) => !this.procs.has(p));
      if (fresh.length && mac) {
        const [tree, cmds] = await Promise.all([
          exec("ps", ["-A", "-o", "pid=,ppid="]),
          exec("ps", ["-ww", "-o", "pid=,command=", "-p", fresh.join(",")]),
        ]);
        for (const [pid, info] of parsePsTree(tree.stdout, cmds.stdout, fresh)) this.procs.set(pid, info);
      } else if (fresh.length) {
        const r = await exec("sh", ["-c", PROC_SCRIPT, "sh", ...fresh.map(String)]);
        for (const [pid, info] of parseProcs(r.stdout)) this.procs.set(pid, info);
      }
      // Ports without a visible process, or behind Docker's forwarder: name them after their container.
      const docker = needsDocker(listeners)
        ? parseDocker(await exec("docker", ["ps", "--format", "{{.Names}}\t{{.Ports}}"], { timeout: 4000 }).then((r) => r.stdout, () => ""))
        : new Map();
      this.ports = collect(listeners, this.procs, docker);
      this.sig = sig;
      this.error = null;
      return true;
    } catch (e) {
      const changed = this.error == null;
      this.error = `${window()?.platform === "macos" ? "lsof" : "ss"} didn't run: ${e?.message ?? e}`;
      return changed;
    } finally {
      this.busy = false;
    }
  }

  /** The ports grouped by where they came from, against the live terminals and spaces on this computer. */
  view() {
    return group(attribute(this.ports ?? [], terminals()), spaces().filter((s) => !s.machine));
  }

  /**
   * `view()` for the status bar, which renders on every agent title change: matching ports to
   * terminals took about 1.3 ms of each status-bar render, so the bar reuses it until the
   * listeners change or it is `maxAge` old (a closed terminal shows as left running by then).
   */
  barView(maxAge = 15000) {
    const now = Date.now();
    if (!this.bar || this.bar.ports !== this.ports || now - this.bar.at > maxAge) {
      this.bar = { ports: this.ports, at: now, view: this.view() };
    }
    return this.bar.view;
  }
}

/** The bar's button: a plug and how many ports are open in your spaces. */
export function portsButton(t, scanner) {
  const g = scanner.barView();
  const left = g.left.length;
  const open = Boolean(popup.id);
  const text = g.count ? `${g.count} ${g.count === 1 ? "port" : "ports"}` : "Ports";
  const tip = scanner.error ? `Ports: ${scanner.error}`
    : scanner.ports == null ? "Ports"
    : `${g.count ? `${g.count} ${g.count === 1 ? "port" : "ports"} open` : "No ports open"} in your spaces`
      + (left ? `, ${left} left running after their terminal closed` : "") + `, ${g.other.length} elsewhere on this computer`;
  return h_flex().id("ports-toggle").h(20).px(6).gap(6).items_center().rounded(5).cursor_pointer()
    .text_color(open ? t.foreground : t.muted).when(open, (el) => el.bg(t.hover))
    .hover((s) => s.text_color(t.foreground))
    .tooltip(tip).accessibility_label(tip)
    .on_mouse_move((e) => { if (e.bounds) scanner.anchor = e.bounds; })
    .on_mouse_down("left", (e) => { scanner.anchor = e.bounds ?? scanner.anchor ?? null; })
    .on_click(() => togglePopup(scanner))
    .child(svg(I("plug")).size(13))
    .child(text)
    .when(left > 0, (el) => el.child(div().size(6).rounded(3).bg(t.blocked)));
}

/**
 * Opens the popup above the button, or closes it when it's open. From the
 * palette before the pointer has been over the button, it opens centered.
 */
export function togglePopup(scanner) {
  if (popup.id) { closeOverlay(popup.id); return; }
  // The press that dismissed the popup lands here as a click: let it just close.
  if (Date.now() - popup.closedAt < 400) return;
  const height = popupHeight(scanner.view(), localStorage.getItem("ports.other") === "open", scanner);
  const zoom = Number(settings().zoom ?? 1);
  const b = scanner.anchor;
  // Above the button, right edges aligned (event bounds are window px).
  const at = b && { x: Math.max(8, b.x + b.width - WIDTH * zoom), y: Math.max(8, b.y - height * zoom - 6) };
  popup.source = scanner;
  popup.id = openOverlay({ mod: "canopy-status", kind: at ? "popup" : "dialog", width: WIDTH, height, ...(at ? { at } : {}), props: { view: "ports", height } });
}

function popupHeight(g, otherOpen, scanner) {
  let h = HEADER + FOOTER + 10;
  if (scanner.error || scanner.ports == null) return h + 76;
  h += g.groups.length ? g.groups.reduce((n, x) => n + GROUP + x.ports.length * ROW, 0) : 76;
  if (g.left.length) h += LEFT_HEAD + 10 + g.left.length * ROW;
  if (g.other.length) h += OTHER_TOGGLE + 4 + (otherOpen ? g.other.length * OTHER_ROW : 0);
  return Math.min(MAX_HEIGHT, h);
}

/** The popup: servers left running first, then ports by space, then the rest of the computer's. */
export class PortsPopup {
  init(cx) {
    this.scanner = new Scanner();
    this.sel = null; // the selected row's key (pointer or keyboard), or "other-toggle"
    this.copied = null;
    this.stops = new Map(); // key -> { stage: "confirm" | "sent" | "force", at }
    this.otherOpen = localStorage.getItem("ports.other") === "open";
    this.scroll = ScrollHandle.new();
    this.reveal = false;
    this.focus = cx.focus_handle();
    popup.id = props().overlay;
    this.scanner.seed(popup.source);
    cx.spawn(async (cx) => { await this.scanner.poll(true); cx.notify(); });
    cx.timer.every(1500, (cx) => cx.spawn(async (cx) => { if (await this.scanner.poll()) { this.settleStops(); cx.notify(); } }));
    // Take the keyboard so arrows and keys work; Esc or a click outside gives it back.
    cx.timer.after(30, () => this.focus.focus());
  }

  close() {
    if (popup.id === props().overlay) popup.id = null;
    popup.closedAt = Date.now();
  }

  dismiss() { closeOverlay(props().overlay); }

  // A stop that worked is forgotten; one that didn't (still listening 2 s later) offers Force stop.
  settleStops() {
    const live = new Map((this.scanner.ports ?? []).map((p) => [p.key, p]));
    for (const [key, s] of this.stops) {
      if (!live.has(key)) this.stops.delete(key);
      else if (s.stage === "sent" && Date.now() - s.at > 2000) s.stage = "force";
    }
  }

  stoppable(p) { return p.pid != null && !p.agent; }

  stop(p, cx) {
    if (!this.stoppable(p)) return;
    const s = this.stops.get(p.key);
    if (!s) {
      this.stops.set(p.key, { stage: "confirm", at: Date.now() });
      cx.notify();
      cx.spawn(async (cx) => {
        await cx.sleep(3000);
        if (this.stops.get(p.key)?.stage === "confirm") { this.stops.delete(p.key); cx.notify(); }
      });
      return;
    }
    if (s.stage === "sent") return;
    const signal = s.stage === "force" ? "-KILL" : "-TERM";
    this.stops.set(p.key, { stage: "sent", at: Date.now() });
    cx.notify();
    cx.spawn(async (cx) => {
      await exec("kill", [signal, String(p.pid)]).catch(() => null);
      for (let i = 0; i < 5; i++) {
        await cx.sleep(500);
        await this.scanner.poll(true);
        this.settleStops();
        cx.notify();
        if (!this.stops.has(p.key)) return;
      }
      this.settleStops();
      cx.notify();
    });
  }

  // Show the terminal the server runs in: its pane, or a peek for a sub-agent without one.
  go(p) {
    const pane = panes().find((x) => x.terminal === p.terminal) ?? panes().find((x) => x.terminal === p.owner);
    this.dismiss();
    if (!pane) return run("terminal.peek", { terminal: p.terminal });
    run("space.select", { id: p.space });
    run("tab.select", { id: pane.tab });
    run("pane.focus", { pane: pane.pane });
  }

  open(p, cx) { cx.open_url(url(p)); }

  copy(p, cx) {
    cx.write_to_clipboard(url(p));
    this.copied = p.key;
    cx.notify();
    cx.spawn(async (cx) => { await cx.sleep(1200); if (this.copied === p.key) { this.copied = null; cx.notify(); } });
  }

  toggleOther(cx) {
    this.otherOpen = !this.otherOpen;
    // The popup keeps its size: bring the rows just opened into view.
    this.reveal = this.otherOpen;
    localStorage.setItem("ports.other", this.otherOpen ? "open" : "closed");
    cx.notify();
  }

  // Enter: go to a space's server; elsewhere there's no pane, so open it in the browser.
  activate(p, cx) {
    if (p.kind === "space") this.go(p);
    else this.open(p, cx);
  }

  key(e, cx) {
    const k = e.keystroke;
    const g = this.scanner.view();
    const order = navOrder(g, this.otherOpen);
    const all = [...g.left, ...g.groups.flatMap((x) => x.ports), ...g.other];
    const p = all.find((x) => x.key === this.sel);
    const at = order.indexOf(this.sel);
    const move = (by) => {
      if (!order.length) return;
      this.sel = order[at < 0 ? (by > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + by))];
      this.revealSel = true;
    };
    if (k === "down" || k === "j" || k === "tab") move(1);
    else if (k === "up" || k === "k" || k === "shift-tab") move(-1);
    else if (k === "home") { this.sel = order[0] ?? null; this.revealSel = true; }
    else if (k === "end") { this.sel = order[order.length - 1] ?? null; this.revealSel = true; }
    else if ((k === "enter" || k === "space") && this.sel === "other-toggle") this.toggleOther(cx);
    else if (k === "enter" && p) this.activate(p, cx);
    else if (k === "o" && p) this.open(p, cx);
    else if (k === "c" && p) this.copy(p, cx);
    else if ((k === "x" || k === "delete" || k === "backspace") && p) this.stop(p, cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  render() {
    const t = theme();
    const g = this.scanner.view();
    const mono = settings().font ?? "JetBrains Mono";
    const loading = this.scanner.ports == null && !this.scanner.error;
    const tabs = new Map(spaces().flatMap((s) => s.tabs.map((x) => [x.id, x])));
    const colors = shared("space.colors") ?? {};
    // A row whose port went away (stopped, or the server exited) can't stay selected.
    if (this.sel && !navOrder(g, this.otherOpen).includes(this.sel)) this.sel = null;

    const body = [];
    const keyAt = new Map();
    const push = (el, key) => { if (key) keyAt.set(key, body.length); body.push(el); };

    if (this.scanner.error) {
      push(this.message(t, "Couldn't list ports", this.scanner.error));
    } else if (loading) {
      push(this.message(t, "Looking for listening ports…", "This takes a moment the first time."));
    } else {
      // First, because it needs you: servers whose terminal is gone, still holding their port.
      if (g.left.length) {
        push(v_flex().mx(6).mt(6).mb(4).pb(4).rounded(8).bg(alpha(t.blocked, "12")).border_1().border_color(alpha(t.blocked, "30"))
          .child(v_flex().h(LEFT_HEAD).justify_center().px(10).gap(2)
            .child(h_flex().gap(6).items_center().text_size(12).text_color(t.blocked)
              .child(svg(I("alert")).size(13)).child(div().font_medium().child("Left running")))
            .child(div().pl(19).text_size(11).text_color(t.muted).child("Their terminal closed but the server is still listening.")))
          .children(g.left.map((p) => { keyAt.set(p.key, body.length); return this.row(t, mono, p, tabs, false, 4); })));
      }
      if (!g.groups.length) {
        push(this.message(t, "Nothing is listening in your spaces", "Start a dev server in any tab and its port shows up here."));
      }
      g.groups.forEach((x, i) => {
        push(this.spaceHeader(t, x, i, colors));
        for (const p of x.ports) push(this.row(t, mono, p, tabs), p.key);
      });
      if (g.other.length) {
        const on = this.sel === "other-toggle";
        push(h_flex().id("ports-other").mt(4).mx(6).h(OTHER_TOGGLE).px(8).gap(6).items_center().rounded(6)
          .cursor_pointer().text_size(11.5).text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.bg(t.hover))
          .on_hover((h, cx) => this.hover("other-toggle", h, cx))
          .on_click((_e, cx) => this.toggleOther(cx))
          .accessibility_label(`${this.otherOpen ? "Hide" : "Show"} ${g.other.length} other ports on this computer`)
          .child(svg(W(this.otherOpen ? "chevron-down" : "chevron-right")).size(12))
          .child(div().flex_1().child("Other ports on this computer"))
          .child(div().text_color(t.dim).child(`${g.other.length}`)), "other-toggle");
        if (this.otherOpen) for (const p of g.other) push(this.row(t, mono, p, tabs, true), p.key);
      }
    }

    if (this.reveal) { this.scroll.scroll_to_item(body.length - 1); this.reveal = false; }
    else if (this.revealSel && keyAt.has(this.sel)) { this.scroll.scroll_to_item(keyAt.get(this.sel)); }
    this.revealSel = false;

    const summary = this.scanner.error || loading ? ""
      : [`${g.count} in spaces`, g.left.length ? `${g.left.length} left running` : null, `${g.other.length} other`].filter(Boolean).join(", ");
    // A popup doesn't hand its height down to flex children: size the scroll area outright.
    const height = Number(props().height) || MAX_HEIGHT;
    return v_flex().id("ports-root").w(WIDTH).h(height).text_color(t.foreground)
      .track_focus(this.focus).on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(HEADER).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg(I("plug")).size(14).text_color(t.muted))
        .child(div().text_size(13).font_semibold().child("Ports"))
        .child(div().flex_1())
        .child(loading ? svg(W("spinner")).size(12).text_color(t.dim).spin(900)
          : div().text_size(11.5).text_color(t.dim).child(summary)))
      .child(v_flex().id("ports-body").h(height - HEADER - FOOTER).py(4).overflow_y_scrollbar().track_scroll(this.scroll).children(body))
      .child(this.footer(t));
  }

  message(t, title, detail) {
    return v_flex().px(14).py(16).gap(4)
      .child(div().text_size(12.5).text_color(t.foreground).child(title))
      .child(div().text_size(11.5).text_color(t.dim).child(detail));
  }

  // The keys, so the popup can be used without the pointer.
  footer(t) {
    const hint = (key, what) => h_flex().gap(4).items_center()
      .child(div().text_color(t.muted).child(key)).child(div().text_color(t.dim).child(what));
    return h_flex().h(FOOTER).flex_none().px(12).gap(12).items_center().border_t(1).border_color(t.border).text_size(10.5)
      .child(hint("↑↓", "select")).child(hint("↵", "go")).child(hint("o", "open"))
      .child(hint("c", "copy")).child(hint("x", "stop"));
  }

  hover(key, on, cx) {
    const next = on ? key : this.sel === key ? null : this.sel;
    if (next !== this.sel) { this.sel = next; cx.notify(); }
  }

  spaceHeader(t, x, i, colors) {
    const s = x.space;
    const color = t[colors[s.id]] ?? t.dim;
    return h_flex().id(`ports-space-${s.id}`).h(GROUP).mt(i ? 4 : 2).px(14).gap(8).items_center().cursor_pointer()
      .text_size(11.5).text_color(s.active ? t.foreground : t.muted).hover((st) => st.text_color(t.foreground))
      .tooltip(`Show ${s.name}`).accessibility_label(`Show space ${s.name}`)
      .on_click(() => { this.dismiss(); run("space.select", { id: s.id }); })
      .child(div().size(7).flex_none().rounded(4).bg(color))
      .child(div().min_w(0).truncate().font_medium().child(s.name))
      .when(Boolean(s.branch) && s.branch !== s.name, (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(s.branch)))
      .child(div().flex_1())
      .child(div().text_color(t.dim).child(`${x.ports.length}`));
  }

  row(t, mono, p, tabs, compact = false, inset = 6) {
    const on = this.sel === p.key;
    const stop = this.stops.get(p.key);
    const tab = p.tab ? tabs.get(p.tab) : null;
    const where = p.kind === "space" ? (tab ? (tab.named ? tab.name : `tab ${tab.index}`) : "sub-agent")
      : p.docker ? `docker: ${p.docker}` : p.pid ? `pid ${p.pid}` : "system";
    const label = p.label ?? "unknown";
    const tip = p.cmd ? `${p.cmd.length > 240 ? p.cmd.slice(0, 240) + "…" : p.cmd}\npid ${p.pid}` : label;
    const muted = p.kind === "other";
    const actions = [];
    if (on || stop) {
      actions.push(this.icon(t, `open-${p.key}`, I("external"), `Open ${url(p)} in the browser (o)`, (_e, cx) => this.open(p, cx)));
      actions.push(this.icon(t, `copy-${p.key}`, this.copied === p.key ? I("check") : I("copy"),
        this.copied === p.key ? "Copied" : `Copy ${url(p)} (c)`, (_e, cx) => this.copy(p, cx)));
    }
    if (this.stoppable(p) && (on || stop || p.kind === "left")) actions.push(this.stopButton(t, p, stop));

    return h_flex().id(`port-${p.key}`).h(compact ? OTHER_ROW : ROW).mx(inset).px(8).gap(10).items_center().rounded(6)
      .when(p.kind === "space", (el) => el.cursor_pointer().on_click(() => this.go(p)))
      .when(on, (el) => el.bg(t.hover))
      .on_hover((h, cx) => this.hover(p.key, h, cx))
      .accessibility_label(`Port ${p.port}, ${label}, ${where}`)
      .child(div().w(52).flex_none().font_family(mono).text_size(compact ? 12 : 13).font_semibold()
        .text_color(muted ? t.muted : t.foreground).child(`${p.port}`))
      .child(v_flex().flex_1().min_w(0).gap(compact ? 0 : 2)
        .child(div().id(`port-label-${p.key}`).min_w(0).truncate().text_size(12).text_color(muted ? t.muted : t.foreground).tooltip(tip).child(label))
        .when(!compact, (el) => el.child(h_flex().min_w(0).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(h_flex().min_w(0).gap(4).items_center()
            .when(p.kind === "space", (el) => el.child(svg(W("terminal")).size(10).flex_none()))
            .child(div().min_w(0).truncate().child(where)))
          .when(p.network, (el) => el.child(this.networkTag(t, p))))))
      .when(compact && !actions.length, (el) => el.child(div().flex_none().max_w(120).truncate().text_size(11).text_color(t.dim).child(where))
        .when(p.network, (el) => el.child(this.networkTag(t, p))))
      .when(actions.length > 0, (el) => el.child(h_flex().flex_none().gap(2).items_center().children(actions)));
  }

  networkTag(t, p) {
    return div().id(`port-net-${p.key}`).flex_none().px(5).h(15).flex().items_center().rounded(4).border_1().border_color(t.border)
      .text_size(10).text_color(t.dim).tooltip("Listening on every interface: other devices on your network can reach it").child("network");
  }

  stopButton(t, p, s) {
    if (!s) {
      return this.icon(t, `stop-${p.key}`, I("stop"), `Stop ${p.label ?? "it"} (x)`, (_e, cx) => this.stop(p, cx), p.kind === "left" ? t.blocked : t.dim);
    }
    if (s.stage === "sent") {
      return div().size(22).flex_none().flex().items_center().justify_center().text_color(t.dim)
        .accessibility_label("Stopping").child(svg(W("spinner")).size(12).spin(900));
    }
    const text = s.stage === "force" ? "Force stop" : "Stop";
    const tip = s.stage === "force" ? "It ignored the stop request: end it now" : `Click again to stop pid ${p.pid}`;
    return h_flex().id(`stop-${p.key}`).h(20).px(7).flex_none().items_center().rounded(5).cursor_pointer()
      .bg(alpha(t.blocked, "26")).text_size(11).font_medium().text_color(t.blocked).hover((st) => st.bg(alpha(t.blocked, "40")))
      .tooltip(tip).accessibility_label(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); this.stop(p, cx); })
      .child(text);
  }

  icon(t, id, icon, tip, onClick, color = t.dim) {
    return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(color).cursor_pointer()
      .hover((s) => s.bg(t.selected).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(svg(icon).size(13));
  }
}
