import { appHome, home, layout, exec, run, readTextFile, focused, panes, spaces } from "herdr";
import * as fs from "fs/promises";
import { DAYS, readRecurringSchedule, WEEKDAYS } from "./schedule-form.js";
import { withInboxState } from "./inbox-model.js";

export const ICON = (name) => `mods/automations/icons/${name}.svg`;
export const CHROME_ICON = (name) => `mods/workspace-chrome/${name}.svg`;

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

export function isNarrow() {
  return (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
}

export function dataDir() {
  return `${appHome()}/data/automations`;
}

export function automationsDir() {
  return `${appHome()}/automations`;
}

export function botsDir() {
  return `${appHome()}/bots`;
}

export function templatesDir() {
  return `${home()}/.config/herdr-core/templates`;
}

/** The runner's liveness file: rewritten every 10s, outside `dataDir()` so folder watches stay quiet. */
export function heartbeatFile() {
  return `${appHome()}/data/automations-heartbeat`;
}

export function inboxStateFile() {
  return `${dataDir()}/inbox-state.json`;
}

/**
 * The runner's snapshot with its freshest heartbeat and inbox flags. The runner rewrites
 * state.json only when something in it changes and keeps its liveness in `heartbeatFile()`;
 * the sidebar writes the inbox flags itself, so they can be newer than the snapshot.
 */
export async function readRunnerState() {
  try {
    const [raw, beat, inboxRaw] = await Promise.all([
      readTextFile(`${dataDir()}/state.json`),
      readTextFile(heartbeatFile()).catch(() => null),
      readTextFile(inboxStateFile()).catch(() => null),
    ]);
    if (!raw) return null;
    let inbox = null;
    try {
      inbox = inboxRaw ? JSON.parse(inboxRaw) : null;
    } catch {}
    const state = withInboxState(JSON.parse(raw), inbox);
    const at = Number(beat);
    if (state && Number.isFinite(at) && at > (state.heartbeatAt ?? 0)) state.heartbeatAt = at;
    return state;
  } catch {
    return null;
  }
}

/** What a view of the runner shows: equal keys need no redraw (a newer heartbeat alone doesn't). */
export function runnerStateKey(state) {
  if (!state) return "null";
  const { heartbeatAt: _beat, ...rest } = state;
  return `${isRunnerAlive(state)}|${JSON.stringify(rest)}`;
}

export function isRunnerAlive(state) {
  if (!state?.heartbeatAt) return false;
  return Date.now() - state.heartbeatAt < 35_000;
}

export async function sendRunnerCommand(cmd) {
  const line = JSON.stringify({ id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), ...cmd }) + "\n";
  await fs.mkdir(dataDir(), { recursive: true });
  const result = await exec(await bunCommand(), [
    "-e",
    'await require("node:fs/promises").appendFile(process.argv[1], process.argv[2], "utf8")',
    `${dataDir()}/commands.jsonl`,
    line,
  ]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not send the runner command.");
}

/** Marks a run "read", or archives ("archive") or restores ("unarchive") it, without the runner. */
export async function changeInbox(runId, change) {
  const script = `${appHome()}/mods/automations/inbox-storage.js`;
  const result = await exec(await bunCommand(), ["run", script, inboxStateFile(), runId, change]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not update the inbox.");
}

export async function toggleAutomationEnabled(file, nextEnabled) {
  const raw = await readTextFile(file);
  if (raw === null) throw new Error("Automation file not found");
  const normalized = raw.replace(/\r\n/g, "\n");
  let updated;
  if (!normalized.startsWith("---\n")) {
    updated = `---\nenabled: ${nextEnabled}\n---\n${normalized}`;
  } else {
    const endIdx = normalized.indexOf("\n---", 3);
    if (endIdx === -1) {
      updated = normalized;
    } else {
      const head = normalized.slice(4, endIdx);
      const rest = normalized.slice(endIdx);
      if (/^enabled\s*:/m.test(head)) {
        updated = `---\n${head.replace(/^enabled\s*:.*$/m, `enabled: ${nextEnabled}`)}${rest}`;
      } else {
        updated = `---\nenabled: ${nextEnabled}\n${head}${rest}`;
      }
    }
  }
  await fs.writeFile(file, updated, "utf8");
  await sendRunnerCommand({ type: "reload" });
}

export function openFileInPane(file, title) {
  const f = focused();
  const props = { editFile: file, title: title || file.split("/").pop() };
  if (f?.pane) {
    run("pane.split", { direction: "right", pane: f.pane, mod: "automations", props });
  } else {
    run("tab.new", { name: props.title, mod: "automations", props });
  }
}

export function openAutomationForm(file, name) {
  const title = file ? `Edit ${name}` : "New automation";
  run("tab.new", {
    name: title,
    mod: "automations",
    props: { automationForm: true, ruleFile: file?.split("/").pop(), title },
  });
}

export async function bunCommand() {
  for (const candidate of [`${home()}/.bun/bin/bun`, "/opt/homebrew/bin/bun", "/usr/local/bin/bun"]) {
    if (await fs.exists(candidate)) return candidate;
  }
  return "bun";
}

export async function automationFiles(operation, argument) {
  const script = `${appHome()}/mods/automations/form-storage.js`;
  const result = await exec(await bunCommand(), ["run", script, operation, automationsDir(), ...(argument ? [argument] : [])]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not access automation files.");
  return JSON.parse(result.stdout);
}

// Hands a request to a Bun script as a temporary JSON file, so text never goes through argv.
async function withRequestFile(request, use) {
  const dir = dataDir();
  const file = `${dir}/.draft-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(file, JSON.stringify(request), "utf8");
    return await use(file);
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}

export function writeAutomationForm(operation, request) {
  return withRequestFile(request, (file) => automationFiles(operation, file));
}

export function openBotForm(id) {
  const title = id ? `Edit ${id}` : "New bot";
  run("tab.new", { name: title, mod: "automations", props: { botForm: true, botId: id, title } });
}

async function botScript(operation, argument) {
  const script = `${appHome()}/mods/automations/bot-storage.js`;
  const result = await exec(await bunCommand(), ["run", script, operation, templatesDir(), botsDir(), argument]);
  if (result.code !== 0) throw new Error(result.stderr?.trim() || "Could not access the bot files.");
  return JSON.parse(result.stdout);
}

export const readBotFile = (id) => botScript("read", id);
export const writeBotForm = (operation, request) => withRequestFile(request, (file) => botScript(operation, file));

export async function runLaunchAgentCli(action) {
  const script = `${automationsDir()}/lib/launchagent.ts`;
  const r = await exec(await bunCommand(), ["run", script, action], { timeout: 20_000 });
  try {
    return JSON.parse(r.stdout || "{}");
  } catch {
    return { ok: r.code === 0, error: r.stderr || r.stdout };
  }
}

/**
 * Where a run lives, in the names the person sees: "core › 8". Looks up the run's tab by id,
 * else by the pane holding its terminal (the tab may have moved). Null when neither is open.
 */
export function runLocation(run) {
  if (!run) return null;
  const all = spaces() ?? [];
  let tabId = run.tab;
  if (run.terminal) {
    const pane = (panes() ?? []).find((p) => p.terminal === run.terminal);
    if (pane?.tab) tabId = pane.tab;
  }
  for (const space of all) {
    const tab = (space.tabs ?? []).find((t) => t.id === tabId);
    if (tab) return { space: space.name, tab: tab.name, label: `${space.name} › ${tab.name}` };
  }
  const space = run.space ? all.find((s) => s.id === run.space) : null;
  return space ? { space: space.name, tab: null, label: space.name } : null;
}

/** A folder for a one-line label: "~/projects/gamersberg-core" → "gamersberg-core". */
export function shortFolder(dir) {
  if (!dir) return "";
  return String(dir).replace(/\/+$/, "").split("/").pop() || dir;
}

export function relativeTime(ms) {
  if (!ms) return "";
  const diff = Math.max(0, Date.now() - ms);
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

export function countdown(targetMs) {
  if (!targetMs) return "";
  const diff = targetMs - Date.now();
  if (diff <= 0) return "due";
  const min = Math.ceil(diff / 60_000);
  if (min < 60) return `in ${min}m`;
  const hr = Math.floor(min / 60);
  const rem = min % 60;
  if (hr < 24) return rem > 0 ? `in ${hr}h ${rem}m` : `in ${hr}h`;
  const days = Math.floor(hr / 24);
  return `in ${days}d ${hr % 24}h`;
}

export function formatDuration(ms) {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

export function describeTriggers(triggers) {
  if (!Array.isArray(triggers) || triggers.length === 0) return "Manual only";
  return triggers
    .map((tr) => {
      if (tr.id === "schedule") {
        if (tr.cfg?.every) return `every ${tr.cfg.every}`;
        if (tr.cfg?.once || tr.cfg?.at) return `once ${String(tr.cfg.once || tr.cfg.at).slice(0, 16)}`;
        const expr = tr.cfg?.cron || tr.cfg?.preset || tr.cfg?.value;
        if (expr) {
          const schedule = readRecurringSchedule(String(expr));
          if (!schedule) return String(expr);
          const { days, time, period } = schedule;
          const dayLabel = days.length === 7 ? "Daily" :
            days.join() === WEEKDAYS.join() ? "Weekdays" : days.map((day) => DAYS[day][0]).join(", ");
          return `${dayLabel} at ${time} ${period}`;
        }
        return "schedule";
      }
      if (tr.id === "agent") {
        const st = tr.cfg?.status || "done";
        const sp = tr.cfg?.space ? ` · ${tr.cfg.space}` : "";
        return `on agent ${st}${sp}`;
      }
      return tr.id;
    })
    .join(", ");
}

export function outcomeMeta(t, status) {
  switch (status) {
    case "needs-you":
      return { color: t.blocked, label: "Needs you", short: "!" };
    case "report":
      return { color: t.done ?? t.ansi2, label: "Report", short: "●" };
    case "error":
      return { color: t.ansi1 ?? t.blocked, label: "Failed", short: "×" };
    case "killed":
      return { color: t.ansi3 ?? t.blocked, label: "Stopped", short: "■" };
    case "nothing":
      return { color: t.dim, label: "Nothing", short: "○" };
    case "skipped":
      return { color: t.dim, label: "Skipped", short: "–" };
    default:
      return { color: t.dim, label: "Idle", short: "·" };
  }
}
