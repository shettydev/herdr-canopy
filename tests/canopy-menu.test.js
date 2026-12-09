import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boardCards, cardFor, moveTo } from "../mods/canopy-menu/card.js";
import { cascade, menuLayout, subHeight, ROW_H, LINE_H, PAD, BORDER, SHADOW } from "../mods/canopy-menu/geometry.js";

const MENU = ["pane.rename", "pane.split", "pane.split", "pane.zoom", "terminal.right_click", "board", "pane.close"];

describe("canopy-menu geometry", () => {
  it("puts separators above the board row and Close", () => {
    assert.deepEqual(menuLayout(MENU).lines, [false, false, false, false, false, true, true]);
  });

  it("lines the submenu's first status up with the board row", () => {
    const geo = cascade(MENU, 4);
    // Five rows, then the board row's separator.
    assert.equal(geo.subTop, 5 * ROW_H + LINE_H);
    assert.equal(geo.tops[5], geo.subTop);
    // The submenu panel's own padding and border put its first row level with the board row.
    assert.equal(geo.subTop + BORDER + PAD, geo.tops[5] + BORDER + PAD);
  });

  it("makes the popup tall enough for whichever panel reaches lower", () => {
    const menuH = 7 * ROW_H + 2 * LINE_H + 2 * (PAD + BORDER);
    assert.equal(menuLayout(MENU).height, menuH);
    assert.equal(cascade(MENU, 2).popupHeight, menuH + SHADOW);
    assert.equal(cascade(MENU, 12).popupHeight, 5 * ROW_H + LINE_H + subHeight(12) + SHADOW);
  });

  it("needs no submenu room without a board row", () => {
    const rows = ["terminal.right_click"];
    assert.equal(cascade(rows, 12).popupHeight, menuLayout(rows).height + SHADOW);
  });
});

// Two spaces: s1 has tab A (an agent t1 beside a plain shell t2) and tab B (two agents);
// s2 has tab C (a shell only).
const spaces = [
  { id: "s1", tabs: [{ id: "A" }, { id: "B" }] },
  { id: "s2", tabs: [{ id: "C" }] },
];
const panes = [
  { pane: "pA1", tab: "A", terminal: "t1" },
  { pane: "pA2", tab: "A", terminal: "t2" },
  { pane: "pB1", tab: "B", terminal: "t3" },
  { pane: "pB2", tab: "B", terminal: "t4" },
  { pane: "pC1", tab: "C", terminal: "t5" },
];
const agents = [
  { address: "t1", tab: "A", pane: "pA1" },
  { address: "t3", tab: "B", pane: "pB1" },
  { address: "t4", tab: "B", pane: "pB2" },
];
const world = (board) => ({ spaces, panes, agents, board });

describe("canopy-menu board card", () => {
  it("keeps board-logic.js a byte copy of the board's logic.js", () => {
    const board = readFileSync(new URL("../mods/board/logic.js", import.meta.url), "utf8");
    const copy = readFileSync(new URL("../mods/canopy-menu/board-logic.js", import.meta.url), "utf8");
    assert.equal(copy, board, "copy mods/board/logic.js to mods/canopy-menu/board-logic.js");
  });

  it("lists cards in the board's order, a card per tab or per agent", () => {
    assert.deepEqual(boardCards(spaces, agents, false).map((c) => c.id), ["A", "B", "C"]);
    assert.deepEqual(boardCards(spaces, agents, true).map((c) => c.id), ["agent:t1", "agent:t3", "agent:t4", "C"]);
  });

  it("picks the tab's card when the board shows a card per tab", () => {
    const b = { cards: { B: { status: "review" } } };
    assert.equal(cardFor({ pane: "pB2", terminal: "t4" }, world(b)).id, "B");
    assert.equal(cardFor({ pane: "pB2", terminal: "t4" }, world(b)).status, "review");
    assert.equal(cardFor({ pane: "pA2", terminal: "t2" }, world(b)).id, "A");
  });

  it("picks the agent's own card in per-agent mode", () => {
    const b = { perAgent: true, cards: { "agent:t4": { status: "done" } } };
    const card = cardFor({ pane: "pB2", terminal: "t4" }, world(b));
    assert.equal(card.id, "agent:t4");
    assert.equal(card.kind, "agent");
    assert.equal(card.status, "done");
  });

  it("finds an agent shown outside a tab by its address", () => {
    const b = { perAgent: true };
    assert.equal(cardFor({ pane: "block-7", terminal: "t3" }, world(b)).id, "agent:t3");
    assert.equal(cardFor({ pane: "block-7", terminal: "t3" }, world({})).id, "B");
  });

  it("has no card for a plain shell beside agents in per-agent mode, or a terminal outside tabs", () => {
    assert.equal(cardFor({ pane: "pA2", terminal: "t2" }, world({ perAgent: true })), null);
    assert.equal(cardFor({ pane: "block-7", terminal: "t9" }, world({})), null);
    assert.equal(cardFor({}, world({})), null);
  });

  it("shows a card the board hasn't seen where the board will first put it", () => {
    // A new agent card follows its tab's column.
    const b = { perAgent: true, landing: "todo", cards: { B: { status: "review" } } };
    assert.equal(cardFor({ pane: "pB1", terminal: "t3" }, world(b)).status, "review");
    // Anything else lands in `landing`.
    assert.equal(cardFor({ pane: "pC1", terminal: "t5" }, world({ landing: "todo" })).status, "todo");
  });

  it("moves the card to the end of the chosen column and out of its old one", () => {
    const b = {
      cards: { A: { status: "progress", alias: "Login fix" }, B: { status: "review" }, C: { status: "review" } },
      order: { progress: ["A"], review: ["C", "B"] },
    };
    const card = cardFor({ pane: "pA1", terminal: "t1" }, world(b));
    const next = moveTo(card.board, card.list, card.id, "review");
    assert.equal(next.cards.A.status, "review");
    assert.equal(next.cards.A.alias, "Login fix");
    assert.deepEqual(next.order.review, ["C", "B", "A"]);
    assert.deepEqual(next.order.progress, []);
  });

  it("seeds cards the board hasn't seen before moving one", () => {
    const b = { perAgent: true, landing: "todo", cards: { B: { status: "review" } }, order: { review: ["B"] } };
    const card = cardFor({ pane: "pB1", terminal: "t3" }, world(b));
    const next = moveTo(card.board, card.list, card.id, "done");
    assert.equal(next.cards["agent:t3"].status, "done");
    // Its sibling keeps the tab's column, as the board would give it.
    assert.equal(next.cards["agent:t4"].status, "review");
    assert.equal(next.cards.C.status, "todo");
  });

  it("ignores a status that isn't on the board", () => {
    const card = cardFor({ pane: "pA1", terminal: "t1" }, world({ cards: { A: { status: "todo" } } }));
    assert.equal(moveTo(card.board, card.list, card.id, "nope").cards.A.status, "todo");
  });
});
