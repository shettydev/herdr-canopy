// Pure geometry for dragging a tab along the bar, in logical px. Tested by
// tests/canopy-tabs-drag.test.js.

export const GAP = 3;          // the bar's gap between tabs
export const START_PX = 4;     // pointer travel before a press becomes a drag
export const CANCEL_PX = 48;   // this far above or below the bar, letting go cancels
export const EDGE_PX = 24;     // this close to the strip's end, it scrolls

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Where each tab starts when tab 0 starts at `origin`.
export function positions(widths, origin, gap = GAP) {
  const xs = [];
  let x = origin;
  for (const w of widths) { xs.push(x); x += w + gap; }
  return xs;
}

// The index tab `s` lands at with its left edge at `left`: a neighbour gives
// way once the dragged tab's leading edge passes that neighbour's middle.
export function dropIndex(widths, xs, s, left) {
  const right = left + widths[s];
  let t = s;
  for (let j = s + 1; j < widths.length && right > xs[j] + widths[j] / 2; j++) t = j;
  if (t !== s) return t;
  for (let j = s - 1; j >= 0 && left < xs[j] + widths[j] / 2; j--) t = j;
  return t;
}

// How far each tab slides while tab `s` is held over index `t`: the tabs it
// passed move over by its width, and its own slot moves to where it lands.
export function shifts(widths, s, t, gap = GAP) {
  const out = widths.map(() => 0);
  const slot = widths[s] + gap;
  const lo = Math.min(s, t), hi = Math.max(s, t);
  for (let j = lo; j <= hi; j++) {
    if (j === s) continue;
    out[j] = t > s ? -slot : slot;
    out[s] += (t > s ? 1 : -1) * (widths[j] + gap);
  }
  return out;
}

// The tab to scroll into view when the pointer pushes past the strip's end
// (`dir` 1 for right, -1 for left), or -1 when nothing is cut off that way.
export function revealIndex(widths, xs, area, dir) {
  if (dir > 0) return xs.findIndex((x, i) => x + widths[i] > area.x + area.width + 1);
  for (let i = xs.length - 1; i >= 0; i--) if (xs[i] < area.x - 1) return i;
  return -1;
}
