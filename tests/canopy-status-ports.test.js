import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  listenSignature, listenerSignature, parseSs, parseLsof, parseProcs, parsePsTree, parseDocker, needsDocker,
  processLabel, collect, attribute, group, navOrder, url,
} from "../mods/canopy-status/ports.js";

const SS = `LISTEN 0      511                     *:3000        *:* users:(("next-server (v1",pid=1968359,fd=24))
LISTEN 0      4096              0.0.0.0:6379  0.0.0.0:*
LISTEN 0      4096                 [::]:6379     [::]:*
LISTEN 0      512             127.0.0.1:35059 0.0.0.0:* users:(("claude",pid=1110075,fd=31))
LISTEN 0      4096        127.0.0.53%lo:53    0.0.0.0:*
LISTEN 0      50     [::ffff:127.0.0.1]:36103       *:* users:(("java",pid=1809804,fd=315))
LISTEN 0      511             127.0.0.1:5173 0.0.0.0:* users:(("node",pid=500,fd=20))
LISTEN 0      511                 [::1]:5173    [::]:* users:(("node",pid=500,fd=21))`;

const PROCS = `pid 1968359
HC_TERMINAL_SOCKET=/run/user/1000/herdr-core/default.sock
HC_TERMINAL_ID=t24
cmd next-server (v14.2.35)
up 1968316 10009 2485
pid 1110075
HC_TERMINAL_ID=t17
HC_TERMINAL_SOCKET=/run/user/1000/herdr-core/default.sock
cmd claude --resume abc
up 9853 2485
pid 1809804
cmd /usr/lib/jvm/bin/java -Xmx2g -cp /a.jar:/b.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.10
up 2485
pid 500
cmd node /work/app/node_modules/.bin/vite --port 5173
up 450 10009 2485`;

const TERMS = [
  { address: "t24", state: "live", pid: 10009, foreground: { pid: 1968359 }, labels: { "herdr.space": "sp1", "herdr.tab": "tb1" }, program: { agent: false } },
  { address: "t17", state: "live", pid: 9853, foreground: { pid: 1110075 }, labels: { "herdr.space": "sp2", "herdr.tab": "tb2" }, program: { agent: true } },
  // A sub-agent: started with `hc run` by t17, no space labels of its own.
  { address: "t30", state: "live", pid: 7000, parent: "t17", labels: {}, program: { agent: false } },
];

const scan = () => collect(parseSs(SS), parseProcs(PROCS), parseDocker("redis\t0.0.0.0:6379->6379/tcp, [::]:6379->6379/tcp"));

describe("canopy-status ports: Linux scan", () => {
  it("keeps process names with spaces, odd hosts and root-owned listeners", () => {
    const l = parseSs(SS);
    assert.equal(l.length, 8);
    assert.deepEqual(l[0], { host: "*", port: 3000, pid: 1968359, comm: "next-server (v1" });
    assert.deepEqual(l[1], { host: "0.0.0.0", port: 6379, pid: null, comm: null });
    assert.equal(l[4].host, "127.0.0.53", "interface suffix dropped");
    assert.deepEqual(l[5], { host: "[::ffff:127.0.0.1]", port: 36103, pid: 1809804, comm: "java" });
  });

  it("gives one row per process and port, even when it listens on IPv4 and IPv6", () => {
    const ports = scan();
    assert.deepEqual(ports.map((p) => p.port), [53, 3000, 5173, 6379, 35059, 36103]);
    assert.equal(ports.find((p) => p.port === 5173).network, false, "127.0.0.1 and ::1 only: not reachable from other devices");
    assert.equal(ports.find((p) => p.port === 3000).network, true, "* is every interface");
    assert.equal(ports.find((p) => p.port === 36103).network, false, "IPv4-mapped loopback is still loopback");
  });

  it("changes the cheap check only when a listener starts, stops or is replaced", () => {
    const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
    const row = (port, st, inode) => `   0: 0100007F:${port.toString(16).toUpperCase().padStart(4, "0")} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0 100 0 0 10 0\n`;
    const a = listenSignature(head + row(3000, "0A", 11) + row(5000, "01", 12));
    assert.equal(a, "3000/11", "established connections (01) don't count");
    assert.notEqual(listenSignature(head + row(3000, "0A", 13)), a, "same port, new process");
    assert.equal(listenSignature(head + row(5000, "01", 99) + row(3000, "0A", 11)), a, "client traffic doesn't trigger a scan");
  });
});

