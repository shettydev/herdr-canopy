// Which TCP ports are listening on this computer and which Herdr terminal
// started each one. Pure: ports-ui.js runs the commands, these read what they print.
// Tests: tests/canopy-status-ports.test.js.
//
// Linux: /proc/net/tcp* for a cheap "did anything change" check, `ss -ltnpH`
// for listeners, /proc/<pid> for each listener's environment and parent chain.
// macOS: `lsof -F` for listeners, `ps` for command lines and the process tree.

// Facts about each process on Linux: its HC_TERMINAL_ID / HC_TERMINAL_SOCKET
// (every process started in a herdr-core terminal inherits them), its command
// line, and its parent chain ("up"), used when the environment was cleared.
export const PROC_SCRIPT = `for p; do
  printf 'pid %s\\n' "$p"
  tr '\\0' '\\n' 2>/dev/null < /proc/$p/environ | grep -E '^HC_TERMINAL_(ID|SOCKET)='
  printf 'cmd '; tr '\\0' ' ' 2>/dev/null < /proc/$p/cmdline | head -c 4000; echo
  q=$p; a=""; i=0
  while [ $i -lt 40 ]; do
    read -r s 2>/dev/null < /proc/$q/stat || break
    q=\${s##*) }; q=\${q#* }; q=\${q%% *}
    [ -n "$q" ] && [ "$q" -gt 1 ] 2>/dev/null || break
    a="$a $q"; i=$((i+1))
  done
  printf 'up%s\\n' "$a"
done`;

// Processes that run someone else's program: name them after the program.
const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3", "ruby", "php", "java", "dotnet"]);

// Ports people know by number, for listeners whose process we can't see (root, Docker).
const WELL_KNOWN = { 22: "ssh", 53: "dns", 80: "http", 443: "https", 631: "printing", 3306: "mysql", 5432: "postgres", 6379: "redis", 9042: "scylla", 27017: "mongodb" };

// Docker Desktop's and Docker's port forwarders: the container is the useful name.
const DOCKER_PROC = /^(com\.docker\.|vpnkit|docker-proxy)/;

/**
 * A fingerprint of the listening sockets in /proc/net/tcp and tcp6: their ports
 * and inodes. It changes whenever a listener starts or stops, which is when the
 * expensive scan (ss -p, which reads every process's sockets) is worth running.
 */
export function listenSignature(text) {
  const out = [];
  for (const line of (text ?? "").split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f[3] !== "0A" || !f[1]?.includes(":")) continue;
    out.push(`${parseInt(f[1].split(":")[1], 16)}/${f[9]}`);
  }
  return out.sort().join(" ");
}

/** The same fingerprint for listeners already parsed (macOS has no /proc). */
export function listenerSignature(listeners) {
  return listeners.map((l) => `${l.pid ?? "-"}:${l.host}:${l.port}`).sort().join(" ");
}

/** `ss -ltnpH` lines as { host, port, pid, comm } (pid and comm null when the process isn't ours). */
export function parseSs(text) {
  const out = [];
  for (const line of (text ?? "").split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f[0] !== "LISTEN" || !f[3]) continue;
    const at = f[3].lastIndexOf(":");
    const port = Number(f[3].slice(at + 1));
    if (!Number.isInteger(port) || port <= 0) continue;
    const proc = /users:\(\("((?:[^"\\]|\\.)*)",pid=(\d+)/.exec(line);
    out.push({ host: f[3].slice(0, at).replace(/%.*$/, ""), port, pid: proc ? Number(proc[2]) : null, comm: proc ? proc[1] : null });
  }
  return out;
}

/**
 * `lsof -nP -iTCP -sTCP:LISTEN -F pcn` as { host, port, pid, comm }. Field
 * output is one field per line: p<pid>, c<command>, f<fd>, n<host:port>.
 */
export function parseLsof(text) {
  const out = [];
  let pid = null, comm = null;
  for (const line of (text ?? "").split("\n")) {
    const tag = line[0], value = line.slice(1);
    if (tag === "p") { pid = Number(value) || null; comm = null; }
    else if (tag === "c") comm = value || null;
    else if (tag === "n") {
      const at = value.lastIndexOf(":");
      const port = Number(value.slice(at + 1));
      if (at < 0 || !Number.isInteger(port) || port <= 0) continue;
      out.push({ host: value.slice(0, at).replace(/%.*$/, ""), port, pid, comm });
    }
  }
  return out;
}

