// Plan limits for the status bar, from each agent's own CLI: Claude Code, Codex
// and Antigravity. Pure: usage-ui.js runs the commands, these read what they
// print and turn it into meters. Tests: tests/canopy-status-usage.test.js.
//
// Each check costs nothing and starts no conversation. Every script exits 127
// when its CLI isn't installed, so that agent is simply left out.

// Claude: `claude -p /usage` is a local command: it asks Claude for the plan's
// limits and prints them, with no model turn. The flags keep a background run
// invisible: no saved session (--no-session-persistence), no MCP servers
// (--strict-mcp-config), and no hooks or status line (disableAllHooks), so tools
// that watch Claude Code sessions through hooks never see it. It runs from $HOME,
// whose project folder already exists, and in UTC with the C locale so the reset
// times read the same everywhere.
export const CLAUDE_SCRIPT = `cd "$HOME" 2>/dev/null
command -v claude >/dev/null 2>&1 || exit 127
TZ=UTC LC_ALL=C exec claude -p /usage --no-session-persistence --strict-mcp-config --settings '{"disableAllHooks":true}' --output-format json </dev/null`;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * A reset time as /usage prints it in UTC ("Dec 5, 11:30am", "Dec 7, 10pm",
 * "Jan 2, 2027, 9am", "11:30am", "in 3h 20m"), as epoch ms. The year is the
 * one that puts the time nearest after now; null when it can't be read.
 */
export function parseReset(text, now = Date.now()) {
  const s = (text ?? "").replace(/\([^)]*\)/g, "").trim();
  const rel = /^in\s+(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?$/i.exec(s);
  if (rel && (rel[1] || rel[2] || rel[3])) return now + ((+rel[1] || 0) * 1440 + (+rel[2] || 0) * 60 + (+rel[3] || 0)) * 60000;
  const m = /^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i.exec(s);
  if (!m) return null;
  let hour = Number(m[4]) % 12;
  if (m[6].toLowerCase() === "p") hour += 12;
  const minute = Number(m[5] ?? 0);
  const at = new Date(now);
  if (!m[1]) {
    // Only a time: today, or tomorrow once that has passed.
    const t = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), hour, minute);
    return t < now - 60000 ? t + 86400000 : t;
  }
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const day = Number(m[2]);
  if (m[3]) return Date.UTC(Number(m[3]), month, day, hour, minute);
  const t = Date.UTC(at.getUTCFullYear(), month, day, hour, minute);
  // "Jan 2" seen on Dec 30 is next year's.
  return t < now - 2 * 86400000 ? Date.UTC(at.getUTCFullYear() + 1, month, day, hour, minute) : t;
}

// "Current week (Fable): 43% used · day 2 of 7 · resets Dec 7, 9:59pm (UTC)": the
// segments between the percent and the reset ("45m of 5h", "day 2 of 7") vary by version.
const LIMIT = /^Current (session|week)(?:\s*\(([^)]+)\))?:\s*(\d+(?:\.\d+)?)%\s*used\b(.*)$/i;
const RESETS = /·\s*resets\s+([^·]+)/i;

/**
 * `claude -p /usage --output-format json` as the chip's numbers:
 * { five, seven, models: [{ name, pct, resets_at }] } with five the current
 * session (the 5-hour window), seven the week across all models, and models the
 * per-model weekly limits. Or { error } when there are no plan limits to show.
 */
export function parseClaudeUsage(stdout, now = Date.now()) {
  let d;
  try { d = JSON.parse(stdout); } catch { return { error: "claude /usage printed something unexpected" }; }
  const text = String(d?.result ?? "");
  if (d?.is_error) return { error: text.trim().split("\n")[0] || "claude /usage failed" };
  let five = null, seven = null;
  const models = [];
  for (const raw of text.split("\n")) {
    const m = LIMIT.exec(raw.trim());
    if (!m) continue;
    const reset = RESETS.exec(m[4])?.[1];
    const w = { pct: Number(m[3]), resets_at: reset ? parseReset(reset.trim(), now) : null };
    if (m[1].toLowerCase() === "session") five ??= w;
    else if (!m[2] || /^all models$/i.test(m[2])) seven ??= w;
    else models.push({ name: m[2], ...w });
  }
  if (!five && !seven) {
    // An API key or a third-party provider has no plan limits: /usage says so on its first line.
    const first = text.trim().split("\n")[0];
    return { error: first ? `No plan limits: ${first}` : "claude /usage showed no plan limits" };
  }
  return { five, seven, models };
}