describe("canopy-status ports: macOS scan", () => {
  const LSOF = "p812\ncnode\nf23\nn127.0.0.1:5173\nf24\nn[::1]:5173\np90\ncpython3.12\nf3\nn*:8000\np77\nccom.docker.backend\nf9\nn*:6379\n";

  it("reads lsof field output, one listener per address", () => {
    assert.deepEqual(parseLsof(LSOF), [
      { host: "127.0.0.1", port: 5173, pid: 812, comm: "node" },
      { host: "[::1]", port: 5173, pid: 812, comm: "node" },
      { host: "*", port: 8000, pid: 90, comm: "python3.12" },
      { host: "*", port: 6379, pid: 77, comm: "com.docker.backend" },
    ]);
    assert.deepEqual(parseLsof(""), [], "lsof prints nothing (and exits 1) when nothing listens");
  });

  it("walks the process tree so a server finds the terminal it was started in", () => {
    const procs = parsePsTree("  812   700\n  700   650\n  650     1\n   90    80\n", "  812 node /app/node_modules/.bin/vite\n   90 python3.12 -m http.server 8000\n", [812, 90]);
    assert.deepEqual(procs.get(812), { terminal: null, socket: null, cmd: "node /app/node_modules/.bin/vite", up: [700, 650] });
    const terms = [{ address: "t3", state: "live", pid: 650, labels: { "herdr.space": "sp1", "herdr.tab": "tb1" }, program: {} }];
    const ports = attribute(collect(parseLsof(LSOF), procs, parseDocker("cache\t0.0.0.0:6379->6379/tcp")), terms);
    const vite = ports.find((p) => p.port === 5173);
    assert.deepEqual([vite.kind, vite.space, vite.terminal, vite.label, vite.network], ["space", "sp1", "t3", "vite", false]);
    assert.equal(ports.find((p) => p.port === 8000).label, "http.server", "versioned interpreter names still read as the program");
    const redis = ports.find((p) => p.port === 6379);
    assert.deepEqual([redis.label, redis.docker, redis.kind], ["cache", "cache", "other"], "Docker Desktop's forwarder is named after the container");
  });

  it("uses the parsed listeners as the change signature", () => {
    const a = listenerSignature(parseLsof(LSOF));
    assert.equal(listenerSignature(parseLsof(LSOF).reverse()), a, "order doesn't matter");
    assert.notEqual(listenerSignature(parseLsof(LSOF.replace("p812", "p813"))), a, "same port, new process");
  });

  it("asks Docker only when a listener looks like Docker's", () => {
    assert.equal(needsDocker(parseLsof(LSOF)), true);
    assert.equal(needsDocker(parseLsof("p1\ncnode\nn*:1\n")), false);
    assert.equal(needsDocker([{ pid: null, comm: null }]), true, "a root-owned listener on Linux");
  });
});

describe("canopy-status ports: naming", () => {
  it("names rows after the program people started, not its interpreter", () => {
    const byPort = Object.fromEntries(scan().map((p) => [p.port, p.label]));
    assert.equal(byPort[3000], "next-server (v14.2.35)", "ss cuts names at 15 characters; the command line has the rest");
    assert.equal(byPort[5173], "vite");
    assert.equal(byPort[36103], "GradleDaemon", "java's main class");
    assert.equal(byPort[6379], "redis", "a root-owned Docker port is named after its container");
    assert.equal(byPort[53], "dns", "an unseen system listener falls back to its well-known name");
    assert.equal(processLabel("python3", "python3 -m http.server 8000"), "http.server");
    assert.equal(processLabel("claude", "claude --resume x"), "claude");
    assert.equal(processLabel("node", "/usr/bin/node -r /tmp/ts-node-dev-hook-99.js /app/node_modules/ts-node-dev/lib/wrap.js src/index.ts"), "ts-node-dev src/index.ts");
    assert.equal(processLabel("node", "node /app/node_modules/.bin/react-native start --reset-cache"), "react-native start");
    assert.equal(processLabel("node", "node /app/node_modules/.bin/vite --host 0.0.0.0"), "vite", "an option's value is not a subcommand");
    assert.equal(processLabel("node", "node server.js"), "server.js");
    assert.equal(processLabel("node", "node -e require('http').createServer().listen(1)"), "node");
    assert.equal(processLabel("nodemon", "nodemon"), "nodemon", "a name that only starts like an interpreter isn't one");
  });

  it("builds the URL people type", () => {
    assert.equal(url({ port: 5173 }), "http://localhost:5173");
  });
});

