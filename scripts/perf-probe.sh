#!/usr/bin/env bash
# perf-probe: how much a running Herdr app costs, for before/after comparisons.
#
#   scripts/perf-probe.sh [seconds=60] [out-dir]
#
# Reports, over the window:
#   - main-thread busy % (macOS `sample`): mod JavaScript and drawing share the thread that
#     handles keystrokes, so this is what typing competes with
#   - CPU seconds used by Herdr, and its physical footprint at start and end
#   - processes the whole machine started (pid distance; idle-machine noise included), or with
#     PROBE_POLL=1 the names of Herdr's children seen by polling `ps` every 20 ms (a floor)
#   - herdr-core events (`hc events`): each one re-renders every mod
# Read-only: it starts nothing in Herdr and writes only into out-dir.
set -euo pipefail

SECS="${1:-60}"
OUT="${2:-${TMPDIR:-/tmp}/herdr-perf-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$OUT"
PID="$(pgrep -x Herdr | head -1 || true)"
[ -n "$PID" ] || { echo "Herdr is not running" >&2; exit 1; }

foot() { footprint "$PID" 2>/dev/null | sed -nE 's/.*Footprint: ([0-9.]+ [KMG]B).*/\1/p' | head -1; }
cpu_secs() { ps -o time= -p "$PID" | awk -F'[:.]' '{ if (NF==4) print $1*3600+$2*60+$3; else print $1*60+$2 }'; }

# macOS hands out pids in order, so the pid of a fresh process at each end counts every
# process the whole machine started in between, fast ones included.
fresh_pid() { /usr/bin/true & local p=$!; wait "$p"; echo "$p"; }
F0="$(foot)"; C0="$(cpu_secs)"; P0="$(fresh_pid)"
SAMPLE_SECS=$(( SECS < 20 ? SECS : 20 ))
sample "$PID" "$SAMPLE_SECS" 1 -file "$OUT/sample.txt" >/dev/null 2>&1 &
SAMPLER=$!
( hc events > "$OUT/events.jsonl" 2>/dev/null ) &
EVENTS=$!

: > "$OUT/children.txt"
if [ "${PROBE_POLL:-0}" = 1 ]; then
  # Names what Herdr starts, but the polling itself starts processes, so the system-wide
  # count is only printed without it.
  END=$(( $(date +%s) + SECS ))
  while [ "$(date +%s)" -lt "$END" ]; do
    ps -axo pid=,ppid=,comm= | awk -v p="$PID" '$2==p {print $1, $3}' >> "$OUT/children.txt"
    sleep 0.02
  done
else
  sleep "$SECS"
fi
kill "$EVENTS" 2>/dev/null || true
wait "$EVENTS" 2>/dev/null || true
wait "$SAMPLER" 2>/dev/null || true
F1="$(foot)"; C1="$(cpu_secs)"; P1="$(fresh_pid)"

python3 - "$OUT" "$SECS" "$F0" "$F1" "$C0" "$C1" "$P0" "$P1" <<'EOF'
import collections, json, os, re, sys
out, secs, f0, f1, c0, c1 = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4], float(sys.argv[5]), float(sys.argv[6])
p0, p1 = int(sys.argv[7]), int(sys.argv[8])

# main thread: the first thread in the call graph
L = open(f"{out}/sample.txt").read().splitlines()
s = next(i for i, l in enumerate(L) if re.match(r"^\s{4}\d+ Thread_", l))
e = next(i for i in range(s + 1, len(L)) if re.match(r"^\s{4}\d+ Thread_", L[i]))
tot = int(re.search(r"(\d+) Thread", L[s]).group(1))
rows = []
for l in L[s:e]:
    m = re.match(r"^([\s+!:|]*)(\d+)\s+(.*?)\s+\(in ([^)]+)\)", l)
    if m:
        sym = re.sub(r"::h[0-9a-f]{16}", "", m.group(3))
        rows.append((len(m.group(1)), int(m.group(2)), re.sub(r"\s*\+\s*\d+.*", "", sym)))
def top(p):
    t, skip = 0, None
    for d, n, sym in rows:
        if skip is not None and d > skip: continue
        skip = None
        if re.search(p, sym): t += n; skip = d
    return t
idle = top(r"mach_msg2_trap|__psynch_cvwait|kevent")
pct = lambda n: f"{n * 100 / tot:5.1f} pct"
print(f"window              {secs}s (main-thread profile: first {min(secs, 20)}s)")
print(f"main thread busy    {pct(tot - idle)}")
print(f"  window draw       {pct(top(r'^gpui::window::Window::draw$'))}")
print(f"  mod render (JS)   {pct(top(r'call_render_once$'))}")
print(f"  mod tasks (JS)    {pct(top(r'scheduler::(schedule|drain_runtime_jobs)'))}")
print(f"cpu                 {c1 - c0:.1f}s ({(c1 - c0) * 100 / secs:.1f} pct of one core)")
print(f"footprint           {f0} -> {f1}")

seen = {}
for line in open(f"{out}/children.txt"):
    pid, *name = line.split()
    name = " ".join(name).strip("()") or "?"
    # keep the name from while it ran: once it exits and waits to be reaped it shows as defunct
    if pid not in seen or seen[pid] == "<defunct>": seen[pid] = name
names = collections.Counter(n.rsplit("/", 1)[-1] for n in seen.values())
if p1 > p0 and not os.path.getsize(f"{out}/children.txt"):
    print(f"machine processes   {p1 - p0} started system-wide ({(p1 - p0) * 60 / secs:.0f}/min)")
if seen: print(f"child processes     {len(seen)} seen ({len(seen) * 60 / secs:.0f}/min, a floor)")
for n, c in names.most_common(8 if seen else 0): print(f"  {c:4d} {n}")

ev = collections.Counter()
for l in open(f"{out}/events.jsonl"):
    try: p = json.loads(l).get("params") or {}
    except Exception: continue
    if p.get("type"): ev[p["type"]] += 1
total = sum(ev.values())
print(f"core events         {total} ({total * 60 / secs:.0f}/min) " + " ".join(f"{k}={v}" for k, v in ev.most_common()))
EOF
echo "raw data: $OUT"
