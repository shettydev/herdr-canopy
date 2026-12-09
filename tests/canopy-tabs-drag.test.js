import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { positions, dropIndex, shifts, clamp, revealIndex } from "../mods/canopy-tabs/drag.js";

// Three tabs 100, 60 and 80 wide, 3 apart, the first at x = 10.
const widths = [100, 60, 80];
const xs = positions(widths, 10, 3);

describe("canopy-tabs positions", () => {
  it("lays tabs out left to right with the gap between them", () => {
    assert.deepEqual(xs, [10, 113, 176]);
  });
});

describe("canopy-tabs dropIndex", () => {
  it("stays put until the dragged tab's edge passes a neighbour's middle", () => {
    // Dragging the first tab right: its right edge must pass 113 + 30 = 143.
    assert.equal(dropIndex(widths, xs, 0, 10), 0);
    assert.equal(dropIndex(widths, xs, 0, 43), 0); // right edge at 143, not past
    assert.equal(dropIndex(widths, xs, 0, 44), 1);
  });

  it("passes several neighbours in one move", () => {
    // Right edge past the last tab's middle (176 + 40 = 216).
    assert.equal(dropIndex(widths, xs, 0, 117), 2);
  });

  it("goes left when the left edge passes a neighbour's middle", () => {
    // The last tab (80 wide at 176) dragged left past the middle tab's middle (143).
    assert.equal(dropIndex(widths, xs, 2, 144), 2);
    assert.equal(dropIndex(widths, xs, 2, 142), 1);
    assert.equal(dropIndex(widths, xs, 2, 59), 0); // past the first tab's middle (60)
  });

  it("returns the source for a lone tab", () => {
    assert.equal(dropIndex([90], [10], 0, 500), 0);
  });
});

describe("canopy-tabs shifts", () => {
  it("is all zero when the tab stays", () => {
    assert.deepEqual(shifts(widths, 1, 1, 3), [0, 0, 0]);
  });

  it("slides the passed tabs left by the dragged width and moves the slot right", () => {
    // Tab 0 (100) to the end: tabs 1 and 2 each slide left 103, the slot moves 63 + 83.
    assert.deepEqual(shifts(widths, 0, 2, 3), [146, -103, -103]);
  });

  it("slides the passed tabs right and moves the slot left", () => {
    // Tab 2 (80) to the front: tabs 0 and 1 slide right 83, the slot moves 103 + 63 left.
    assert.deepEqual(shifts(widths, 2, 0, 3), [83, 83, -166]);
  });

  it("puts the slot where the tab will land after the move", () => {
    for (const [s, t] of [[0, 1], [0, 2], [2, 0], [1, 0], [1, 2]]) {
      const order = widths.map((_, i) => i);
      order.splice(t, 0, order.splice(s, 1)[0]);
      const after = positions(order.map((i) => widths[i]), 10, 3);
      const sh = shifts(widths, s, t, 3);
      order.forEach((i, k) => assert.equal(xs[i] + sh[i], after[k], `tab ${i} for ${s}->${t}`));
    }
  });
});

describe("canopy-tabs clamp", () => {
  it("keeps a value in range and prefers the low end when the range is empty", () => {
    assert.equal(clamp(5, 0, 10), 5);
    assert.equal(clamp(-5, 0, 10), 0);
    assert.equal(clamp(50, 0, 10), 10);
    assert.equal(clamp(50, 20, 10), 20);
  });
});

describe("canopy-tabs revealIndex", () => {
  // The strip shows 10..150: tab 1 sticks out on the right, tab 2 is hidden.
  const area = { x: 10, width: 140 };
  it("names the first tab cut off on the side the pointer pushes", () => {
    assert.equal(revealIndex(widths, xs, area, 1), 1);
  });
  it("names the last tab cut off on the left", () => {
    const scrolled = positions(widths, -150, 3); // [-150, -47, 16]
    assert.equal(revealIndex(widths, scrolled, area, -1), 1);
  });
  it("is -1 when nothing is cut off that way", () => {
    assert.equal(revealIndex(widths, xs, area, -1), -1);
    assert.equal(revealIndex(widths, xs, { x: 0, width: 1000 }, 1), -1);
  });
});