/** PROC_SCRIPT's output as pid -> { terminal, socket, cmd, up: [ancestor pids] }. */
export function parseProcs(text) {
  const out = new Map();
  let cur = null;
  for (const line of (text ?? "").split("\n")) {
    if (line.startsWith("pid ")) { cur = { terminal: null, socket: null, cmd: "", up: [] }; out.set(Number(line.slice(4)), cur); }
    else if (!cur) continue;
    else if (line.startsWith("HC_TERMINAL_ID=")) cur.terminal = line.slice(15) || null;
    else if (line.startsWith("HC_TERMINAL_SOCKET=")) cur.socket = line.slice(19) || null;
    else if (line.startsWith("cmd ")) cur.cmd = line.slice(4).trim();
    else if (line.startsWith("up")) cur.up = line.slice(2).trim().split(/\s+/).filter(Boolean).map(Number);
  }
  return out;
}

/**
 * macOS process facts from `ps -A -o pid=,ppid=` (the tree) and
 * `ps -ww -o pid=,command= -p ...` (command lines), in parseProcs' shape. The
 * environment of another process isn't readable there, so a server is placed by
 * its parent chain alone and "left running" can't be told from "other".
 */
export function parsePsTree(treeText, cmdText, pids) {
  const parent = new Map();
  for (const line of (treeText ?? "").split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid) parent.set(pid, ppid);
  }
  const cmds = new Map();
  for (const line of (cmdText ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m) cmds.set(Number(m[1]), m[2].trim());
  }
  const out = new Map();
  for (const pid of pids) {
    const up = [];
    for (let q = parent.get(pid); q && q > 1 && up.length < 40; q = parent.get(q)) up.push(q);
    out.set(pid, { terminal: null, socket: null, cmd: cmds.get(pid) ?? "", up });
  }
  return out;
}

/** `docker ps --format '{{.Names}}\t{{.Ports}}'` as host port -> container name. */
export function parseDocker(text) {
  const out = new Map();
  for (const line of (text ?? "").split("\n")) {
    const [name, ports] = line.split("\t");
    if (!name || !ports) continue;
    for (const m of ports.matchAll(/:(\d+)->/g)) out.set(Number(m[1]), name.trim());
  }
  return out;
}

/** Whether a scan should ask Docker for container names. */
export const needsDocker = (listeners) => listeners.some((l) => l.pid == null || DOCKER_PROC.test(l.comm ?? ""));

// Interpreter options that take the next argument as their value (node -r hook.js).
const VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-W", "-X"]);

// A script's everyday name: the package for anything under node_modules
// (".bin/vite" is vite, "ts-node-dev/lib/wrap.js" is ts-node-dev), else its file name.
function scriptName(path) {
  const at = path.lastIndexOf("node_modules/");
  if (at < 0) return path.split("/").pop();
  const [first, second] = path.slice(at + 13).split("/");
  return first === ".bin" ? second : first.startsWith("@") && second ? `${first}/${second}` : first;
}

/**
 * What to call a listener: the program, not its interpreter ("vite", not
 * "node"), with its first argument when it has one ("react-native start"), and
 * the whole name when ss cut it at 15 characters.
 */
export function processLabel(comm, cmd) {
  const argv = (cmd ?? "").split(/\s+/).filter(Boolean);
  const base = (p) => p.split("/").pop().replace(/\.(m?js|cjs|ts|py|rb|php|jar)$/, "");
  // macOS lsof reports interpreters by version too ("python3.12", "node22").
  const interp = comm && [...INTERPRETERS].find((i) => comm === i || new RegExp(`^${i}[\\d.]+$`).test(comm));
  if (interp) {
    if (interp === "java") {
      const main = argv.find((a) => /^[a-z][\w$]*(\.[\w$]+)+$/.test(a) && /\.[A-Z][\w$]*$/.test(a));
      if (main) return main.split(".").pop();
      const jar = argv.indexOf("-jar");
      return jar >= 0 && argv[jar + 1] ? base(argv[jar + 1]) : comm;
    }
    // The script (or -m module), past the interpreter's own options and their values,
    // and the word right after it when that's a subcommand or entry file, not an option.
    let name = null, next = null;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "-e" || a === "--eval" || a === "-c") return comm;
      if (VALUE_FLAGS.has(a)) { i++; continue; }
      if (a === "-m" && argv[i + 1]) { name = argv[i + 1]; next = argv[i + 2]; break; }
      if (a.startsWith("-")) continue;
      name = scriptName(a); next = argv[i + 1];
      break;
    }
    if (!name) return comm;
    return next && !next.startsWith("-") && !/^\d+$/.test(next) ? `${name} ${next}` : name;
  }
  // ss shows at most 15 characters of the process name; a self-titled process
  // ("next-server (v14.2.35)") has the rest in its command line.
  if (comm && comm.length >= 15 && cmd?.startsWith(comm)) return cmd.trim();
  return comm ?? null;
}

