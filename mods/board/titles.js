// An agent's own title: the one Claude Code, OpenCode, Codex, jcode and others give their session,
// read from the terminal title they set, without what each wraps around it. Pure, no Herdr.
// mods/jcode-agents/label.js keeps the same rules (tests/agent-titles.test.js holds them together).

// What each agent puts around its title, and what it shows before the session has one.
export const TITLE_RULES = {
  opencode: { prefix: /^OC\s*\|\s*/, untitled: /^(?:opencode|new session(?:\s*-.*)?)$/i },
  claude: { untitled: /^claude(?: code)?$/i },
  codex: { untitled: /^codex$/i },
  gemini: { untitled: /^gemini(?: cli)?$/i },
  jcode: { untitled: /^jcode$/i },
  pi: { untitled: /^pi$/i },
};

// Drops what an agent puts before its title: a status glyph or spinner and the separator after it
// ("✳ Fix login", "⠋ - Thinking"), Herdr's ✋/⏳ marks and Codex's "[ ! ] " / "[ . ] ". Stops at an
// opening bracket or quote and at an emoji (jcode's session animal stays). Same as jcode-agents' clean().
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

const kindOf = (a) => {
  const k = `${a?.app ?? ""} ${a?.program?.key ?? ""} ${a?.program?.name ?? ""}`.toLowerCase();
  return Object.keys(TITLE_RULES).find((x) => k.includes(x)) ?? null;
};

// The agent's session title, or null when it hasn't produced one (still untitled, or the terminal
// shows a path, user@host or just the program's name).
export function agentTitle(a) {
  const raw = String(a?.title ?? "");
  // A path's leading ~ or / would go with the glyphs: test it with only those gone.
  if (/^[~/]|^[A-Za-z]:\\/.test(raw.replace(/^[^\p{L}\p{N}~/\\]+/u, ""))) return null;
  const rule = TITLE_RULES[kindOf(a)] ?? {};
  let t = clean(raw);
  if (rule.prefix) t = t.replace(rule.prefix, "").trim();
  if (!t || t.includes("@") && !/\s/.test(t)) return null;
  if (rule.untitled?.test(t)) return null;
  const prog = a?.program;
  if (prog && (t === prog.name || t.toLowerCase() === prog.key)) return null;
  if (t === a?.address || t === a?.terminal) return null;
  return t;
}