// Codex: its app server (JSON-RPC over stdin/stdout) answers account/rateLimits/read
// without starting a thread. It exits when stdin closes, so the writer keeps stdin
// open until the answer (id 2) is in, at most 15 seconds.
export const CODEX_SCRIPT = `cd "$HOME" 2>/dev/null
command -v codex >/dev/null 2>&1 || exit 127
d=$(mktemp -d) || exit 1
trap 'rm -rf "$d"' EXIT
{
  printf '%s\\n' '{"id":1,"method":"initialize","params":{"clientInfo":{"name":"canopy_status","title":"Canopy status bar","version":"1"}}}' '{"method":"initialized"}' '{"id":2,"method":"account/rateLimits/read","params":{}}'
  i=0
  while [ $i -lt 150 ] && ! grep -q '"id":2' "$d/out" 2>/dev/null; do sleep 0.1; i=$((i+1)); done
} | codex app-server --listen stdio:// >"$d/out" 2>/dev/null
grep '"id":2' "$d/out"`;

// Antigravity: `agy usage --json` reads the account's quota, no conversation.
export const AGY_SCRIPT = `cd "$HOME" 2>/dev/null
command -v agy >/dev/null 2>&1 || exit 127
exec agy usage --json </dev/null`;

/** A window's length as a bar label: 300 minutes is "5h", 10080 is "7d". */
export function windowLabel(mins) {
  const m = Number(mins);
  if (!m) return "?";
  if (m % 1440 === 0) return `${m / 1440}d`;
  if (m % 60 === 0) return `${m / 60}h`;
  return `${m}m`;
}

const PLANS = { plus: "Plus", pro: "Pro", team: "Team", business: "Business", enterprise: "Enterprise", edu: "Edu", free: "Free" };

/**
 * The Codex app server's answer to account/rateLimits/read as
 * { plan, windows: [{ label, pct, resets_at }], extra: [...], note } or { error }.
 * `primary` is the short window (5 hours), `secondary` the week.
 */
