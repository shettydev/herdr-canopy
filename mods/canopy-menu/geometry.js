// Where the menu's rows sit, so the status submenu can line up with the "Board status" row.
// Pure: no GPUI, no Herdr, tested under plain Node.

export const ROW_H = 31;   // one menu row
export const PAD = 5;      // a panel's inner padding
export const LINE_H = 9;   // a separator: 4 above, 1 line, 4 below
export const BORDER = 1;   // a panel's border
export const MENU_W = 236;
export const SUB_W = 204;
export const GAP = 4;      // between the menu and the submenu
export const SHADOW = 10;  // room right of and below the panels for their shadow

// Separators sit above the board row and above Close, as the shipped menu groups its items.
// `commands` is each row's command, in order.
export function separators(commands) {
  return commands.map((c, i) => i > 0 && (c === "board" || c.endsWith(".close")));
}

// Each row's top inside the menu panel's padding, and the panel's outer height.
export function menuLayout(commands) {
  const lines = separators(commands);
  const tops = [];
  let y = 0;
  commands.forEach((_c, i) => {
    if (lines[i]) y += LINE_H;
    tops.push(y);
    y += ROW_H;
  });
  return { lines, tops, height: y + 2 * (PAD + BORDER) };
}

export function subHeight(count) {
  return count * ROW_H + 2 * (PAD + BORDER);
}

// The submenu's top (from the menu panel's top) puts its first status level with the board row,
// and the popup is as tall as whichever panel reaches lower, plus room for shadows.
export function cascade(commands, statusCount) {
  const menu = menuLayout(commands);
  const at = commands.indexOf("board");
  const subTop = at < 0 ? 0 : menu.tops[at];
  return {
    ...menu,
    subTop,
    width: MENU_W + GAP + SUB_W + SHADOW,
    popupHeight: Math.max(menu.height, at < 0 ? 0 : subTop + subHeight(statusCount)) + SHADOW,
  };
}
