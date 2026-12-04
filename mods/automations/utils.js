import { appHome, home, layout, exec, run, readTextFile, notify, focused, spaces } from "herdr";
import * as fs from "fs/promises";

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

export async function readRunnerState() {
  try {
    const raw = await readTextFile(`${dataDir()}/state.json`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function isRunnerAlive(state) {
  if (!state?.heartbeatAt) return false;
  return Date.now() - state.heartbeatAt < 35_000;
}

export async function sendRunnerCommand(cmd) {
  const line = JSON.stringify({ id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), ...cmd }) + "\n";
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.appendFile(`${dataDir()}/commands.jsonl`, line, "utf8");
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

export async function createStarterAutomation() {
  await fs.mkdir(automationsDir(), { recursive: true });
  let idx = 1;
  let id = "new-automation";
  let file = `${automationsDir()}/${id}.md`;
  while ((await readTextFile(file)) !== null) {
    idx++;
    id = `new-automation-${idx}`;
    file = `${automationsDir()}/${id}.md`;
  }
  const activeSpace = spaces().find((s) => s.active);
  const folder = activeSpace?.folder || "~/";
  const starter = `---
name: New automation${idx > 1 ? ` ${idx}` : ""}
enabled: false
triggers:
  - schedule: { cron: "0 9 * * 1-5", timezone: Asia/Kolkata, grace: 4h }
action: { bot: reviewer, session: fresh }
target: { folder: ${folder}, worktree: per-run, machine: null }
guards: { cooldown: 1h, max_per_day: 3, chain_depth: 2 }
results: [inbox, notify]
---
Inspect the repository and report anything actionable.
If there is nothing worth acting on, write \`STATUS: nothing\` to \`$HERDR_RUN_DIR/result.md\` and stop.
`;
  await fs.writeFile(file, starter, "utf8");
  await sendRunnerCommand({ type: "reload" }).catch(() => {});
  openFileInPane(file, `${id}.md`);
  notify({ title: "Created starter automation", body: `${id}.md`, level: "info", timeout: 2500 });
  return file;
}

export async function runLaunchAgentCli(action) {
  const script = `${automationsDir()}/lib/launchagent.ts`;
  const r = await exec("bun", ["run", script, action], { timeout: 20_000 });
  try {
    return JSON.parse(r.stdout || "{}");
  } catch {
    return { ok: r.code === 0, error: r.stderr || r.stdout };
  }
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
        if (tr.cfg?.cron) return String(tr.cfg.cron);
        if (tr.cfg?.every) return `every ${tr.cfg.every}`;
        if (tr.cfg?.once || tr.cfg?.at) return `once ${String(tr.cfg.once || tr.cfg.at).slice(0, 16)}`;
        if (tr.cfg?.preset || tr.cfg?.value) return String(tr.cfg.preset || tr.cfg.value);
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