export function parseCodexLimits(stdout) {
  let d;
  try { d = JSON.parse(String(stdout).trim().split("\n").pop()); } catch { return { error: "codex app-server didn't answer" }; }
  if (d?.error) return { error: d.error.message || "codex couldn't read its rate limits" };
  const r = d?.result;
  const snap = r?.rateLimits;
  if (!snap) return { error: "codex returned no rate limits" };
  const win = (w) => w && { label: windowLabel(w.windowDurationMins), pct: Number(w.usedPercent) || 0, resets_at: w.resetsAt ? w.resetsAt * 1000 : null };
  const windows = [win(snap.primary), win(snap.secondary)].filter(Boolean);
  if (!windows.length) return { error: "This Codex login has no plan limits" };
  // Other metered limits (a model with its own quota) beside the main one.
  const extra = Object.entries(r.rateLimitsByLimitId ?? {})
    .filter(([id]) => id !== (snap.limitId ?? "codex"))
    .flatMap(([id, s]) => [s.primary, s.secondary].filter(Boolean).map((w) => ({ name: `${s.limitName ?? id} ${windowLabel(w.windowDurationMins)}`, ...win(w) })));
  const resets = r.rateLimitResetCredits?.availableCount ?? 0;
  return {
    plan: PLANS[snap.planType] ?? (snap.planType ? String(snap.planType) : null),
    windows, extra,
    note: resets > 0 ? `${resets} free rate limit ${resets === 1 ? "reset" : "resets"} available in Codex` : null,
  };
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * `agy usage --json` as { groups: [{ id, name, short, windows, note }] } or
 * { error }. Antigravity reports what's left; meters show what's used. A 5-hour
 * window can be paused (while the weekly limit is spent); a reset at the epoch
 * means a full window that isn't counting down.
 */
export function parseAgyUsage(stdout) {
  let d;
  try { d = JSON.parse(stdout); } catch { return { error: "agy usage printed something unexpected" }; }
  if (d?.status && d.status !== "SUCCESS") return { error: String(d.response || d.status).trim().split("\n")[0] };
  const groups = (d?.command?.data?.groups ?? []).map((g) => {
    const windows = (g.buckets ?? []).map((b) => {
      const reset = Date.parse(b.reset_time ?? "");
      return {
        label: b.window === "weekly" ? "7d" : b.window === "5h" ? "5h" : String(b.window ?? "?"),
        pct: Math.round((1 - (Number(b.remaining_fraction) || 0)) * 1000) / 10,
        resets_at: reset > 0 ? reset : null,
        ...(b.disabled ? { paused: true } : {}),
      };
    }).sort((a, b) => (a.label === "5h" ? -1 : b.label === "5h" ? 1 : 0));
    // A short line for the popover; Antigravity's own explanation goes in the tooltip.
    const paused = (g.buckets ?? []).find((b) => b.disabled);
    return {
      id: slug(g.name), name: g.name, short: String(g.name).replace(/\s+models$/i, ""), windows,
      note: paused ? `${paused.window === "5h" ? "The 5-hour" : "A"} limit is paused for now` : null,
      about: paused?.description ?? null,
    };
  }).filter((g) => g.windows.length);
  if (!groups.length) return { error: "Antigravity reported no quota for this account" };
  return { groups };
}

/** The agents the bar can check, in the order the popover lists them. */
export const PROVIDERS = [
  { id: "claude", name: "Claude", icon: "icons/claude.svg", script: CLAUDE_SCRIPT },
  { id: "codex", name: "Codex", icon: "icons/codex.svg", script: CODEX_SCRIPT },
  { id: "antigravity", name: "Antigravity", icon: "icons/antigravity.svg", script: AGY_SCRIPT },
];

/** One CLI's stdout as that provider's state (without fetchedAt). */
export function parseProvider(id, stdout, now = Date.now()) {
  if (id === "codex") return parseCodexLimits(stdout);
  if (id === "antigravity") return parseAgyUsage(stdout);
  const u = parseClaudeUsage(stdout, now);
  if (u.error) return u;
  return {
    windows: [u.five && { label: "5h", ...u.five }, u.seven && { label: "7d", ...u.seven }].filter(Boolean),
    extra: u.models.map((m) => ({ name: `${m.name} week`, pct: m.pct, resets_at: m.resets_at })),
  };
}

/**
 * Every meter the popover lists, from the providers' saved states: one per
 * agent, and one per Antigravity quota group, since each group has its own
 * limits. A provider that isn't installed has no meter; one whose check
 * failed has a meter carrying the error (and its last numbers, if any).
 * { key, provider, name, short, icon, plan, windows, extra, note, error, stale, failure, fetchedAt }
 */
export function meters(states) {
  const out = [];
  for (const p of PROVIDERS) {
    const s = states?.[p.id];
    if (!s || s.missing) continue;
    const base = { provider: p.id, icon: p.icon, fetchedAt: s.fetchedAt ?? null, stale: Boolean(s.stale), failure: s.failure ?? null };
    if (s.groups) {
      for (const g of s.groups) {
        out.push({ ...base, key: `${p.id}:${g.id}`, name: `${p.name} ${g.short}`, short: g.short, plan: null, windows: g.windows, extra: [], note: g.note ?? null, about: g.about ?? null, error: null });
      }
    } else {
      out.push({ ...base, key: p.id, name: p.name, short: p.name, plan: s.plan ?? null, windows: s.windows ?? [], extra: s.extra ?? [], note: s.note ?? null, error: s.error ?? null });
    }
  }
  return out;
}

/** The meter the bar shows: the chosen one while it exists, else the first that has numbers. */
export function activeMeter(list, chosen) {
  return list.find((m) => m.key === chosen) ?? list.find((m) => !m.error) ?? list[0] ?? null;
}

/** "just now", "5m ago", "2h ago" */
export function ago(ms, now = Date.now()) {
  const m = Math.floor((now - ms) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

/** "4h 50m", "3d 22h", "12m", "now"; takes epoch ms or an ISO date. */
export function timeLeft(at, now = Date.now()) {
  const ms = (typeof at === "number" ? at : Date.parse(at)) - now;
  if (!Number.isFinite(ms)) return "?";
  if (ms <= 0) return "now";
  const m = Math.ceil(ms / 60000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${mm}m`;
  return `${mm}m`;
}
