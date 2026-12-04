// Zero-dependency YAML frontmatter parser (handles flow objects/arrays, nested maps, lists,
// quoted strings, booleans, numbers, nulls), plus duration & cron utilities.

import type { ActionSpec, AutomationDef, GuardsSpec, SinkSpec, TargetSpec, TriggerSpec } from "./types.ts";

// ---- YAML Frontmatter Parser -------------------------------------------------------

function stripComment(line: string): string {
  let quote: string | null = null;
  let escape = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\" && quote === '"') { escape = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function splitTopLevel(str: string, sep = ","): string[] {
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  let quote: string | null = null;
  let escape = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (escape) { cur += ch; escape = false; continue; }
    if (ch === "\\" && quote === '"') { cur += ch; escape = true; continue; }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "{" || ch === "[") { depth++; cur += ch; continue; }
    if (ch === "}" || ch === "]") { depth = Math.max(0, depth - 1); cur += ch; continue; }
    if (depth === 0 && ch === sep) {
      parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== "") parts.push(cur.trim());
  return parts;
}

function findTopLevelColon(str: string): number {
  let depth = 0;
  let quote: string | null = null;
  let escape = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\" && quote === '"') { escape = true; continue; }
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "{" || ch === "[") { depth++; continue; }
    if (ch === "}" || ch === "]") { depth = Math.max(0, depth - 1); continue; }
    if (depth === 0 && ch === ":" && (i + 1 === str.length || /\s/.test(str[i + 1]))) {
      return i;
    }
  }
  return -1;
}

export function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      try { return JSON.parse(s); } catch { return s.slice(1, -1); }
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner).map((item) => parseScalar(item));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const obj: Record<string, unknown> = {};
    if (!inner) return obj;
    for (const entry of splitTopLevel(inner)) {
      const idx = findTopLevelColon(entry);
      if (idx === -1) continue;
      const k = String(parseScalar(entry.slice(0, idx)));
      const v = parseScalar(entry.slice(idx + 1));
      obj[k] = v;
    }
    return obj;
  }
  return s;
}

interface Line {
  indent: number;
  text: string;
}

function parseBlock(lines: Line[], start: number, minIndent: number): { value: unknown; next: number } {
  if (start >= lines.length) return { value: null, next: start };
  const first = lines[start];
  if (first.text.startsWith("- ") || first.text === "-") {
    const arr: unknown[] = [];
    let i = start;
    while (i < lines.length && lines[i].indent >= minIndent) {
      if (lines[i].indent > minIndent) break;
      const t = lines[i].text;
      if (!t.startsWith("- ") && t !== "-") break;
      const rest = t === "-" ? "" : t.slice(2).trim();
      const itemIndent = lines[i].indent + 2;
      if (!rest) {
        i++;
        if (i < lines.length && lines[i].indent >= itemIndent) {
          const sub = parseBlock(lines, i, lines[i].indent);
          arr.push(sub.value);
          i = sub.next;
        } else {
          arr.push(null);
        }
        continue;
      }
      const colonIdx = findTopLevelColon(rest);
      if (colonIdx !== -1 && !rest.startsWith("{") && !rest.startsWith("[")) {
        const obj: Record<string, unknown> = {};
        const k = String(parseScalar(rest.slice(0, colonIdx)));
        const valStr = rest.slice(colonIdx + 1).trim();
        i++;
        if (valStr) {
          obj[k] = parseScalar(valStr);
        } else if (i < lines.length && lines[i].indent >= itemIndent) {
          const sub = parseBlock(lines, i, lines[i].indent);
          obj[k] = sub.value;
          i = sub.next;
        } else {
          obj[k] = null;
        }
        while (i < lines.length && lines[i].indent >= itemIndent) {
          const sub = parseMapEntry(lines, i, itemIndent, obj);
          i = sub;
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
        i++;
      }
    }
    return { value: arr, next: i };
  }

  const obj: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length && lines[i].indent >= minIndent) {
    if (lines[i].indent > minIndent) { i++; continue; }
    i = parseMapEntry(lines, i, minIndent, obj);
  }
  return { value: obj, next: i };
}

