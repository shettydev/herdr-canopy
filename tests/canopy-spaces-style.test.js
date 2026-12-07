import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STYLE,
  STYLES,
  isStyle,
  resolveStyle,
  commonStyle,
  applyStyle,
  pruneStyles,
} from "../mods/canopy-spaces/style.js";

describe("canopy-spaces style: resolveStyle", () => {
  it("falls back to DEFAULT_STYLE when nothing valid is stored", () => {
    assert.equal(DEFAULT_STYLE, "icon-color");
    assert.equal(resolveStyle("s1", undefined, undefined), "icon-color");
    assert.equal(resolveStyle("s1", "bogus", { s1: "nope" }), "icon-color");
    assert.equal(resolveStyle("s1", null, null), "icon-color");
    assert.equal(resolveStyle("s1", "letter", "not-an-object"), "letter");
  });

  it("uses a space's override when valid and leaves other spaces on the global style", () => {
    const perSpace = { s1: "letter", s2: "invalid" };
    assert.equal(resolveStyle("s1", "icon-color", perSpace), "letter");
    assert.equal(resolveStyle("s2", "icon-color", perSpace), "icon-color");
    assert.equal(resolveStyle("s3", "color", perSpace), "color");
  });

  it("recognizes every declared style id", () => {
    for (const st of STYLES) assert.equal(isStyle(st.id), true);
    assert.equal(isStyle("emoji"), false);
    assert.equal(isStyle(null), false);
  });
});

describe("canopy-spaces style: applyStyle", () => {
  it("changes only the target space when scope is 'this'", () => {
    const next = applyStyle("this", "s1", "letter", "icon-color", { s2: "color" });
    assert.equal(next.globalStyle, "icon-color");
    assert.deepEqual(next.perSpaceStyles, { s2: "color", s1: "letter" });
    assert.equal(resolveStyle("s1", next.globalStyle, next.perSpaceStyles), "letter");
    assert.equal(resolveStyle("s2", next.globalStyle, next.perSpaceStyles), "color");
    assert.equal(resolveStyle("s3", next.globalStyle, next.perSpaceStyles), "icon-color");
  });

  it("drops a space's override when 'this' sets it back to the global style", () => {
    const next = applyStyle("this", "s1", "icon", "icon", { s1: "letter", s2: "color" });
    assert.equal(next.globalStyle, "icon");
    assert.deepEqual(next.perSpaceStyles, { s2: "color" });
    assert.equal(resolveStyle("s1", next.globalStyle, next.perSpaceStyles), "icon");
  });

  it("updates global style and clears all per-space overrides when scope is 'all'", () => {
    const next = applyStyle("all", "s1", "color", "icon-color", { s1: "letter", s2: "icon" });
    assert.equal(next.globalStyle, "color");
    assert.deepEqual(next.perSpaceStyles, {});
    assert.equal(resolveStyle("s1", next.globalStyle, next.perSpaceStyles), "color");
    assert.equal(resolveStyle("s2", next.globalStyle, next.perSpaceStyles), "color");
    assert.equal(resolveStyle("s3", next.globalStyle, next.perSpaceStyles), "color");
  });

  it("keeps existing state unchanged when given an invalid style id", () => {
    const perSpace = { s1: "letter" };
    const next = applyStyle("this", "s1", "bogus", "icon", perSpace);
    assert.equal(next.globalStyle, "icon");
    assert.deepEqual(next.perSpaceStyles, { s1: "letter" });
  });
});

describe("canopy-spaces style: commonStyle", () => {
  it("returns the shared style when every space resolves to the same one", () => {
    assert.equal(commonStyle(["s1", "s2"], "icon", {}), "icon");
    assert.equal(commonStyle(["s1", "s2"], "icon", { s1: "letter", s2: "letter" }), "letter");
    assert.equal(commonStyle([], "color", {}), "color");
  });

  it("returns null when spaces have mixed styles", () => {
    assert.equal(commonStyle(["s1", "s2"], "icon-color", { s1: "letter" }), null);
  });
});

describe("canopy-spaces style: pruneStyles", () => {
  it("drops removed spaces and invalid styles while keeping valid active overrides", () => {
    const { kept, changed } = pruneStyles(
      { s1: "letter", s2: "bogus", gone: "color" },
      ["s1", "s2"],
    );
    assert.deepEqual(kept, { s1: "letter" });
    assert.equal(changed, true);
  });

  it("reports changed: false when stored overrides are already clean", () => {
    const { kept, changed } = pruneStyles({ s1: "letter" }, ["s1", "s2"]);
    assert.deepEqual(kept, { s1: "letter" });
    assert.equal(changed, false);
  });
});
