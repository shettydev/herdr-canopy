export function defaultDraft(folder = "") {
  return {
    name: "", enabled: false, trigger: "schedule", scheduleMode: "cron",
    schedule: "@weekdays", timezone: "", grace: "", agentSpace: "", agentApps: "",
    actionType: "template", bot: "reviewer", agent: null,
    folder, instructions: "", worktree: false, precheck: "",
    cooldown: "", maxPerDay: "", notify: true,
  };
}

function scheduleField(cfg) {
  return ["every", "once", "at", "cron", "preset", "value"].find((key) => cfg[key] != null);
}

function editableFrontmatter(source) {
  // The form patches ordinary top-level mappings. Leave other layouts to Markdown.
  const lines = source.split("\n");
  if (lines[0] !== "---") return false;
  const end = lines.indexOf("---", 1);
  if (end < 0) return false;
  const keys = new Set();
  for (const line of lines.slice(1, end)) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (/^\s/.test(line)) {
      if (!keys.size) return false;
      continue;
    }
    const key = /^([\w-]+):(?:\s|$)/.exec(line)?.[1];
    if (!key || keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

function fieldList(value) {
  return Array.isArray(value) ? value.join(", ") : String(value ?? "");
}

function validAgent(agent) {
  return agent && typeof agent.key === "string" && agent.key.trim() &&
    typeof agent.name === "string" && agent.name.trim() &&
    Array.isArray(agent.argv) && typeof agent.argv[0] === "string" && agent.argv[0].trim() &&
    agent.argv.every((arg) => typeof arg === "string");
}

export function loadDraft(raw, id, parser) {
  const normalized = raw.replace(/\r\n/g, "\n");
  const rule = parser.parseAutomationMarkdown(id, id, raw);
  const [trigger] = rule.triggers;
  const cfg = trigger?.cfg ?? {};
  const scheduleKey = scheduleField(cfg);
  const status = cfg.status ?? "done";
  const { rawFrontmatter: data, action, target, guards, results } = rule;
  const agent = action.cfg.agent ?? null;
  if (!editableFrontmatter(normalized) || rule.parseError || action.id !== "bot" ||
      (agent && !validAgent(agent)) ||
      rule.triggers.length > 1 || (trigger && trigger.id !== "schedule" && trigger.id !== "agent") ||
      (trigger?.id === "agent" && status !== "done") ||
      (trigger?.id === "schedule" && (!scheduleKey || typeof cfg[scheduleKey] !== "string" ||
        ["cron", "preset", "value", "every", "once", "at"].filter((key) => cfg[key] != null).length !== 1)) ||
      !results.some((sink) => sink.id === "inbox") ||
      (data.triggers != null && data.trigger != null) || (data.results != null && data.sinks != null)) {
    return { draft: null };
  }
  return {
    raw,
    rule,
    scheduleKey,
    draft: {
      name: rule.name,
      enabled: rule.enabled,
      trigger: trigger?.id ?? "manual",
      scheduleMode: scheduleKey === "every" ? "every" : ["once", "at"].includes(scheduleKey) ? "once" : "cron",
      schedule: String(cfg[scheduleKey] ?? "@weekdays"),
      timezone: String(cfg.timezone ?? ""),
      grace: String(cfg.grace ?? ""),
      agentSpace: fieldList(cfg.space),
      agentApps: fieldList(cfg.app),
      actionType: agent ? "agent" : "template",
      bot: String(action.cfg.bot ?? (agent ? "reviewer" : "")),
      agent,
      folder: String(target.folder ?? ""),
      instructions: rule.body,
      worktree: target.worktree === true || target.worktree === "per-run",
      precheck: rule.precheck ?? "",
      cooldown: String(guards.cooldown ?? ""),
      maxPerDay: String(guards.max_per_day ?? ""),
      notify: results.some((sink) => sink.id === "notify"),
    },
  };
}

export function validateDraft(draft, parser) {
  const errors = {};
  if (!draft.name.trim()) errors.name = "Enter a name for this automation.";
  if (draft.actionType === "agent") {
    if (!validAgent(draft.agent)) errors.agent = "Choose an installed agent.";
  } else if (!draft.bot.trim()) {
    errors.bot = "Enter a bot template name.";
  }
  if (draft.trigger === "schedule") {
    const schedule = draft.schedule.trim();
    if (draft.scheduleMode === "cron") {
      try {
        if (!schedule) throw new Error();
        parser?.parseCron(schedule);
      } catch {
        errors.schedule = "Enter a preset such as @weekdays or a valid five-part cron expression.";
      }
    } else if (draft.scheduleMode === "every" && !validDuration(schedule)) {
      errors.schedule = "Enter an interval such as 30m or 2h.";
    } else if (draft.scheduleMode === "once" && (!schedule || !Number.isFinite(Date.parse(schedule)))) {
      errors.schedule = "Enter a date and time, such as 2027-01-20T09:00:00+05:30.";
    }
    if (draft.scheduleMode === "cron" && draft.timezone.trim()) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: draft.timezone.trim() });
      } catch {
        errors.timezone = "Enter a timezone such as America/New_York or leave it blank.";
      }
    }
    if (draft.grace.trim() && !validDuration(draft.grace)) errors.grace = "Enter a duration such as 15m or 2h.";
  }
  if (draft.cooldown.trim() && !validDuration(draft.cooldown)) errors.cooldown = "Enter a duration such as 15m or 1h.";
  if (draft.maxPerDay.trim() && (!/^\d+$/.test(draft.maxPerDay.trim()) || !Number.isSafeInteger(Number(draft.maxPerDay)) || Number(draft.maxPerDay) < 1)) {
    errors.maxPerDay = "Enter a positive whole number or leave it blank.";
  }
  return errors;
}

