#!/usr/bin/env python3
"""render-probe: time each installed canopy mod's render() inside the running Herdr app.

    scripts/render-probe.py on       # add a timing wrapper to the installed copies
    scripts/render-probe.py report   # renders, average and worst ms per mod copy
    scripts/render-probe.py off      # remove the wrapper (and the numbers)

Mod JavaScript runs on Herdr's UI thread, between keystrokes, and every mod renders again on
each change to the live model (an agent's title tick included), so these times add up to the
typing delay. The wrapper only measures: it calls the original render and writes
`data/perf-<mod>.json` under the Herdr app's home every 20s. Herdr hot-reloads the edited mods.
"""
import json
import os
import re
import sys

HOME = os.environ.get("HERDR_APP_HOME") or os.path.expanduser("~/.config/herdr-app")
MODS = ["canopy-spaces", "jcode-agents", "canopy-tabs", "canopy-status", "automations", "bots", "trees", "board"]
MARK = "// RENDER-PROBE"

SNIPPET = """
{mark} (scripts/render-probe.py; remove with `render-probe.py off`)
import {{ appHome as __probeHome, props as __probeProps }} from "herdr";
import * as __probeFs from "fs/promises";
{{
  const clock = () => (globalThis.performance?.now ? globalThis.performance.now() : Date.now());
  const copies = {{}};
  let at = Date.now();
  const original = {cls}.prototype.render;
  {cls}.prototype.render = function (cx) {{
    const t0 = clock();
    try {{ return original.call(this, cx); }}
    finally {{
      const ms = clock() - t0;
      const key = JSON.stringify(__probeProps() ?? null).slice(0, 60);
      const s = (copies[key] ??= {{ n: 0, ms: 0, max: 0, over4: 0, since: Date.now() }});
      s.n++; s.ms += ms; if (ms > s.max) s.max = ms; if (ms > 4) s.over4++;
      if (Date.now() - at > 20000) {{
        at = Date.now();
        __probeFs.writeFile(`${{__probeHome()}}/data/perf-{mod}.json`, JSON.stringify({{ at, copies }})).catch(() => {{}});
      }}
    }}
  }};
}}
"""


def main_js(mod):
    return os.path.join(HOME, "mods", mod, "main.js")


def on():
    for mod in MODS:
        path = main_js(mod)
        if not os.path.exists(path):
            continue
        src = open(path).read()
        if MARK in src:
            continue
        m = re.search(r"^export default class (\w+)", src, re.M)
        if not m:
            print(f"skip {mod}: no default class")
            continue
        open(path, "w").write(src + SNIPPET.format(mark=MARK, cls=m.group(1), mod=mod))
        print(f"on   {mod}")


def off():
    for mod in MODS:
        path = main_js(mod)
        if os.path.exists(path):
            src = open(path).read()
            i = src.find("\n" + MARK)
            if i != -1:
                open(path, "w").write(src[:i] + "\n" if not src[:i].endswith("\n") else src[:i])
                print(f"off  {mod}")
        out = os.path.join(HOME, "data", f"perf-{mod}.json")
        if os.path.exists(out):
            os.remove(out)


def report():
    rows = []
    for mod in MODS:
        out = os.path.join(HOME, "data", f"perf-{mod}.json")
        if not os.path.exists(out):
            continue
        data = json.load(open(out))
        for key, s in data["copies"].items():
            secs = max(1, (data["at"] - s["since"]) / 1000)
            rows.append((s["ms"] / secs, mod, key, s, secs))
    if not rows:
        print("no numbers yet: run `on`, use Herdr for a minute, then `report`")
        return
    print(f"{'mod':14s} {'copy':34s} {'renders/s':>9s} {'avg ms':>7s} {'max ms':>7s} {'>4ms':>5s} {'ms/s':>6s}")
    for per_sec, mod, key, s, secs in sorted(rows, key=lambda r: r[0], reverse=True):
        print(f"{mod:14s} {key[:34]:34s} {s['n'] / secs:9.2f} {s['ms'] / max(1, s['n']):7.2f} {s['max']:7.1f} {s['over4']:5d} {per_sec:6.2f}")


if __name__ == "__main__":
    {"on": on, "off": off, "report": report}.get(sys.argv[1] if len(sys.argv) > 1 else "", lambda: print(__doc__))()
