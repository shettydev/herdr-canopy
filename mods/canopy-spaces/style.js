// Pure avatar-style rules shared by the Spaces sidebar, look popup and tests.
// Global default lives in shared "space.avatar"; per-space overrides live in
// shared "space.avatars" ({ [spaceId]: styleId }).

export const STYLES = [
  { id: "icon-color", label: "Icon + color" },
  { id: "icon", label: "Icon" },
  { id: "color", label: "Color" },
  { id: "letter", label: "Letter" },
];
export const DEFAULT_STYLE = "icon-color";

const STYLE_IDS = new Set(STYLES.map((s) => s.id));
const record = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});

export const isStyle = (value) => typeof value === "string" && STYLE_IDS.has(value);

export function resolveStyle(spaceId, globalStyle, perSpaceStyles) {
  const map = record(perSpaceStyles);
  if (spaceId != null && isStyle(map[spaceId])) return map[spaceId];
  return isStyle(globalStyle) ? globalStyle : DEFAULT_STYLE;
}

export function commonStyle(spaceIds, globalStyle, perSpaceStyles) {
  if (!spaceIds?.length) return resolveStyle(null, globalStyle, perSpaceStyles);
  const first = resolveStyle(spaceIds[0], globalStyle, perSpaceStyles);
  return spaceIds.every((id) => resolveStyle(id, globalStyle, perSpaceStyles) === first) ? first : null;
}

export function applyStyle(scope, spaceId, styleId, globalStyle, perSpaceStyles) {
  const baseGlobal = isStyle(globalStyle) ? globalStyle : DEFAULT_STYLE;
  const current = record(perSpaceStyles);
  if (!isStyle(styleId)) return { globalStyle: baseGlobal, perSpaceStyles: { ...current } };
  if (scope === "all") return { globalStyle: styleId, perSpaceStyles: {} };
  const next = { ...current };
  if (spaceId != null) {
    if (styleId === baseGlobal) delete next[spaceId];
    else next[spaceId] = styleId;
  }
  return { globalStyle: baseGlobal, perSpaceStyles: next };
}

export function pruneStyles(perSpaceStyles, spaceIds) {
  const stored = record(perSpaceStyles);
  const ids = new Set(spaceIds);
  const kept = Object.fromEntries(
    Object.entries(stored).filter(([id, s]) => ids.has(id) && isStyle(s)),
  );
  const changed = Object.keys(kept).length !== Object.keys(stored).length;
  return { kept, changed };
}
