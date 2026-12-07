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

export function isExplicitUntitled(a) {
  const raw = String(a?.title ?? "");
  if (/^[~/]|^[A-Za-z]:\\/.test(raw.replace(/^[^\p{L}\p{N}~/\\]+/u, ""))) return false;
  const rule = TITLE_RULES[kindOf(a)];
  if (!rule?.untitled) return false;
  let t = clean(raw);
  if (rule.prefix) t = t.replace(rule.prefix, "").trim();
  return Boolean(t) && rule.untitled.test(t);
}

export function parseJcodeClient(label) {
  const text = typeof label === "string" ? label.trim() : "";
  if (!text) return null;
  const parts = text.split(/\s+/);
  const tail = parts.length > 1 ? parts[parts.length - 1] : null;
  const emoji = tail && LEADING_EMOJI.exec(tail)?.[0] === tail ? tail : null;
  const name = (emoji ? parts.slice(0, -1).join(" ") : text).trim().toLowerCase();
  return name ? { name, emoji } : null;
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
// An agent card's own name wins (unless its aliasOwner already disagrees with the live
// session); its tab card's name counts only when the agent is the tab's only one, so
// agents sharing a tab don't all read the same. Card ids match mods/board: a tab id,
// or "agent:<address>".
export function boardAlias(board, agent, many = false, terminal = null) {
  const cards = board && typeof board === "object" && board.cards && typeof board.cards === "object" ? board.cards : {};
  const named = (id) => {
    const alias = cards[id]?.alias;
    return typeof alias === "string" && alias.trim() ? alias.trim() : null;
  };
  const agentCard = cards[`agent:${agent?.address}`];
  const own = named(`agent:${agent?.address}`);
  if (own) {
    const owner = agentCard?.aliasOwner;
    if (owner && typeof owner === "object") {
      const app = String(agent?.app || agent?.program?.key || "").trim().toLowerCase() || null;
      const rawClient = terminal?.labels?.["jcode.client"];
      const client = typeof rawClient === "string" && rawClient.trim() ? rawClient.trim() : null;
      if ((owner.app && app && owner.app !== app)
        || (owner.client && client && owner.client !== client)
        || (owner.titled && isExplicitUntitled(agent))) {
        return many ? null : named(agent?.tab);
      }
    }
    return own;
  }
  return many ? null : named(agent?.tab);
}

// jcode appends diff counts and turn duration to its OSC title ("· +44 -3 · work ~3m28s",
// "· last ~4s"). Strip those so custom topic titles and session placeholders read cleanly.
const JCODE_TELEMETRY = /(?:\s*·\s*(?:[+-]\d+(?:\s+[+-]\d+)*|(?:work|last)\s+~[^\s·]+))+$/i;
const JCODE_PLACEHOLDER = /^jcode(?:\/[^\s·]+\s+[^\s·]+)?$/i;
const GITHUB_PR_URL = /https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[^\s]*)?/i;

function stripJcodeTelemetry(text) {
  return text.replace(JCODE_TELEMETRY, "").trim() || text;
}

export function formatJcodeSessionTitle(rawTitle, prs = null) {
  const text = String(rawTitle ?? "").trim();
  if (!text) return null;
  const prMatch = GITHUB_PR_URL.exec(text);
  if (prMatch) {
    const [, owner, repo, num] = prMatch;
    const prTitle = prs?.[`${owner}/${repo}#${num}`]?.title;
    if (typeof prTitle === "string" && prTitle.trim()) return `PR #${num} · ${prTitle.trim()}`;
    const rest = text
      .replace(prMatch[0], " ")
      .replace(/\/[a-z0-9-]+/gi, " ")
      .replace(/[\s·:—–…-]+$/u, "")
      .replace(/^[\s·:—–-]+/u, "")
      .replace(/\s+/g, " ")
      .trim();
    return rest ? `PR #${num} · ${rest}` : `PR #${num}`;
  }
  const cleaned = text
    .replace(/(?:[:\s-]+https?:\/\/\S*|[:\s-]+https?…)\s*$/i, "")
    .replace(/[:\s-]+$/, "")
    .trim();
  return cleaned || text;
}

// Resolves a row's leading jcode emoji and text label without duplicating icons
// that jcode puts at the start of its live terminal title (e.g. "🐗 jcode/creek Boar"
// or "🌐 jcode/creek Raccoon · last ~3s"). Always reads the agent's own title (never
// another pane's lead title), prefers jcode's custom topic title or session title over
// the generic "jcode/<server> <Session>" placeholder, and ignores stale jcode-info
// when the live jcode.client label belongs to a newer session.
export function resolveAgentDisplay({ agent, tab, lead, many = false, jcode = null, client = null, prs = null }) {
  const source = agent ?? lead;
  const raw = tab
    ? titleWithSource(many ? { ...tab, named: false } : tab, source)
    : (() => {
        const live = agentTitle(source);
        return live ? { text: live, live: true } : { text: source?.program?.name || "", live: false };
      })();

  const liveClient = parseJcodeClient(client);
  const freshJcode = jcode && (!liveClient || !jcode.session || jcode.session.toLowerCase() === liveClient.name) ? jcode : null;
  const isJcode = Boolean(freshJcode || liveClient) || isJcodeAgent(agent);
  if (!isJcode) return { emoji: null, label: raw.text };

  const jcodeEmoji = freshJcode?.emoji && freshJcode.emoji !== "🤖" ? freshJcode.emoji : null;
  const knownEmoji = jcodeEmoji ?? liveClient?.emoji ?? null;
  const fallbackEmoji = knownEmoji ?? freshJcode?.emoji ?? null;
  const sessionTitle = formatJcodeSessionTitle(freshJcode?.title, prs);

  if (raw.live) {
    const { first, rest } = stripLeadingEmojis(raw.text);
    const baseLabel = stripJcodeTelemetry(rest || raw.text);
    const emoji = first ? (knownEmoji ?? first) : fallbackEmoji;
    if (sessionTitle && JCODE_PLACEHOLDER.test(baseLabel)) {
      return { emoji, label: sessionTitle };
    }
    return { emoji, label: baseLabel };
  }

  if (sessionTitle) {
    return { emoji: fallbackEmoji, label: sessionTitle };
  }

  if (fallbackEmoji) {
    const leading = LEADING_EMOJI.exec(raw.text)?.[0] ?? null;
    if (leading && sameEmoji(leading, fallbackEmoji)) {
      const stripped = raw.text.slice(leading.length).trim();
      return { emoji: fallbackEmoji, label: stripped || raw.text };
    }
    return { emoji: fallbackEmoji, label: raw.text };
  }

  return { emoji: null, label: raw.text };
}
