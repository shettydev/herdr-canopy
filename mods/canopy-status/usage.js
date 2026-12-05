// Claude's plan limits for the status bar, from Claude Code's own `/usage`
// command. Pure: main.js runs the command. Tests: tests/canopy-status-usage.test.js.
//
// `claude -p /usage` is a local command: it asks Claude for the plan's limits and
// prints them, with no model turn and no cost. The flags keep a background run
// invisible: no saved session (--no-session-persistence), no MCP servers
// (--strict-mcp-config), and no hooks or status line (disableAllHooks), so tools
// that watch Claude Code sessions through hooks never see it. It runs from $HOME,
// whose project folder already exists, and in UTC with the C locale so the reset
// times read the same everywhere. Exits 127 when `claude` isn't installed.
export const USAGE_SCRIPT = `cd "$HOME" 2>/dev/null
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

const LIMIT = /^Current (session|week)(?:\s*\(([^)]+)\))?:\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+))?$/i;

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
    const w = { pct: Number(m[3]), resets_at: m[4] ? parseReset(m[4], now) : null };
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