function validDuration(text) {
  const value = text.trim();
  return /^(?:\d+(?:\.\d+)?\s*(?:ms|sec|s|min|m|hr|h|d|w)\s*)+$/i.test(value) && /[1-9]/.test(value);
}

function listInput(text) {
  return text.split(",").map((item) => item.trim()).filter(Boolean);
}

function updateTrimmed(config, key, value) {
  if (value.trim()) config[key] = value.trim();
  else delete config[key];
}

function updateList(config, key, value) {
  const items = listInput(value);
  if (items.length > 1) config[key] = items;
  else if (items.length === 1) config[key] = items[0];
  else delete config[key];
}

function encode(value) {
  // The runner's flow-map syntax requires a space after the colon.
  if (Array.isArray(value)) return `[${value.map(encode).join(", ")}]`;
  if (value && typeof value === "object") {
    return `{ ${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${encode(item)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

function updateTriggers(draft, original, changed) {
  if (draft.trigger === "manual") return [];
  const sameTrigger = original?.draft.trigger === draft.trigger;
  const cfg = sameTrigger ? { ...original.rule.triggers[0].cfg } : {};
  if (draft.trigger === "schedule") {
    if (!sameTrigger || changed("scheduleMode", "schedule")) {
      for (const key of ["cron", "preset", "value", "every", "once", "at"]) delete cfg[key];
      const key = sameTrigger && !changed("scheduleMode") ? original.scheduleKey : draft.scheduleMode;
      cfg[key] = draft.schedule.trim();
    }
    if (draft.scheduleMode !== "cron") delete cfg.timezone;
    else if (changed("timezone") || !sameTrigger) updateTrimmed(cfg, "timezone", draft.timezone);
    if (changed("grace") || !sameTrigger) updateTrimmed(cfg, "grace", draft.grace);
  } else {
    if (!sameTrigger) cfg.status = "done";
    if (changed("agentSpace") || !sameTrigger) updateList(cfg, "space", draft.agentSpace);
    if (changed("agentApps") || !sameTrigger) updateList(cfg, "app", draft.agentApps);
  }
  return [{ [draft.trigger]: cfg }];
}

function replaceFields(raw, fields, instructions) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const end = lines.indexOf("---", 1);
  const frontmatter = lines.slice(1, end);
  const remaining = new Map(fields);
  const output = [];
  for (let i = 0; i < frontmatter.length; i++) {
    const line = frontmatter[i];
    const key = /^([\w-]+):(?:\s|$)/.exec(line)?.[1];
    if (!remaining.has(key)) {
      output.push(line);
      continue;
    }
    output.push(`${key}: ${encode(remaining.get(key))}`);
    remaining.delete(key);
    // A comment or blank line can interrupt a nested YAML value.
    for (let j = i + 1; j < frontmatter.length && !/^[\w-]+:/.test(frontmatter[j]); j++) {
      const oldLine = frontmatter[j];
      if (!oldLine.trim() || oldLine.trimStart().startsWith("#")) output.push(oldLine);
      i = j;
    }
  }
  for (const [key, value] of remaining) output.push(`${key}: ${encode(value)}`);
  const body = instructions === undefined
    ? lines.slice(end + 1)
    : ["", ...instructions.trim().split(/\r?\n/), ""];
  return ["---", ...output, "---", ...body].join(eol);
}

export function renderMarkdown(draft, original) {
  const changed = (...keys) => keys.some((key) => !original || draft[key] !== original.draft[key]);
  const rule = original?.rule;
  const raw = rule?.rawFrontmatter ?? {};
  const fields = new Map();
  if (changed("name")) fields.set("name", draft.name.trim());
  if (changed("enabled")) fields.set("enabled", draft.enabled);
  const triggerFields = draft.trigger === "schedule" ? ["scheduleMode", "schedule", "timezone", "grace"] :
    draft.trigger === "agent" ? ["agentSpace", "agentApps"] : [];
  if (changed("trigger", ...triggerFields)) {
    fields.set("trigger" in raw ? "trigger" : "triggers", updateTriggers(draft, original, changed));
  }
  const actionChanged = draft.actionType === "agent"
    ? JSON.stringify(draft.agent) !== JSON.stringify(original?.draft.agent)
    : changed("bot");
  if (changed("actionType") || actionChanged) {
    const action = { ...rule?.action.cfg };
    if (draft.actionType === "agent") {
      delete action.bot;
      delete action.session;
      action.kind = "bot";
      action.agent = draft.agent;
    } else {
      delete action.agent;
      action.bot = draft.bot.trim();
    }
    fields.set("action", action);
  }
  if (changed("folder", "worktree")) {
    const target = { ...rule?.target };
    if (changed("folder")) updateTrimmed(target, "folder", draft.folder);
    if (changed("worktree")) target.worktree = draft.worktree ? "per-run" : "none";
    fields.set("target", target);
  }
  if (changed("precheck") && (original || draft.precheck.trim())) fields.set("precheck", draft.precheck.trim() || null);
  if (changed("cooldown", "maxPerDay")) {
    const guards = { ...rule?.guards };
    if (changed("cooldown")) updateTrimmed(guards, "cooldown", draft.cooldown);
    if (changed("maxPerDay")) {
      if (draft.maxPerDay.trim()) guards.max_per_day = Number(draft.maxPerDay);
      else delete guards.max_per_day;
    }
    if (original || Object.keys(guards).length) fields.set("guards", guards);
  }
  if (changed("notify")) {
    const sinks = (rule?.results ?? [{ id: "inbox", cfg: {} }]).filter((sink) => sink.id !== "notify");
    if (draft.notify) sinks.push({ id: "notify", cfg: {} });
    fields.set("sinks" in raw ? "sinks" : "results", sinks.map(({ id, cfg }) => Object.keys(cfg).length ? { [id]: cfg } : id));
  }
  return replaceFields(original?.raw ?? "---\n---\n", fields, changed("instructions") ? draft.instructions : undefined);
}
