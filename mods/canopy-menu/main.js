// Canopy's terminal right-click menu (the layout's `terminal_menu`): Herdr's shipped pane menu
// (mods/menu) plus a "Board status" row that moves the pane's Workspace Board card to another
// column. Herdr opens it as a pointer popup with props { tab: "pane", target: { pane, terminal } }.
//
// Hovering "Board status" (or clicking it, or → / Enter on it) opens a submenu beside it with the
// board's statuses: the current one is checked, a click, ↑/↓ + Enter or 1–9 picks one, ← goes
// back. Pointing at another row closes the submenu after a short pause, so a diagonal move
// toward it can cross the row below without losing it. The card is the agent's own card when the
// board shows a card per agent, else its tab's card (card.js); the move lands at the end of that
// column in shared "board", and a toast (click: open the board) confirms it.
//
// Herdr's popup frame can't hold a submenu beside the menu, so the popup Herdr opens hands over
// at once to a frameless one of this same mod (props { own: true, target }), wide enough for
// both panels; the mod draws the panels itself and a press on the empty part closes the menu.
//
// Always act on target.pane / target.terminal, never the focused pane: right-clicking another
// terminal must act on the one clicked.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, notify, theme, keys, window, terminals, spaces, panes, agents, shared, setShared } from "herdr";
import { cardFor, moveTo } from "./card.js";
import { ROW_H, PAD, MENU_W, SUB_W, GAP, cascade } from "./geometry.js";

const BOARD = "board";
// How long the submenu stays open after the pointer moves onto another row.
const CLOSE_MS = 280;
const boardIcon = (n) => `mods/board/icons/${n}.svg`;
const chromeIcon = (n) => `mods/workspace-chrome/${n}.svg`;

function lookup(target) {
  return cardFor(target, { spaces: spaces(), panes: panes(), agents: agents(), board: shared(BOARD) });
}

// Panels stay solid when the layout makes theme colors see-through (as the board does).
function solid(c, fallback) {
  if (typeof c !== "string" || !c.startsWith("#")) return fallback;
  if (c.length === 9) return parseInt(c.slice(7), 16) >= 0xf0 ? c : c.slice(0, 7);
  return c;
}

// [label, command, args]; command "board" opens the status submenu.
function items(target, card) {
  const tg = target ?? {};
  const all = terminals();
  const term = all.find((t) => t.address === tg.terminal);
  // A kept sub-agent can go back under its parent, still running.
  const parent = term?.parent && all.find((t) => t.address === term.parent);
  // Once they go to the program, Shift+right-click still opens this menu.
  const toProgram = term?.labels?.["herdr.right-click"] === "program";
  // A terminal shown outside a tab (a layout terminal block, a window) has no pane to split,
  // zoom or close: its pane is the block's id.
  const inTab = panes().some((pane) => pane.pane === tg.pane);
  return [
    ...(inTab
      ? [
          ["Rename", "pane.rename", { pane: tg.pane }],
          ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
          ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
          ["Zoom", "pane.zoom", { pane: tg.pane }],
        ]
      : []),
    ...(term
      ? [
          toProgram
            ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
            : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
        ]
      : []),
    ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
    ...(card ? [["Board status", "board", {}]] : []),
    ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
  ];
}