const LOOPBACK = /^(127\.|\[::1\]|\[::ffff:127\.|localhost|::1$)/;

/**
 * One entry per listening process and port (both IPv4 and IPv6 listeners are
 * one row): { key, port, pid, label, cmd, network, docker, terminal, socket, up }.
 * `network` is true when other devices can reach it (not loopback only).
 */
export function collect(listeners, procs, docker = new Map()) {
  const byKey = new Map();
  for (const l of listeners) {
    const key = `${l.pid ?? "-"}:${l.port}`;
    let e = byKey.get(key);
    if (!e) {
      const p = l.pid != null ? procs.get(l.pid) : null;
      const container = docker.get(l.port) ?? null;
      const forwarded = container && (l.pid == null || DOCKER_PROC.test(l.comm ?? ""));
      e = {
        key, port: l.port, pid: l.pid,
        label: (forwarded ? container : processLabel(l.comm, p?.cmd)) ?? container ?? WELL_KNOWN[l.port] ?? null,
        cmd: p?.cmd || null, network: false, docker: forwarded ? container : null,
        terminal: p?.terminal ?? null, socket: p?.socket ?? null, up: p?.up ?? [],
      };
      byKey.set(key, e);
    }
    if (!LOOPBACK.test(l.host)) e.network = true;
  }
  return [...byKey.values()].sort((a, b) => a.port - b.port);
}

/**
 * Where each port came from, given Herdr's terminals():
 * - `space`: started in a live terminal of a space (sub-agents count as their
 *   parent's, which has the space labels).
 * - `left`: started in a Herdr terminal that has since closed: left running.
 * - `other`: anything else on the computer.
 * Adds { kind, terminal, owner, space, tab, agent } to each entry.
 */
export function attribute(ports, terms) {
  const live = new Map(terms.filter((t) => t.state === "live").map((t) => [t.address, t]));
  const byPid = new Map([...live.values()].filter((t) => t.pid).map((t) => [t.pid, t]));
  const labelled = (t) => {
    for (let i = 0; t && i < 20; i++, t = live.get(t.parent)) if (t.labels?.["herdr.space"]) return t;
    return null;
  };
  return ports.map((p) => {
    let term = p.terminal ? live.get(p.terminal) : null;
    if (!term) term = [p.pid, ...p.up].map((pid) => byPid.get(pid)).find(Boolean) ?? null;
    const owner = labelled(term);
    if (owner) {
      return {
        ...p, kind: "space", terminal: term.address, owner: owner.address,
        space: owner.labels["herdr.space"], tab: owner.labels["herdr.tab"] ?? null,
        // The agent program itself listening (Claude's IDE port): stopping it would end the agent.
        agent: !!(term.program?.agent && (term.pid === p.pid || term.foreground?.pid === p.pid)),
      };
    }
    // Left running: its terminal is gone. A live terminal outside every space (a scratch
    // shell started with hc run) is just another place on the computer.
    const left = !term && p.terminal && /\/herdr-core\/[^/]+\.sock$/.test(p.socket ?? "");
    return { ...p, kind: left ? "left" : "other", owner: null, space: null, tab: null, agent: false };
  });
}

/** Ports grouped for the popup: spaces in sidebar order, then left running, then the rest. */
export function group(ports, spaceList) {
  const groups = spaceList.map((s) => ({ space: s, ports: ports.filter((p) => p.kind === "space" && p.space === s.id) }))
    .filter((g) => g.ports.length);
  const known = new Set(spaceList.map((s) => s.id));
  return {
    groups,
    left: ports.filter((p) => p.kind === "left"),
    // A space the window doesn't list yet (its machine's layout still loading) counts as other.
    other: ports.filter((p) => p.kind === "other" || (p.kind === "space" && !known.has(p.space))),
    count: groups.reduce((n, g) => n + g.ports.length, 0),
  };
}

/**
 * The popup's rows in reading order, for keyboard selection: left running,
 * each space's ports, the "Other ports" toggle, then other ports when open.
 */
export function navOrder(g, otherOpen) {
  const out = [...g.left.map((p) => p.key), ...g.groups.flatMap((x) => x.ports.map((p) => p.key))];
  if (g.other.length) out.push("other-toggle", ...(otherOpen ? g.other.map((p) => p.key) : []));
  return out;
}

/** The URL people type: "http://localhost:3000". */
export const url = (p) => `http://localhost:${p.port}`;
