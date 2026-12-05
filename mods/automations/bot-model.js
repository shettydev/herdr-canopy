// A bot is an hc template: ~/.config/herdr-core/templates/<id>.md.
// hc reads its frontmatter as raw `key: value` lines: quotes and `#` comments are kept
// literally, so values are written plain, and only flat frontmatter is edited by the form.

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const LINE_BREAK = /[\r\n]/;

export function defaultBot() {
  return { id: "", description: "", mode: "agent", agent: null, args: "", command: "", readonly: false, instructions: "" };
}

function validAgent(agent) {
  return Boolean(agent && typeof agent.key === "string" && agent.key.trim() && typeof agent.name === "string" &&
    Array.isArray(agent.argv) && agent.argv.length > 0 && agent.argv.every((arg) => typeof arg === "string") && agent.argv[0].trim());
}

function shellWord(word) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

export function commandFor(draft) {
  if (draft.mode !== "agent") return (draft.command ?? "").trim();
  const args = (draft.args ?? "").trim();
  return [draft.agent.argv.map(shellWord).join(" "), args].filter(Boolean).join(" ");
}

// Finds which installed agent a saved command starts with, so it can be shown as a choice.
export function resolveCommand(command, agents) {
  const tokens = [...command.matchAll(/\S+/g)].map((match) => ({ text: match[0], end: match.index + match[0].length }));
  let best = null;
  for (const agent of agents) {
    const run = agent.run ?? [];
    if (run.length === 0 || run.length > tokens.length || !run.every((word, i) => tokens[i].text === word)) continue;
    if (!best || run.length > best.run.length) best = agent;
  }
  if (!best) return { mode: "custom", agent: null, args: "", command };
  const end = tokens[best.run.length - 1].end;
  return {
    mode: "agent",
    agent: { key: best.key, name: best.name, argv: [...best.run] },
    args: command.slice(end).trim(),
    command,
  };
}

function parse(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const fields = new Map();
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^([\w-]+):(?:\s+(.*))?$/.exec(line);
    if (!match || fields.has(match[1])) return null;
    fields.set(match[1], (match[2] ?? "").trim());
  }
  return { eol, front: lines.slice(1, end), body: lines.slice(end + 1), fields };
}

export function loadBot(raw, id) {
  const parsed = parse(raw);
  if (!parsed) return { draft: null };
  const { fields, body } = parsed;
  return {
    parsed,
    draft: {
      id,
      description: fields.get("description") ?? "",
      command: fields.get("command") ?? "",
      readonly: fields.get("readonly") === "true",
      instructions: body.join("\n").trim(),
    },
  };
}

export function validateBot(draft, creating) {
  const errors = {};
  if (creating && !ID_PATTERN.test(draft.id)) {
    errors.id = "Use 1–32 lowercase letters, numbers, dashes or underscores, starting with a letter or number.";
  }
  if (LINE_BREAK.test(draft.description)) errors.description = "Keep the description on one line.";
  if (draft.mode === "agent") {
    if (!validAgent(draft.agent)) errors.agent = "Choose an installed agent.";
    if (LINE_BREAK.test(draft.args ?? "")) errors.args = "Keep the arguments on one line.";
  } else if (!draft.command.trim()) {
    errors.command = "Enter the command that starts this bot.";
  } else if (LINE_BREAK.test(draft.command)) {
    errors.command = "Keep the command on one line.";
  }
  return errors;
}

export function renderBot(draft, original) {
  const wanted = new Map([
    ["description", draft.description.trim() || null],
    ["command", commandFor(draft)],
  ]);
  const readonlyChanged = !original || draft.readonly !== original.draft.readonly;
  const eol = original?.parsed.eol ?? "\n";
  const front = original ? [...original.parsed.front] : [`name: ${draft.id}`];
  const apply = (key, value) => {
    const index = front.findIndex((line) => new RegExp(`^${key}:(\\s|$)`).test(line));
    if (value === null) {
      if (index >= 0) front.splice(index, 1);
    } else if (index >= 0) {
      front[index] = `${key}: ${value}`;
    } else {
      front.push(`${key}: ${value}`);
    }
  };
  for (const [key, value] of wanted) {
    const current = original?.parsed.fields.get(key);
    if (!original || (value ?? undefined) !== current) apply(key, value);
  }
  if (readonlyChanged) apply("readonly", draft.readonly ? "true" : null);

  const instructions = draft.instructions.trim();
  const body = original && instructions === original.draft.instructions
    ? original.parsed.body
    : [...instructions.split(/\r?\n/), ""];
  return ["---", ...front, "---", ...body].join(eol);
}
