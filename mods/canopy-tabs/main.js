import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings } from "herdr";
import { GAP, START_PX, CANCEL_PX, EDGE_PX, clamp, positions, dropIndex, shifts, revealIndex } from "./drag.js";

// Dragging a tab lifts a copy that follows the pointer along the bar; the tabs
// it passes slide aside to open a dashed slot where it will land. Far above or
// below the bar the preview snaps back and letting go cancels. On release the
// copy glides into its slot, and the slid tabs hold still until Herdr reports
// the new order, so nothing jumps.
const SLIDE = { duration: 160, easing: "ease-out" };
const GLIDE = { duration: 140, easing: "ease-out" };
const SETTLE_MS = 180;       // the glide: one frame to place the copy, then GLIDE
const SETTLE_MAX_MS = 800;   // give up waiting for Herdr's new order
const CLOSE_ICON = "mods/pane/close.svg";

const zoom = () => Number(settings()?.zoom) || 1;
const logical = (b, z) => b && { x: b.x / z, y: b.y / z, width: b.width / z, height: b.height / z };
const inside = (r, p) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init() {
    this.press = null;   // left button down on a tab, not yet a drag
    this.drag = null;    // { left, target, cancel, widths, xs, px, py }
    this.settle = null;  // after a drop: the glide, then waiting for the new order
    this.widths = {};    // tab id -> laid-out width, logical px
    this.root = null;    // bar and tab strip bounds, logical px
    this.area = null;
    this.edging = false;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // ----- dragging a tab -----

  tabDown(e, c, i, order, cx) {
    cx.stop_propagation(); // not a window drag
    if (e.click_count === 2) { this.press = null; run("tab.rename", { id: c.id }); return; }
    const z = zoom(), b = logical(e.bounds, z);
    const x = e.position.x / z, y = e.position.y / z;
    this.settle = null;
    this.press = {
      id: c.id, s: i, order, x, y, rect: e.bounds,
      tabX: b?.x ?? x, tabY: b?.y ?? y - 14.5, grab: b ? x - b.x : 0,
      off0: this.scroll.offset().x,
    };
    cx.notify(); // attaches the window-wide move and release observers
  }

  // Where every tab sits with nothing slid, in window logical px, following the strip's scroll.
  geometry() {
    const p = this.press;
    const widths = p.order.map(id => this.widths[id] ?? 0);
    const before = widths.slice(0, p.s).reduce((sum, w) => sum + w + GAP, 0);
    return { widths, xs: positions(widths, p.tabX - before - (this.scroll.offset().x - p.off0)) };
  }

  update(px, py, cx) {
    const p = this.press, d = this.drag, a = this.area, r = this.root;
    const { widths, xs } = this.geometry();
    const n = widths.length, ws = widths[p.s];
    // The copy stays on the strip: between the first tab's start and the last tab's end, and on screen.
    const lo = Math.max(xs[0], a.x), hi = Math.min(xs[n - 1] + widths[n - 1], a.x + a.width) - ws;
    Object.assign(d, { px, py, widths, xs, left: clamp(px - p.grab, lo, hi) });
    d.cancel = Boolean(r) && (py < r.y - CANCEL_PX || py > r.y + r.height + CANCEL_PX);
    d.target = d.cancel ? p.s : dropIndex(widths, xs, p.s, d.left);
    if (d.cancel) return;
    // Held near either end of an overflowing strip, keep revealing the next tab.
    const dir = px > a.x + a.width - EDGE_PX ? 1 : px < a.x + EDGE_PX ? -1 : 0;
    const reveal = dir ? revealIndex(widths, xs, a, dir) : -1;
    if (reveal < 0) return;
    this.scroll.scroll_to_item(reveal);
    if (this.edging) return;
    this.edging = true;
    cx.timer.after(140, (cx) => {
      this.edging = false;
      if (this.drag && this.press) { this.update(this.drag.px, this.drag.py, cx); cx.notify(); }
    });
  }

  windowMove(e, cx) {
    const z = zoom();
    if (e.bounds) this.root = logical(e.bounds, z);
    const p = this.press;
    if (!p) return;
    if (e.pressed_button !== "left") { this.press = this.drag = null; cx.notify(); return; } // released outside the window
    const px = e.position.x / z, py = e.position.y / z;
    if (!this.drag) {
      if (!this.area || Math.hypot(px - p.x, py - p.y) < START_PX) return;
      this.drag = {};
    }
    this.update(px, py, cx);
    cx.notify();
  }

  windowUp(e, cx) {
    const p = this.press, d = this.drag;
    this.press = this.drag = null;
    if (!p) return;
    if (!d) {
      // A click: released on the tab it pressed.
      if (!p.rect || inside(p.rect, e.position)) run("tab.select", { id: p.id });
      cx.notify();
      return;
    }
    if (d.cancel) { cx.notify(); return; } // already home
    const t = d.target;
    const st = this.settle = {
      id: p.id, s: p.s, t, order: p.order, widths: d.widths, top: p.tabY,
      from: d.left, to: d.xs[p.s] + shifts(d.widths, p.s, t)[p.s], at: Date.now(), glide: false,
    };
    if (t !== p.s) run("tab.move", { id: p.id, index: t + 1 });
    cx.timer.after(16, (cx) => { if (this.settle === st) { st.glide = true; cx.notify(); } });
    cx.timer.after(SETTLE_MS, (cx) => cx.notify());
    cx.timer.after(SETTLE_MAX_MS, (cx) => cx.notify());
    cx.notify();
  }

  // What the tabs look like mid-drag or settling: how far each slides, which one
  // is the empty slot, and where the lifted copy is.
  dragView(ids) {
    const live = (order) => order.join("\n") === ids.join("\n");
    const p = this.press, d = this.drag, st = this.settle;
    if (p && !live(p.order)) { this.press = this.drag = null; return null; } // a tab came or went
    // Pulled away from the bar, the tabs slide home and the held one waits there, faded.
    if (p && d?.cancel) return { offs: shifts(d.widths, p.s, p.s), faded: p.id };
    if (p && d) return { offs: shifts(d.widths, p.s, d.target), slot: p.id, copy: { id: "tab-copy", src: p.id, left: d.left, top: p.tabY, width: d.widths[p.s] } };
    if (!st) return null;
    const age = Date.now() - st.at, waiting = live(st.order);
    if ((age >= SETTLE_MS && (st.t === st.s || !waiting)) || age >= SETTLE_MAX_MS) { this.settle = null; return null; }
    const gliding = age < SETTLE_MS;
    return {
      // Once the new order is in, the tabs sit there on their own.
      offs: waiting ? shifts(st.widths, st.s, st.t) : null,
      slot: gliding ? st.id : null,
      copy: gliding ? { id: "tab-copy-drop", src: st.id, left: st.glide ? st.to : st.from, top: st.top, width: st.widths[st.s], glide: true } : null,
    };
  }

  // A tab's icon, name, status and (on the selected tab) close button.
  parts(c, lead, t, close) {
    const program = lead?.program, name = label(c, lead);
    return [
      program?.icon ? (program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)) : null,
      div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name),
      c.status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900) : null,
      c.status === "blocked" || c.status === "done" ? div().size(6).rounded(3).bg(t[c.status]) : null,
      c.active ? close : null,
    ].filter(Boolean);
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    // One panes() for the whole bar: each call copies every pane into the script (~0.24 ms
    // measured), and looking it up twice per tab made this the slowest render in the window.
    const leads = new Map();
    for (const p of panes()) {
      const had = leads.get(p.tab);
      if (!had || (!had.program?.agent && p.program?.agent)) leads.set(p.tab, p);
    }
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const ids = shown.map(tab => tab.id);
    const dv = this.dragView(ids);
    const busy = Boolean(dv);
    const plainClose = () => div().text_color(t.dim).child(svg(CLOSE_ICON).size(12));
    const item = (c, i) => {
      const lead = leads.get(c.id);
      const slot = dv?.slot === c.id;
      const close = slot ? plainClose() : div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg(CLOSE_ICON).size(12));
      const parts = this.parts(c, lead, t, close);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .on_size_change((size, cx) => {
          this.widths[c.id] = size.width / zoom();
          // A rename or status dot on this or an earlier tab can push the active one out.
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
        })
        .border(1)
        .when(!slot, el => el.border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted))
        // Where the held tab will land: its own outline, emptied.
        .when(slot, el => el.border_dashed().border_color(t.border).bg(t.hover))
        .when(dv?.faded === c.id, el => el.opacity(0.5))
        .when(!busy, el => el.hover(s => s.bg(t.hover)))
        .when(Boolean(dv?.offs), el => el.left(dv.offs[i]).transition("left", SLIDE))
        .on_mouse_down("left", (e, cx) => this.tabDown(e, c, i, ids, cx))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        // The slot keeps the tab's contents, unseen, so it stays exactly the tab's width.
        .children(slot ? [h_flex().gap(7).items_center().opacity(0).children(parts)] : parts);
    };
    // The lifted copy, drawn over the bar so it passes above the tabs it crosses.
    const copy = (g) => {
      const c = shown.find(tab => tab.id === g.src), r = this.root;
      if (!c || !r) return null;
      return h_flex().id(g.id).absolute().left(g.left - r.x).top(g.top - r.y).w(g.width).h(29).px(10).gap(7)
        .rounded(7).items_center().overflow_hidden().text_size(12.8)
        .border(1).border_color(t.accent).bg(t.raised).text_color(t.foreground).shadow_md()
        .when(Boolean(g.glide), el => el.transition("left", GLIDE))
        .children(this.parts(c, leads.get(c.id), t, plainClose()));
    };
    const lifted = dv?.copy ? copy(dv.copy) : null;
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = [...(shared("workspace.panels") ?? ["files", "changes"])];
    // Trees shows wherever the layout's panel stack has a trees block.
    if (find(body, "trees") && !enabled.includes("trees")) enabled.push("trees");
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().id("tab-bar").relative().size_full().min_w(0).px(10).pl(lightsPadding).gap(GAP).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .when(Boolean(this.drag), el => el.cursor_grabbing())
      .when(Boolean(this.press), el => el
        .on_window_mouse_move((e, cx) => this.windowMove(e, cx))
        .on_window_mouse_up("left", (e, cx) => this.windowUp(e, cx)))
      .on_scroll_wheel(e => { if (!this.drag) this.wheel(e); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(GAP).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .when(Boolean(this.press), el => el.on_window_mouse_move((e) => { if (e.bounds) this.area = logical(e.bounds, zoom()); }))
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(enabled.includes("trees"), el => el.child(panelButton("trees", "Trees", "mods/trees/trees.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/canopy-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/canopy-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/canopy-tabs/win-close.svg").size(16) : svg(CLOSE_ICON).size(13), () => run("window.close"))))
      .when(Boolean(lifted), el => el.child(lifted));
  }
}
