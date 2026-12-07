// How a space is marked in the list: an icon, a color, both, or its first letter.
// Per space: shared "space.icons" (icon name), "space.colors" (a palette token
// or #hex, the same key the picker and board read), and "space.avatars" (optional
// per-space style overrides). Global default for spaces without an override:
// shared "space.avatar" (one of STYLES).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, shared, setShared, theme, props, closeOverlay } from "herdr";
import { STYLES, DEFAULT_STYLE, resolveStyle, commonStyle, applyStyle, pruneStyles } from "./style.js";

export { STYLES, DEFAULT_STYLE };
export const style = (id = null) => resolveStyle(id, shared("space.avatar"), shared("space.avatars"));

export function keepStyles(sp) {
  const stored = shared("space.avatars");
  if (!stored) return;
  const { kept, changed } = pruneStyles(stored, sp.map((s) => s.id));
  if (changed) setShared("space.avatars", kept);
}

export function setStyleForAll(styleId) {
  const next = applyStyle("all", null, styleId, shared("space.avatar"), shared("space.avatars"));
  setShared("space.avatar", next.globalStyle);
  setShared("space.avatars", next.perSpaceStyles);
}

// The six the shipped mods already store, then six more as hex so any mod that
// reads space.colors can still draw them.
export const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
export const AUTO_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
export const COLORS = [...AUTO_COLORS, "#d9a53a", "#e5534b", "#3fa7d6", "#8fb33f", "#c07a4a", "#7d8590", "#ffffff", "#000000"];
export const COLOR_NAMES = {
  ansi6: "Teal", ansi3: "Orange", ansi4: "Blue", ansi5: "Violet", ansi2: "Green", ansi1: "Pink",
  "#d9a53a": "Amber", "#e5534b": "Red", "#3fa7d6": "Sky", "#8fb33f": "Lime", "#c07a4a": "Clay", "#7d8590": "Slate", "#ffffff": "White", "#000000": "Black",
};
export const fillOf = (token, t) => (token?.startsWith("#") ? token : MARK[token] ?? t[token] ?? MARK.ansi6);
// What reads on top of a fill: white on the strong colors, near-black on White.
const lightness = (fill) => {
  const m = /^#([0-9a-f]{6})/i.exec(fill ?? "");
  if (!m) return 0.5;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const inkOn = (fill) => (lightness(fill) > 0.7 ? "#1f2328" : "#ffffff");
// White vanishes on light themes and Black on dark ones without an edge.
const edged = (el, fill, t) => {
  const l = lightness(fill);
  return l > 0.7 || l < 0.08 ? el.border_1().border_color(t.border) : el;
};

// Icons in the picker, in grid order. New spaces get the least used of AUTO_ICONS.
export const ICONS = [
  "folder", "code", "terminal", "git-branch", "package", "layers", "database", "server",
  "cloud", "globe", "monitor", "smartphone", "cpu", "bot", "brain", "atom",
  "rocket", "zap", "flame", "sparkles", "flask-conical", "bug", "wrench", "puzzle",
  "book-open", "graduation-cap", "pen-tool", "palette", "camera", "music", "gamepad-2", "message-circle",
  "mail", "chart-line", "wallet", "briefcase", "shield", "target", "lightbulb", "compass",
  "map", "mountain", "leaf", "sun", "moon", "star", "heart", "coffee",
];
const AUTO_ICONS = ["folder", "code", "rocket", "layers", "package", "flask-conical", "globe", "server", "database", "zap", "leaf", "puzzle"];
export const iconPath = (name) => `mods/canopy-spaces/icons/${name}.svg`;

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
export const letterOf = (name) => EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");

// Give every space an icon once, spreading them like colors; forget gone spaces.
export function keepIcons(sp) {
  const stored = shared("space.icons") ?? {};
  const ids = new Set(sp.map((s) => s.id));
  const kept = Object.fromEntries(Object.entries(stored).filter(([id, n]) => ids.has(id) && (n === "house" || ICONS.includes(n))));
  let changed = Object.keys(kept).length !== Object.keys(stored).length;
  for (const s of sp) {
    if (kept[s.id]) continue;
    if (s.name === "~") kept[s.id] = "house";
    else {
      const uses = (n) => Object.values(kept).filter((v) => v === n).length;
      kept[s.id] = AUTO_ICONS.reduce((best, n) => (uses(n) < uses(best) ? n : best));
    }
    changed = true;
  }
  if (changed) setShared("space.icons", kept);
}

export const iconOf = (id, name) => {
  const n = (shared("space.icons") ?? {})[id];
  return n === "house" || ICONS.includes(n) ? n : name === "~" ? "house" : "folder";
};
export const colorOf = (id) => (shared("space.colors") ?? {})[id] ?? "ansi6";

// The 18px mark at the start of a space's row.
export function avatar(space, t, { active = false, as = style(space.id), size = 18 } = {}) {
  const fill = fillOf(colorOf(space.id), t);
  const icon = iconOf(space.id, space.name);
  const slot = () => h_flex().size(size).flex_none().items_center().justify_center();
  if (as === "icon") {
    // Icon style: no tile, the icon's own outline carries the space's color.
    return slot().child(svg(iconPath(icon)).size(Math.round(size * 0.84)).text_color(fill));
  }
  if (as === "color") {
    const d = Math.round(size * 0.56);
    return slot().child(edged(div().size(d).rounded(Math.max(2, Math.round(d / 3))).bg(fill), fill, t));
  }
  const tile = edged(slot().rounded(Math.round(size * 0.28)).bg(fill), fill, t);
  if (as === "letter") {
    return tile.text_size(size * 0.58).font_bold().text_color(inkOn(fill)).child(letterOf(space.name));
  }
  return tile.child(svg(iconPath(icon)).size(Math.round(size * 0.62)).text_color(inkOn(fill)));
}

// The popover that opens from a space's mark: style (for this space or all spaces),
// then this space's color and icon. Changes apply as they're picked.
export class LookPanel {
  init(cx) {
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.scope = "this";
  }

  get space() {
    const id = props()?.look;
    return spaces().find((s) => s.id === id);
  }

  setStyle(styleId) {
    const s = this.space;
    if (!s) return;
    const next = applyStyle(this.scope, s.id, styleId, shared("space.avatar"), shared("space.avatars"));
    if (this.scope === "all") setShared("space.avatar", next.globalStyle);
    setShared("space.avatars", next.perSpaceStyles);
  }

  setIcon(name) {
    const s = this.space;
    if (s) setShared("space.icons", { ...(shared("space.icons") ?? {}), [s.id]: name });
  }

  setColor(token) {
    const s = this.space;
    if (s) setShared("space.colors", { ...(shared("space.colors") ?? {}), [s.id]: token });
  }

  onKey(e) {
    const s = this.space;
    if (!s) return;
    if (e.key === "enter") return closeOverlay(props().overlay);
    const step = { left: -1, right: 1, up: -8, down: 8 }[e.key];
    if (step == null) return;
    const at = ICONS.indexOf(iconOf(s.id, s.name));
    const next = at < 0 ? 0 : (at + step + ICONS.length) % ICONS.length;
    this.setIcon(ICONS[next]);
  }

  render() {
    const t = theme();
    const s = this.space;
    if (!s) return div();
    const as = style(s.id);
    const selectedStyle = this.scope === "all"
      ? commonStyle(spaces().map((x) => x.id), shared("space.avatar"), shared("space.avatars"))
      : as;
    const color = colorOf(s.id);
    const icon = iconOf(s.id, s.name);
    const showsColor = true;
    const showsIcon = as === "icon" || as === "icon-color";

    const section = (title, right, body) =>
      v_flex()
        .gap(6)
        .child(
          h_flex()
            .justify_between()
            .items_center()
            .text_size(11)
            .child(div().text_color(t.muted).child(title))
            .when(Boolean(right), (el) => el.child(typeof right === "string" ? div().text_color(t.dim).child(right) : right)),
        )
        .child(body);

    const scopeToggle = h_flex()
      .h(20)
      .p(2)
      .gap(2)
      .rounded(5)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .children(
        [
          { id: "this", label: "This space", a11y: `Apply style to ${s.name} only` },
          { id: "all", label: "All spaces", a11y: "Apply style to all spaces" },
        ].map((opt) => {
          const on = this.scope === opt.id;
          return div()
            .id(`look-scope-${opt.id}`)
            .px(6)
            .h_full()
            .rounded(3)
            .flex()
            .items_center()
            .justify_center()
            .text_size(10.5)
            .cursor_pointer()
            .when(on, (el) => el.bg(t.raised).text_color(t.foreground).font_medium())
            .when(!on, (el) => el.text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)))
            .accessibility_label(opt.a11y)
            .on_click((_e, cx) => {
              this.scope = opt.id;
              cx.notify();
            })
            .child(opt.label);
        }),
      );

    const styles = h_flex()
      .h(24)
      .p(2)
      .gap(2)
      .rounded(6)
      .bg(t.surface)
      .border_1()
      .border_color(t.border)
      .children(
        STYLES.map((st) => {
          const on = st.id === selectedStyle;
          return div()
            .id(`look-style-${st.id}`)
            // Grow from the label's width so "Icon + color" never truncates.
            .flex_auto()
            .px(6)
            .h_full()
            .rounded(4)
            .flex()
            .items_center()
            .justify_center()
            .text_size(11)
            .cursor_pointer()
            .when(on, (el) => el.bg(t.raised).text_color(t.foreground).font_medium())
            .when(!on, (el) => el.text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)))
            .accessibility_label(this.scope === "all" ? `Show every space as ${st.label}` : `Show ${s.name} as ${st.label}`)
            .on_click((_e, cx) => {
              this.setStyle(st.id);
              cx.notify();
            })
            .child(div().truncate().child(st.label));
        }),
      );

    // Two rows of seven: the shipped palette plus White, then the extras plus Black.
    const swatch = (c) => {
          const on = c === color;
          return div()
            .id(`look-color-${c}`)
            .size(22)
            .rounded_full()
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .border_2()
            .border_color(on ? t.foreground : "#00000000")
            .tooltip(COLOR_NAMES[c] ?? c)
            .accessibility_label(`Color ${COLOR_NAMES[c] ?? c}`)
            .on_click((_e, cx) => {
              this.setColor(c);
              cx.notify();
            })
            .child(edged(div().size(14).rounded_full().bg(fillOf(c, t)), fillOf(c, t), t));
    };
    const swatches = v_flex()
      .gap(4)
      .child(h_flex().gap(11).children([...COLORS.slice(0, 6), "#ffffff"].map(swatch)))
      .child(h_flex().gap(11).children(COLORS.filter((c, i) => i >= 6 && c !== "#ffffff").map(swatch)));

    const grid = h_flex()
      .flex_wrap()
      .gap(2)
      .children(
        ICONS.map((n) => {
          const on = n === icon;
          return div()
            .id(`look-icon-${n}`)
            .size(26)
            .rounded(6)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            // Picked: the icon's own lines take the color, the cell stays neutral.
            .when(on, (el) => el.bg(t.selected).text_color(showsColor ? fillOf(color, t) : t.foreground))
            .when(!on, (el) => el.text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)))
            .tooltip(n.replace(/-\d+$/, "").replace(/-/g, " "))
            .accessibility_label(`Icon ${n.replace(/-/g, " ")}`)
            .on_click((_e, cx) => {
              this.setIcon(n);
              cx.notify();
            })
            .child(svg(iconPath(n)).size(14));
        }),
      );

    return v_flex()
      .id("look-root")
      .track_focus(this.focus)
      .on_key_down((e, cx) => {
        this.onKey(e);
        cx.notify();
      })
      // Fixed to the popup's width so the icon grid always wraps at eight.
      .w(248)
      .p(12)
      .gap(12)
      .bg(t.popover)
      .text_size(12.5)
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .child(avatar(s, t, { active: true, as, size: 26 }))
          .child(v_flex().min_w(0).child(div().truncate().text_color(t.foreground).font_medium().child(s.name))),
      )
      .child(section("Style", scopeToggle, styles))
      .child(
        section(
          "Color",
          as === "icon" ? "Colors the icon outline" : null,
          swatches,
        ),
      )
      .child(section("Icon", showsIcon ? "Arrow keys to browse" : "Shown in Icon styles", grid));
  }
}