function parseMapEntry(lines: Line[], i: number, baseIndent: number, obj: Record<string, unknown>): number {
  const line = lines[i];
  const colonIdx = findTopLevelColon(line.text);
  if (colonIdx === -1) return i + 1;
  const k = String(parseScalar(line.text.slice(0, colonIdx)));
  const valStr = line.text.slice(colonIdx + 1).trim();
  i++;
  if (valStr === "|" || valStr === ">") {
    const buf: string[] = [];
    const blockIndent = i < lines.length ? lines[i].indent : baseIndent + 2;
    while (i < lines.length && lines[i].indent >= blockIndent) {
      buf.push(lines[i].text);
      i++;
    }
    obj[k] = valStr === "|" ? buf.join("\n") : buf.join(" ");
    return i;
  }
  if (valStr !== "") {
    obj[k] = parseScalar(valStr);
    return i;
  }
  if (i < lines.length && lines[i].indent > baseIndent) {
    const sub = parseBlock(lines, i, lines[i].indent);
    obj[k] = sub.value;
    return sub.next;
  }
  obj[k] = null;
  return i;
}

export function parseFrontmatter(markdown: string): { data: Record<string, unknown>; body: string } {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n") && normalized !== "---") {
    return { data: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf("\n---", 3);
  if (endIdx === -1) {
    return { data: {}, body: normalized.trim() };
  }
  const yamlText = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 4).replace(/^\n+/, "").trim();
  const lines: Line[] = [];
  for (const rawLine of yamlText.split("\n")) {
    const cleaned = stripComment(rawLine);
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({ indent, text: cleaned.trim() });
  }
  if (lines.length === 0) return { data: {}, body };
  const parsed = parseBlock(lines, 0, lines[0].indent);
  const data = (parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value))
    ? (parsed.value as Record<string, unknown>)
    : {};
  return { data, body };
}

// ---- Automation Normalization ------------------------------------------------------

function normalizeTriggers(raw: unknown): TriggerSpec[] {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out: TriggerSpec[] = [];
  for (const item of arr) {
    if (typeof item === "string") {
      out.push({ id: item, cfg: {} });
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.id === "string") {
        const { id, ...rest } = rec;
        out.push({ id, cfg: rest });
      } else {
        for (const [k, v] of Object.entries(rec)) {
          out.push({
            id: k,
            cfg: v && typeof v === "object" && !Array.isArray(v)
              ? (v as Record<string, unknown>)
              : { value: v },
          });
        }
      }
    }
  }
  return out;
}

function normalizeAction(raw: unknown): ActionSpec {
  if (!raw) return { id: "bot", cfg: {} };
  if (typeof raw === "string") return { id: "bot", cfg: { bot: raw } };
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (typeof rec.kind === "string") return { id: rec.kind, cfg: rec };
    if ("command" in rec) return { id: "command", cfg: rec };
    if ("bot" in rec) return { id: "bot", cfg: rec };
    const keys = Object.keys(rec);
    if (keys.length === 1) {
      const k = keys[0];
      const v = rec[k];
      return {
        id: k,
        cfg: v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { [k]: v },
      };
    }
    return { id: "bot", cfg: rec };
  }
  return { id: "bot", cfg: {} };
}

function normalizeSinks(raw: unknown): SinkSpec[] {
  if (!raw) return [{ id: "inbox", cfg: {} }];
  const arr = Array.isArray(raw) ? raw : [raw];
  const out: SinkSpec[] = [];
  for (const item of arr) {
    if (typeof item === "string") {
      out.push({ id: item, cfg: {} });
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        out.push({
          id: k,
          cfg: v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { value: v },
        });
      }
    }
  }
  return out.length ? out : [{ id: "inbox", cfg: {} }];
}

