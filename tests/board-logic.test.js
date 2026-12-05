import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  loadBoard, columnIds, moveCard, toggleCollapsed,
  step, neighbour, firstCard, reorderTarget, urgency, attentionQueue, nextInQueue,
  agentCardId, seedStatus, seedCard,
} from "../mods/board/logic.js";

const list = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
const board = () => loadBoard({
  cards: { a: { status: "todo" }, b: { status: "todo" }, c: { status: "progress" }, d: { status: "done" }, e: { status: "done" } },
});

describe("board collapsed columns", () => {
  it("defaults to nothing collapsed and drops unknown or duplicate ids", () => {
    assert.deepEqual(loadBoard({}).collapsed, []);
    assert.deepEqual(loadBoard({ collapsed: ["done", "done", "nope", 3] }).collapsed, ["done"]);
    assert.deepEqual(loadBoard({ collapsed: "done" }).collapsed, []);
  });

  it("toggles one column without touching the others", () => {
    let b = toggleCollapsed(board(), "done");
    assert.deepEqual(b.collapsed, ["done"]);
    b = toggleCollapsed(b, "todo");
    assert.deepEqual(b.collapsed, ["done", "todo"]);
    b = toggleCollapsed(b, "done");
    assert.deepEqual(b.collapsed, ["todo"]);
    assert.deepEqual(toggleCollapsed(b, "todo", true).collapsed, ["todo"]);
  });

  it("dropping on a collapsed column appends the card at its end", () => {
    const b = toggleCollapsed(board(), "done");
    const next = moveCard(b, list, "a", "done", null);
    assert.deepEqual(columnIds(next, list, "done"), ["d", "e", "a"]);
    assert.deepEqual(next.collapsed, ["done"]);
  });
});

describe("board card per agent", () => {
  const x = agentCardId("x"), y = agentCardId("y");

  it("is off unless turned on", () => {
    assert.equal(loadBoard({}).perAgent, false);
    assert.equal(loadBoard({ perAgent: true }).perAgent, true);
  });

  it("starts a new agent card in its tab's column, else in landing", () => {
    const b = board();
    assert.equal(seedStatus(b, { id: x, parent: "c" }), "progress");
    assert.equal(seedStatus(b, { id: x, parent: "unknown" }), "progress"); // landing
    assert.equal(seedStatus(loadBoard({ landing: "todo" }), { id: x, parent: "c" }), "todo");
  });

  it("starts a tab card again in its first agent's column", () => {
    const b = loadBoard({ cards: { [x]: { status: "done" }, [y]: { status: "todo" } } });
    assert.equal(seedStatus(b, { id: "t", children: [x, y] }), "done");
  });

  it("puts a split tab's agents where the tab was, in order", () => {
    const b = loadBoard({ cards: { a: { status: "todo" }, b: { status: "todo" } }, order: { todo: ["a", "b"] } });
    const placed = new Map();
    seedCard(b, { id: x, parent: "a" }, placed);
    seedCard(b, { id: y, parent: "a" }, placed);
    assert.deepEqual(b.order.todo, ["a", x, y, "b"]);
    assert.deepEqual(b.cards[x], { status: "todo" });
    const list = [{ id: x }, { id: y }, { id: "b" }];
    assert.deepEqual(columnIds(b, list, "todo"), [x, y, "b"]);
  });

  it("appends when the column has no saved order", () => {
    const b = board();
    seedCard(b, { id: x, parent: "c" });
    assert.equal(b.cards[x].status, "progress");
    assert.equal(b.order.progress, undefined);
  });
});

describe("board keyboard selection", () => {
  const grid = [
    { status: "todo", ids: ["a", "b"] },
    { status: "progress", ids: [] },
    { status: "review", ids: ["c"] },
    { status: "done", ids: ["d", "e"] },
  ];

  it("moves up and down within a column and clamps at the ends", () => {
    assert.equal(step(grid, "a", "down"), "b");
    assert.equal(step(grid, "b", "down"), "b");
    assert.equal(step(grid, "b", "up"), "a");
    assert.equal(step(grid, "a", "up"), "a");
  });

  it("moves sideways, skipping empty columns and clamping the row", () => {
    assert.equal(step(grid, "b", "right"), "c");
    assert.equal(step(grid, "c", "right"), "d");
    assert.equal(step(grid, "e", "left"), "c");
    assert.equal(step(grid, "c", "left"), "a");
    assert.equal(step(grid, "a", "left"), "a");
  });

  it("starts from the first card when nothing (or a hidden card) is selected", () => {
    assert.equal(step(grid, null, "down"), "a");
    assert.equal(step(grid, "zzz", "right"), "a");
    assert.equal(firstCard([{ ids: [] }]), null);
  });

  it("hands the selection to the card below, else above, when one leaves", () => {
    assert.equal(neighbour(grid, "d"), "e");
    assert.equal(neighbour(grid, "e"), "d");
    assert.equal(neighbour(grid, "c"), null);
  });
});

describe("board reorderTarget", () => {
  const full = ["a", "x", "b", "y", "c"]; // x and y are hidden by a search
  const visible = ["a", "b", "c"];

  it("moves up to just before the previous visible card", () => {
    assert.equal(reorderTarget(visible, full, "b", "up"), "a");
    assert.equal(reorderTarget(visible, full, "a", "up"), undefined);
  });

  it("moves down to just after the next visible card", () => {
    assert.equal(reorderTarget(visible, full, "a", "down"), "y");
    assert.equal(reorderTarget(visible, full, "b", "down"), null); // after c = the end
    assert.equal(reorderTarget(visible, full, "c", "down"), undefined);
  });

  it("round-trips through moveCard", () => {
    const b = board();
    const before = reorderTarget(["a", "b"], columnIds(b, list, "todo"), "a", "down");
    assert.deepEqual(columnIds(moveCard(b, list, "a", "todo", before), list, "todo"), ["b", "a"]);
  });
});

describe("board needs-you queue", () => {
  it("ranks blocked over finished and ignores working or idle", () => {
    assert.equal(urgency([{ status: "working" }, { status: "done" }, { status: "blocked" }]), 0);
    assert.equal(urgency([{ status: "done" }]), 1);
    assert.equal(urgency([{ status: "idle" }]), null);
    assert.equal(urgency(undefined), null);
  });

  it("orders blocked first, then board order, and cycles", () => {
    const agentsBy = new Map([
      ["a", [{ status: "done" }]],
      ["b", [{ status: "working" }]],
      ["c", [{ status: "blocked" }]],
      ["d", [{ status: "done" }]],
    ]);
    const q = attentionQueue(["a", "b", "c", "d", "e"], agentsBy);
    assert.deepEqual(q, ["c", "a", "d"]);
    assert.equal(nextInQueue(q, null), "c");
    assert.equal(nextInQueue(q, "c"), "a");
    assert.equal(nextInQueue(q, "d"), "c");
    assert.equal(nextInQueue([], "a"), null);
  });
});
