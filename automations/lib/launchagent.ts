// Manages the per-user macOS LaunchAgent (`~/Library/LaunchAgents/dev.herdr.runner.plist`)
// and the fallback kept `hc` terminal runner mode when "Run when Herdr is closed" is off.

import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { APP_HOME, HOME, enrichedEnv, runExec, runHc } from "./hc.ts";

export const LABEL = "dev.herdr.runner";
export const PLIST_PATH = path.join(HOME, "Library", "LaunchAgents", `${LABEL}.plist`);
export const RUNNER_SCRIPT = path.join(APP_HOME, "automations", "runner.ts");
export const DATA_DIR = path.join(APP_HOME, "data", "automations");

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function resolveBunPath(): Promise<string> {
  if (process.execPath && path.basename(process.execPath).startsWith("bun")) {
    return process.execPath;
  }
  const candidates = [
    path.join(HOME, ".bun", "bin", "bun"),
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
  ];
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {}
  }
  return "bun";
}

export async function generatePlistXml(): Promise<string> {
  const bunPath = await resolveBunPath();
  const env = enrichedEnv();
  const logOut = path.join(DATA_DIR, "runner.log");
  const logErr = path.join(DATA_DIR, "runner.err.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(bunPath)}</string>
    <string>run</string>
    <string>${xmlEscape(RUNNER_SCRIPT)}</string>
    <string>--mode=launchagent</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(APP_HOME)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key>
    <string>${xmlEscape(HOME)}</string>
    <key>PATH</key>
    <string>${xmlEscape(env.PATH)}</string>
    <key>HERDR_APP_HOME</key>
    <string>${xmlEscape(APP_HOME)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(logOut)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(logErr)}</string>
</dict>
</plist>
`;
}

function uid(): string {
  return String(typeof process.getuid === "function" ? process.getuid() : 501);
}

export async function isLaunchAgentInstalled(): Promise<boolean> {
  try {
    await fs.access(PLIST_PATH);
    return true;
  } catch {
    return false;
  }
}

export async function isLaunchAgentLoaded(): Promise<boolean> {
  if (os.platform() !== "darwin") return false;
  const r = await runExec("launchctl", ["print", `gui/${uid()}/${LABEL}`], { timeout: 5_000 });
  return r.code === 0;
}

export async function stopLocalRunner(): Promise<void> {
  try {
    const pidFile = path.join(DATA_DIR, "runner.pid");
    const raw = (await fs.readFile(pidFile, "utf8")).trim();
    const pid = Number(raw);
    if (Number.isInteger(pid) && pid > 1) {
      try { process.kill(pid, "SIGTERM"); } catch {}
    }
  } catch {}
  try {
    const ls = await runHc(["ls", "--json"], { timeout: 8_000 });
    if (ls.code === 0) {
      const parsed = JSON.parse(ls.stdout || "{}");
      for (const t of parsed.terminals || []) {
        if (t.name === "herdr-runner") {
          await runHc(["kill", t.address], { timeout: 8_000 });
        }
      }
    }
  } catch {}
}

export async function installLaunchAgent(): Promise<{ ok: boolean; error?: string }> {
  if (os.platform() !== "darwin") {
    return { ok: false, error: "LaunchAgent is only supported on macOS" };
  }
  await fs.mkdir(path.dirname(PLIST_PATH), { recursive: true });
  await fs.mkdir(DATA_DIR, { recursive: true });
  await stopLocalRunner();
  // Unload existing if present
  await runExec("launchctl", ["bootout", `gui/${uid()}/${LABEL}`], { timeout: 10_000 });
  const xml = await generatePlistXml();
  await fs.writeFile(PLIST_PATH, xml, "utf8");
  const boot = await runExec("launchctl", ["bootstrap", `gui/${uid()}`, PLIST_PATH], { timeout: 10_000 });
  if (boot.code !== 0) {
    // Fallback to legacy load if bootstrap rejected
    const load = await runExec("launchctl", ["load", "-w", PLIST_PATH], { timeout: 10_000 });
    if (load.code !== 0) {
      return { ok: false, error: boot.stderr || load.stderr || "launchctl failed" };
    }
  }
  return { ok: true };
}

export async function removeLaunchAgent(): Promise<{ ok: boolean; error?: string }> {
  if (os.platform() === "darwin") {
    await runExec("launchctl", ["bootout", `gui/${uid()}/${LABEL}`], { timeout: 10_000 });
    await runExec("launchctl", ["unload", "-w", PLIST_PATH], { timeout: 10_000 });
  }
  try {
    await fs.unlink(PLIST_PATH);
  } catch {}
  return { ok: true };
}

// Start the runner as a kept `hc` terminal (when "Run when Herdr is closed" is OFF)
export async function startLocalRunner(): Promise<{ ok: boolean; error?: string }> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const bunPath = await resolveBunPath();
  // Ensure hc server is up
  await runHc(["server", "start"], { timeout: 10_000 });
  await stopLocalRunner();
  const r = await runHc([
    "run", "--bg", "--keep", "--no-parent", "--no-notify",
    "--name", "herdr-runner",
    "--label", "herdr.runner=true",
    "--cwd", APP_HOME,
    "--", bunPath, "run", RUNNER_SCRIPT, "--mode=terminal",
  ], { timeout: 15_000 });
  if (r.code !== 0) {
    return { ok: false, error: r.stderr || r.stdout || "Failed to start local runner" };
  }
  return { ok: true };
}

// Allow CLI invocation from UI mods: `bun launchagent.ts <cmd>`
if (import.meta.main) {
  const cmd = process.argv[2] || "status";
  if (cmd === "status") {
    const [installed, loaded] = await Promise.all([isLaunchAgentInstalled(), isLaunchAgentLoaded()]);
    console.log(JSON.stringify({ installed, loaded, plist: PLIST_PATH }));
  } else if (cmd === "install") {
    const res = await installLaunchAgent();
    console.log(JSON.stringify(res));
    if (!res.ok) process.exit(1);
  } else if (cmd === "remove") {
    const res = await removeLaunchAgent();
    // Switch to local kept hc terminal runner so automations keep working while Herdr is open
    const local = await startLocalRunner();
    console.log(JSON.stringify({ removed: res.ok, localStarted: local.ok, error: res.error || local.error }));
  } else if (cmd === "start") {
    const installed = await isLaunchAgentInstalled();
    const res = installed ? await installLaunchAgent() : await startLocalRunner();
    console.log(JSON.stringify(res));
    if (!res.ok) process.exit(1);
  } else if (cmd === "stop") {
    await stopLocalRunner();
    console.log(JSON.stringify({ ok: true }));
  }
}