export function parseAutomationMarkdown(id: string, file: string, content: string, mtimeMs?: number): AutomationDef {
  try {
    const { data, body } = parseFrontmatter(content);
    const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : id;
    const enabled = data.enabled === undefined ? true : Boolean(data.enabled);
    const triggers = normalizeTriggers(data.triggers ?? data.trigger);
    const action = normalizeAction(data.action);
    const target: TargetSpec = (data.target && typeof data.target === "object" && !Array.isArray(data.target))
      ? (data.target as TargetSpec)
      : {};
    const guards: GuardsSpec = (data.guards && typeof data.guards === "object" && !Array.isArray(data.guards))
      ? (data.guards as GuardsSpec)
      : {};
    const results = normalizeSinks(data.results ?? data.sinks);
    const precheck = typeof data.precheck === "string" ? data.precheck : null;
    const keep_tabs = typeof data.keep_tabs === "number" ? data.keep_tabs : undefined;

    return {
      id,
      file,
      name,
      enabled,
      triggers,
      precheck,
      action,
      target,
      guards,
      results,
      keep_tabs,
      body,
      rawFrontmatter: data,
      parseError: null,
      mtimeMs,
    };
  } catch (e) {
    return {
      id,
      file,
      name: id,
      enabled: false,
      triggers: [],
      precheck: null,
      action: { id: "bot", cfg: {} },
      target: {},
      guards: {},
      results: [{ id: "inbox", cfg: {} }],
      body: "",
      rawFrontmatter: {},
      parseError: String(e instanceof Error ? e.message : e),
      mtimeMs,
    };
  }
}

export function setFrontmatterEnabled(markdown: string, enabled: boolean): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return `---\nenabled: ${enabled}\n---\n${normalized}`;
  }
  const endIdx = normalized.indexOf("\n---", 3);
  if (endIdx === -1) return normalized;
  const head = normalized.slice(4, endIdx);
  const rest = normalized.slice(endIdx);
  if (/^enabled\s*:/m.test(head)) {
    const nextHead = head.replace(/^enabled\s*:.*$/m, `enabled: ${enabled}`);
    return `---\n${nextHead}${rest}`;
  }
  return `---\nenabled: ${enabled}\n${head}${rest}`;
}

// ---- Duration Parser ---------------------------------------------------------------

export function parseDurationMs(input: unknown, fallbackMs = 0): number {
  if (typeof input === "number" && Number.isFinite(input)) return input;
  if (typeof input !== "string" || !input.trim()) return fallbackMs;
  const s = input.trim().toLowerCase();
  let total = 0;
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|m|min|mins|h|hr|hrs|d|day|days|w)/g;
  let matched = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    matched = true;
    const n = Number(m[1]);
    const u = m[2];
    if (u === "ms") total += n;
    else if (u.startsWith("s")) total += n * 1000;
    else if (u.startsWith("m")) total += n * 60_000;
    else if (u.startsWith("h")) total += n * 3_600_000;
    else if (u.startsWith("d")) total += n * 86_400_000;
    else if (u === "w") total += n * 7 * 86_400_000;
  }
  return matched ? Math.round(total) : fallbackMs;
}

// ---- Cron & Schedule Utilities -----------------------------------------------------

const PRESETS: Record<string, string> = {
  "@hourly": "0 * * * *",
  "hourly": "0 * * * *",
  "@daily": "0 9 * * *",
  "daily": "0 9 * * *",
  "@midnight": "0 0 * * *",
  "@weekdays": "0 9 * * 1-5",
  "weekdays": "0 9 * * 1-5",
  "@weekly": "0 9 * * 1",
  "weekly": "0 9 * * 1",
  "@monthly": "0 9 1 * *",
  "monthly": "0 9 1 * *",
};

const DOW_MAP: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const MON_MAP: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