describe("canopy-status ports: where each port came from", () => {
  it("lands a port in the space whose terminal started it", () => {
    const ports = attribute(scan(), TERMS);
    const next = ports.find((p) => p.port === 3000);
    assert.deepEqual([next.kind, next.space, next.tab, next.terminal], ["space", "sp1", "tb1", "t24"]);
    // vite has no HC_TERMINAL_ID (env cleared): its parent chain reaches t24's shell.
    const vite = ports.find((p) => p.port === 5173);
    assert.deepEqual([vite.kind, vite.space, vite.terminal], ["space", "sp1", "t24"]);
    assert.equal(ports.find((p) => p.port === 6379).kind, "other");
  });

  it("puts a sub-agent's port in its parent's space", () => {
    const procs = parseProcs("pid 900\nHC_TERMINAL_ID=t30\nHC_TERMINAL_SOCKET=/run/user/1000/herdr-core/default.sock\ncmd node server.js\nup 7000");
    const [p] = attribute(collect(parseSs(`LISTEN 0 511 127.0.0.1:4000 0.0.0.0:* users:(("node",pid=900,fd=3))`), procs), TERMS);
    assert.deepEqual([p.kind, p.space, p.terminal, p.owner], ["space", "sp2", "t30", "t17"]);
  });

  it("flags a server whose terminal closed as left running", () => {
    const closed = TERMS.filter((t) => t.address !== "t24");
    assert.equal(attribute(scan(), closed).find((p) => p.port === 3000).kind, "left");
    // Another app's terminal id on a different socket is not ours to claim.
    const foreign = parseProcs("pid 1\nHC_TERMINAL_ID=t99\nHC_TERMINAL_SOCKET=/tmp/other/app.sock\ncmd x");
    const [p] = attribute(collect([{ host: "127.0.0.1", port: 9, pid: 1, comm: "x" }], foreign), closed);
    assert.equal(p.kind, "other");
    // A scratch shell (hc run, no space) is alive: its server isn't orphaned.
    const scratch = [...closed, { address: "t50", state: "live", pid: 4000, labels: {}, program: {} }];
    const procs = parseProcs("pid 2\nHC_TERMINAL_ID=t50\nHC_TERMINAL_SOCKET=/run/user/1000/herdr-core/default.sock\ncmd python3 -m http.server\nup 4000");
    const [s] = attribute(collect([{ host: "0.0.0.0", port: 8765, pid: 2, comm: "python3" }], procs), scratch);
    assert.equal(s.kind, "other");
  });

  it("marks an agent's own listener so the popup won't offer to stop the agent", () => {
    const ports = attribute(scan(), TERMS);
    assert.equal(ports.find((p) => p.port === 35059).agent, true, "claude itself in t17");
    assert.equal(ports.find((p) => p.port === 3000).agent, false, "a dev server in the foreground of a shell stays stoppable");
  });
});

describe("canopy-status ports: popup order", () => {
  it("groups by space in sidebar order and counts only ports in spaces", () => {
    const ports = attribute(scan(), TERMS);
    const g = group(ports, [{ id: "sp2", name: "app" }, { id: "sp1", name: "core" }]);
    assert.deepEqual(g.groups.map((x) => x.space.id), ["sp2", "sp1"]);
    assert.deepEqual(g.groups[1].ports.map((p) => p.port), [3000, 5173]);
    assert.equal(g.count, 3);
    assert.deepEqual(g.other.map((p) => p.port), [53, 6379, 36103]);
    // A space the window doesn't know yet doesn't make a group out of nothing.
    assert.equal(group(ports, [{ id: "sp1" }]).other.some((p) => p.port === 35059), true);
  });

  it("selects rows top to bottom, left running first, other ports only when that section is open", () => {
    // t17 closed: claude's listener (still holding 35059) is left running.
    const g = group(attribute(scan(), TERMS.filter((t) => t.address !== "t17")), [{ id: "sp1" }]);
    assert.deepEqual(navOrder(g, false), ["1110075:35059", "1968359:3000", "500:5173", "other-toggle"]);
    assert.deepEqual(navOrder(g, true).slice(4), g.other.map((p) => p.key));
    assert.deepEqual(navOrder({ left: [], groups: [], other: [] }, true), [], "nothing to select");
  });
});