function menuIcon(command, args) {
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return chromeIcon(name);
}

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map((stroke) => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// The key bound to a command, for the hint on the right.
function shortcut(bindings, name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = bindings.find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

const stop = (_e, cx) => cx.stop_propagation();

export default class Menu extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.target = p.target ?? {};
    // Opened by Herdr in its framed popup: hand over to a frameless one with room for the submenu.
    if (p.overlay && !p.own) {
      this.relay = true;
      const card = lookup(this.target);
      const geo = cascade(items(this.target, card).map((it) => it[1]), card?.statuses.length ?? 0);
      closeOverlay(p.overlay);
      openOverlay({ mod: "canopy-menu", kind: "popup", frame: "none", width: geo.width, height: geo.popupHeight, props: { own: true, target: this.target } });
      return;
    }
    this.at = 0;          // highlighted menu row (pointer or keyboard)
    this.sub = false;     // the status submenu is open
    this.subAt = -1;      // highlighted status in it
    this.keysIn = "menu"; // where ↑/↓/Enter go: "menu" or "sub"
    this.closing = 0;     // bumps to cancel a pending submenu close
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() { closeOverlay(props()?.overlay); }

  openSub(card, withKeys) {
    this.closing++;
    if (!this.sub) this.subAt = -1;
    this.sub = true;
    if (withKeys) {
      this.keysIn = "sub";
      if (this.subAt < 0) this.subAt = Math.max(0, card.statuses.findIndex((s) => s.id === card.status));
    }
  }

  closeSub() {
    this.closing++;
    this.sub = false;
    this.subAt = -1;
    this.keysIn = "menu";
  }

  // Closes the submenu after a pause, unless the pointer reaches it (or its row) first.
  closeSubSoon(cx) {
    const token = ++this.closing;
    cx.timer.after(CLOSE_MS, (cx) => {
      if (token !== this.closing || !this.sub) return;
      this.closeSub();
      cx.notify();
    });
  }

  choose(row, card) {
    if (!row) return;
    if (row[1] === "board") return card && this.openSub(card, true);
    this.close();
    run(row[1], row[2]);
  }

  // Moves the card fresh from the current board, in case it changed while the menu was open.
  setStatus(status) {
    this.close();
    const card = lookup(this.target);
    if (!card || card.status === status) return;
    setShared(BOARD, moveTo(card.board, card.list, card.id, status));
    const name = card.statuses.find((s) => s.id === status)?.name || "Untitled";
    notify({ title: `Moved to ${name}`, body: "Click to open the Workspace board", level: "success", timeout: 3000, action: { name: "mod.open", args: { name: "board" } } });
  }

  keyDown(e, list, card, cx) {
    const sts = card?.statuses ?? [];
    const boardAt = list.findIndex((it) => it[1] === "board");
    const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : 0;
    if (this.sub && digit && sts[digit - 1]) return this.setStatus(sts[digit - 1].id);
    if (this.sub && this.keysIn === "sub") {
      if (e.key === "down") this.subAt = (this.subAt + 1) % sts.length;
      else if (e.key === "up") this.subAt = (this.subAt + sts.length - 1) % sts.length;
      else if ((e.key === "enter" || e.key === "space") && sts[this.subAt]) return this.setStatus(sts[this.subAt].id);
      else if (e.key === "left" || e.key === "escape") { this.closeSub(); this.at = boardAt; }
      else return;
    } else {
      if (e.key === "down") this.at = (this.at + 1) % list.length;
      else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
      else if (e.key === "right" && this.at === boardAt) this.openSub(card, true);
      else if (e.key === "enter") this.choose(list[this.at], card);
      else if (e.key === "escape") return this.close();
      else return;
      // The keyboard leaving the board row closes its submenu at once.
      if (this.sub && this.keysIn === "menu" && this.at !== boardAt) this.closeSub();
    }
    cx.notify();
  }

  panel(t, id, w) {
    return v_flex().id(id).w(w).flex_none().p(PAD).rounded(8)
      .bg(solid(t.popover, "#1c2128")).border_1().border_color(t.border).shadow_lg()
      .on_mouse_down("left", stop).on_mouse_down("right", stop);
  }

  row(t, id, lit) {
    return h_flex().id(id).h(ROW_H).px(8).gap(9).rounded(7).items_center().cursor_pointer()
      .text_color(t.foreground)
      .when(lit, (el) => el.bg(t.selected));
  }

  renderSub(t, card) {
    return this.panel(t, "board-status", SUB_W)
      .on_hover((over, cx) => { if (over) { this.closing++; cx.notify(); } })
      .children(card.statuses.map((s, i) => {
        const current = s.id === card.status;
        return this.row(t, `st-${s.id}`, i === this.subAt)
          .on_hover((over, cx) => { if (!over) return; this.closing++; this.subAt = i; this.keysIn = "sub"; cx.notify(); })
          .on_click(() => this.setStatus(s.id))
          .child(svg(boardIcon(s.icon)).size(14).flex_none().text_color(s.color))
          .child(div().flex_1().min_w(0).truncate().child(s.name || "Untitled"))
          .child(current
            ? svg(boardIcon("check")).size(13).flex_none().text_color(t.accent)
            : div().text_size(11).text_color(t.dim).child(i < 9 ? String(i + 1) : ""));
      }));
  }

  render() {
    if (this.relay) return div();
    const t = theme();
    const card = lookup(this.target);
    const list = items(this.target, card);
    if (this.at >= list.length) this.at = 0;
    if (!card && this.sub) this.closeSub();
    const geo = cascade(list.map((it) => it[1]), card?.statuses.length ?? 0);
    const bindings = keys();
    const status = card?.statuses.find((s) => s.id === card.status);
    const menu = this.panel(t, "menu", MENU_W).children(list.map((it, i) => {
      const board = it[1] === "board";
      const row = this.row(t, `mi-${i}`, i === this.at || (board && this.sub))
        .on_hover((over, cx) => {
          if (!over) return;
          this.at = i;
          if (board) { this.openSub(card, false); this.keysIn = "menu"; this.subAt = -1; }
          else if (this.sub) { this.keysIn = "menu"; this.closeSubSoon(cx); }
          cx.notify();
        })
        .on_click((_e, cx) => { this.choose(it, card); cx.notify(); });
      return v_flex()
        .when(geo.lines[i], (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(board
          ? row
              .child(svg(boardIcon(status?.icon ?? "board")).size(14).flex_none().text_color(status?.color ?? t.muted))
              .child(div().flex_none().child(it[0]))
              .child(h_flex().flex_1().min_w(0).gap(4).items_center().justify_end().text_size(11.5).text_color(t.dim)
                .child(div().min_w(0).truncate().child(status?.name || "Untitled"))
                .child(svg(boardIcon("chevron-right")).size(12).flex_none().text_color(this.sub ? t.foreground : t.dim)))
          : row
              .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
              .child(div().flex_1().child(it[0]))
              .child(div().text_size(11).text_color(t.dim).child(shortcut(bindings, it[1], it[2]))));
    }));
    // The popup is wider than the menu to hold the submenu; a press on its empty part closes it,
    // as a click outside a menu would.
    return h_flex().id("canopy-menu").track_focus(this.handle).w(geo.width).h(geo.popupHeight).items_start().gap(GAP)
      .text_size(12.8)
      .on_mouse_down("left", () => this.close())
      .on_mouse_down("right", () => this.close())
      .on_key_down((e, cx) => this.keyDown(e, list, card, cx))
      .child(menu)
      .when(this.sub && Boolean(card), (el) => el.child(div().mt(geo.subTop).child(this.renderSub(t, card))));
  }
}