export interface CronFields {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(field: string, min: number, max: number, names?: Record<string, number>): Set<number> {
  const out = new Set<number>();
  const replaceNames = (tok: string) => {
    if (!names) return tok;
    return tok.toLowerCase().replace(/[a-z]{3}/g, (m) => (m in names ? String(names[m]) : m));
  };
  for (const part of field.split(",")) {
    const [rawRange, rawStep] = part.trim().split("/");
    const step = rawStep ? Number(rawStep) : 1;
    if (!Number.isInteger(step) || step <= 0) throw new Error(`Invalid cron step: ${field}`);
    const range = replaceNames(rawRange);
    let start = min;
    let end = max;
    if (range !== "*") {
      if (range.includes("-")) {
        const [a, b] = range.split("-").map(Number);
        start = a;
        end = b;
      } else {
        start = Number(range);
        end = rawStep ? max : start;
      }
    }
    if (!Number.isInteger(start) || !Number.isInteger(end)) throw new Error(`Invalid cron field: ${field}`);
    for (let v = start; v <= end; v += step) {
      const norm = max === 6 && v === 7 ? 0 : v;
      if (norm >= min && norm <= max) out.add(norm);
    }
  }
  if (out.size === 0) throw new Error(`Empty cron field: ${field}`);
  return out;
}

export function parseCron(expr: string): CronFields {
  const trimmed = expr.trim().toLowerCase();
  const expanded = PRESETS[trimmed] ?? expr.trim();
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) throw new Error(`Cron must have 5 fields: "${expr}"`);
  return {
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dom: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12, MON_MAP),
    dow: parseCronField(parts[4].replace(/7/g, "0"), 0, 6, DOW_MAP),
    domWildcard: parts[2] === "*",
    dowWildcard: parts[4] === "*",
  };
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  dow: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

export function getZonedParts(date: Date, timeZone?: string): ZonedParts {
  const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  let fmt = dtfCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    });
    dtfCache.set(tz, fmt);
  }
  const parts = fmt.formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const hour = Number(map.hour) === 24 ? 0 : Number(map.hour);
  const dow = DOW_MAP[(map.weekday || "sun").slice(0, 3).toLowerCase()] ?? 0;
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour,
    minute: Number(map.minute),
    dow,
  };
}

export function cronMatches(fields: CronFields, z: ZonedParts): boolean {
  if (!fields.month.has(z.month)) return false;
  if (!fields.hour.has(z.hour)) return false;
  if (!fields.minute.has(z.minute)) return false;
  if (fields.domWildcard && fields.dowWildcard) return true;
  if (fields.domWildcard) return fields.dow.has(z.dow);
  if (fields.dowWildcard) return fields.dom.has(z.day);
  return fields.dom.has(z.day) || fields.dow.has(z.dow);
}

export function nextCronAfter(fields: CronFields, fromMs: number, timeZone?: string): number | null {
  // Start on the next whole minute after fromMs
  const start = Math.floor(fromMs / 60_000) * 60_000 + 60_000;
  // Scan up to 366 days ahead (skip hours/days when non-matching for speed)
  let t = start;
  const limit = start + 366 * 86_400_000;
  while (t <= limit) {
    const z = getZonedParts(new Date(t), timeZone);
    if (!fields.month.has(z.month)) {
      t += 24 * 3_600_000;
      t = Math.floor(t / 3_600_000) * 3_600_000;
      continue;
    }
    const dayOk = (fields.domWildcard && fields.dowWildcard)
      || (fields.domWildcard && fields.dow.has(z.dow))
      || (fields.dowWildcard && fields.dom.has(z.day))
      || (fields.dom.has(z.day) || fields.dow.has(z.dow));
    if (!dayOk) {
      t += (24 - z.hour) * 3_600_000 - z.minute * 60_000;
      continue;
    }
    if (!fields.hour.has(z.hour)) {
      t += (60 - z.minute) * 60_000;
      continue;
    }
    if (fields.minute.has(z.minute)) return t;
    t += 60_000;
  }
  return null;
}

export function prevCronAtOrBefore(fields: CronFields, atMs: number, maxLookbackMs: number, timeZone?: string): number | null {
  const start = Math.floor(atMs / 60_000) * 60_000;
  const floor = Math.max(0, start - maxLookbackMs);
  for (let t = start; t >= floor; t -= 60_000) {
    if (cronMatches(fields, getZonedParts(new Date(t), timeZone))) return t;
  }
  return null;
}

export function dateKeyInTimezone(ms: number, timeZone?: string): string {
  const z = getZonedParts(new Date(ms), timeZone);
  return `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
}
