// Pure title and jcode display helpers for the jcode-agents sidebar mod.

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
export const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

const LEADING_EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

const normalizeEmoji = (e) => (e ?? "").replace(/\uFE0F/g, "");
const sameEmoji = (a, b) => Boolean(a && b) && normalizeEmoji(a) === normalizeEmoji(b);

function stripLeadingEmojis(text) {
  let rest = text;
  let first = null;
  while (rest) {
    const match = LEADING_EMOJI.exec(rest)?.[0];
    if (!match) break;
    if (!first) first = match;
    rest = rest.slice(match.length).trimStart();
  }
  return { first, rest: rest.trim() };
}

export function isJcodeAgent(a) {
  return /jcode/i.test(`${a?.app ?? ""} ${a?.program?.key ?? ""} ${a?.program?.name ?? ""}`);
}

// An agent's own title: the one Claude Code, OpenCode, Codex, jcode and others give their session,
// without what each wraps around it ("OC | " for OpenCode), or null before it has one.
// Same rules as mods/board/titles.js; tests/agent-titles.test.js holds the two together.
export const TITLE_RULES = {
  opencode: { prefix: /^OC\s*\|\s*/, untitled: /^(?:opencode|new session(?:\s*-.*)?)$/i },
  claude: { untitled: /^claude(?: code)?$/i },
  codex: { untitled: /^codex$/i },
  gemini: { untitled: /^gemini(?: cli)?$/i },
  jcode: { untitled: /^jcode$/i },
  pi: { untitled: /^pi$/i },
};

const kindOf = (a) => {
  const k = `${a?.app ?? ""} ${a?.program?.key ?? ""} ${a?.program?.name ?? ""}`.toLowerCase();
  return Object.keys(TITLE_RULES).find((x) => k.includes(x)) ?? null;
};

export function agentTitle(a) {
  const raw = String(a?.title ?? "");
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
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

// The agent's own title wins, even over a tab someone named; the tab's name is for an agent
// that hasn't produced a title yet. (A name given on the Workspace Board wins over both: main.js.)
function titleWithSource(tab, l) {
  const live = agentTitle(l);
  return live ? { text: live, live: true } : { text: tab.name, live: false };
}

export function title(tab, l) {
  return titleWithSource(tab, l).text;
}

// The name someone gave this agent on the Workspace Board (shared "board"), or null.
// An agent card's own name wins; its tab card's name counts only when the agent is the tab's
// only one, so agents sharing a tab don't all read the same. Card ids match mods/board:
// a tab id, or "agent:<address>".
export function boardAlias(board, agent, many = false) {
  const cards = board && typeof board === "object" && board.cards && typeof board.cards === "object" ? board.cards : {};
  const named = (id) => {
    const alias = cards[id]?.alias;
    return typeof alias === "string" && alias.trim() ? alias.trim() : null;
  };
  return named(`agent:${agent?.address}`) ?? (many ? null : named(agent?.tab));
}

// Resolves a row's leading jcode emoji and text label without duplicating icons
// that jcode puts at the start of its live terminal title (e.g. "🐗 jcode/creek Boar"
// or "🌐 jcode/creek Raccoon · last ~3s").
export function resolveAgentDisplay({ agent, tab, lead, many = false, jcode = null }) {
  const raw = tab
    ? titleWithSource(many ? { ...tab, named: false } : tab, many ? agent : lead)
    : (() => {
        const live = agentTitle(agent);
        return live ? { text: live, live: true } : { text: agent?.program?.name || "", live: false };
      })();

  const isJcode = Boolean(jcode) || isJcodeAgent(agent);
  if (!isJcode) return { emoji: null, label: raw.text };

  const knownEmoji = jcode?.emoji && jcode.emoji !== "🤖" ? jcode.emoji : null;

  if (raw.live) {
    const { first, rest } = stripLeadingEmojis(raw.text);
    if (first) {
      return {
        emoji: knownEmoji ?? first,
        label: rest || raw.text,
      };
    }
    return { emoji: jcode?.emoji ?? null, label: raw.text };
  }

  if (jcode?.emoji) {
    const leading = LEADING_EMOJI.exec(raw.text)?.[0] ?? null;
    if (leading && sameEmoji(leading, jcode.emoji)) {
      const stripped = raw.text.slice(leading.length).trim();
      return { emoji: jcode.emoji, label: stripped || raw.text };
    }
    return { emoji: jcode.emoji, label: raw.text };
  }

  return { emoji: null, label: raw.text };
}
