# Herdr Bots and Automations

## Problem Statement

How might we let Herdr start and steer standing agent personas on its own (on a schedule, on
an event, or when another agent finishes), keep doing it while the window is closed, and show
every run as a real Herdr tab you can watch and take over?

## Recommended Direction

**Direction A: a Herdr-native automation engine.** Herdr already has the hard parts. herdr-core
(`hc`) keeps terminals alive without the window, streams every agent's status (`hc events`),
runs on other machines (`--on`), and already has a persona format (`hc` templates). What is
missing is a small **runner** that decides *when* to start work, plus two sidebar tabs that
show *what* it is doing. Orca, Codex, Cursor and Claude Code all ship some version of this.
Herdr's version is different because runs are ordinary Herdr terminals, not a hidden cloud
sandbox, and because it can chain agents ("when this agent is done, start that one").

**Three concepts, nothing else:**

- **Bot**: a standing persona. An `hc` template (`~/.config/herdr-core/templates/<bot>.md`:
  `command` with model, body = instructions) plus a memory folder
  (`~/.config/herdr-app/bots/<bot>/memory.md`) the bot reads at start and appends to at the
  end. Because it is an `hc` template, `hc run reviewer "..."` works from any terminal, with or
  without the runner.
- **Automation**: one Markdown file, `~/.config/herdr-app/automations/<id>.md`. Frontmatter =
  triggers, action, target, guards, result handling. Body = the prompt. Files, not a database,
  so jcode can write them ("make me an automation that…"), you can diff them, and they can be
  shared later.
- **Run**: one firing of an automation. It becomes a terminal labelled
  `herdr.space`/`herdr.tab` (so it shows up in Herdr as a tab) and `herdr.run=<id>`, with a
  record in `data/automations/runs.jsonl` and a result file the inbox reads.

**Modular by construction.** The runner core only schedules, guards, records and routes. Every
feature is a module with one of three shapes, loaded from `automations/modules/`:

```ts
// trigger: when to fire
export default { kind: "trigger", id: "schedule",
  start(ctx, cfg, fire): () => void }          // returns stop(); fire(eventPayload)

// action: what to start
export default { kind: "action", id: "bot",
  run(ctx, cfg, event): Promise<RunHandle> }   // { terminal, done: Promise<Outcome> }

// sink: where the result goes
export default { kind: "sink", id: "inbox",
  deliver(ctx, cfg, run, outcome): Promise<void> }
```

`ctx` gives modules `hc`, `exec`, a logger, the run's folder and state storage. New
capability later (GitHub, webhooks, Slack, Linear, Orca) = one new file, never a core change.

**Where it runs.** The runner is a Bun script started by a per-user LaunchAgent
(`~/Library/LaunchAgents/dev.herdr.runner.plist`, `KeepAlive`), so it survives the window
closing, logouts and reboots, and starts `hc server` if it is down. The **"Run when Herdr is
closed"** toggle in the Automations tab installs or removes that LaunchAgent. With it off, the
runner runs as a kept `hc` terminal and stops when you quit Herdr. A sleeping Mac runs nothing:
missed fires are caught up on wake inside a per-automation grace window, and anything that must
run during sleep targets an always-on machine (`machine: vps`).

**Sidebar.** In a clone of `main-usage`, the `spaces` block becomes a `stack` with a tab header:
**Spaces | Bots | Automations**. Two new mods, one idea each:

- `automations`: Inbox at the top (unread results; "nothing to report" runs auto-archive), then
  every automation with enabled toggle, next fire, last result dot, **Run now**, history, and
  a global **Pause all**. Clicking a running row focuses its tab.
- `bots`: each bot with its live status (from `agents()`), Start / Focus, open memory, open
  persona, and the automations that use it.

Editing happens in the files themselves (opened in a pane). A "New" button writes a starter
file. There is no form builder in v1.

### Example automation file

```markdown
---
name: Nightly dependency check
enabled: true
triggers:
  - schedule: { cron: "0 2 * * 1-5", timezone: Asia/Kolkata, grace: 6h }
precheck: "git fetch -q && test -n \"$(git log HEAD..@{u} --oneline)\""
action: { bot: reviewer, session: fresh }        # or { command: [...] }
target: { folder: ~/open-source/mukti, worktree: per-run, machine: null }
guards: { cooldown: 1h, max_per_day: 3, chain_depth: 2 }
results: [inbox, notify]
---
Check for outdated or vulnerable dependencies. If there is nothing worth acting on,
write STATUS: nothing to $HERDR_RUN_DIR/result.md and stop.
```

### Relay chain (the Herdr-only feature)

```yaml
triggers:
  - agent: { status: done, space: "mukti", app: [jcode, claude], not_from_runs: true }
action: { bot: reviewer, task_from: event }   # reviewer gets the finished agent's tab and diff
```

## Key Assumptions to Validate

- [ ] **Agent status reliably marks "run finished"** for jcode and Claude (`working` → `idle`
      or `done`). *Test:* watch `hc events --label herdr.run=*` across 5 real runs of each.
- [ ] **A terminal labelled with an unknown `herdr.space` id becomes a new space when the
      window next opens**, so window-closed runs still appear. *Test:* `hc run --keep --label
      herdr.space=spTEST --label herdr.tab=tbTEST -- jcode` with the app quit, then open it.
- [ ] **Agents follow the result-file convention** (`$HERDR_RUN_DIR/result.md` with
      `STATUS: nothing | report | needs-you`). *Test:* 10 runs per agent with the prompt suffix,
      count compliance. Fallback: the runner summarizes from `hc read`.
- [ ] **A LaunchAgent can start and use `hc`** (PATH, login shell, keychain-backed agent auth).
      *Test:* install a plist that runs `hc run --bg jcode "say hi"` on a 2-minute interval.
- [ ] **`hc` templates tolerate the extra keys we need** (or we keep bot extras in
      `bots/<bot>/bot.json`). *Test:* add a `memory:` key to a template, run `hc templates`.
- [ ] **A three-tab stack fits a 240px sidebar** and the collapsed 44px rail. *Test:* layout
      clone plus `herdr-app shot`.

## MVP Scope

Built as four thin slices, each usable on its own:

1. **Runner core + schedule.** Bun runner (LaunchAgent + toggle), module loader, `schedule`
   trigger (presets, cron, once-at, timezone, catch-up grace), `bot` and `command` actions,
   `precheck`, `inbox` sink, `runs.jsonl`, result files. `automations` mod: list, toggle,
   Run now, history, inbox, Pause all.
2. **Safety rails.** Global concurrency limit (default 2), per-automation cooldown and daily cap,
   chain-depth limit carried as a terminal label, worktree-per-run by default for anything with
   write access, kill on Pause all.
3. **Relay chains.** `agent` trigger over `hc events` (status, space, app, label filters),
   `task_from: event`, `notify` sink (Herdr toast when open, macOS notification when closed).
4. **Bots tab.** `bots` mod, memory folder read at start and appended at end, session
   `fresh | reuse` (reuse borrows `session-keeper`'s resume logic).

**Out of MVP, first modules after it:** `github` trigger via `gh` polling (PR opened, CI
finished, review comment, one-shot `watch-pr` waits), `webhook` trigger on localhost,
`pr-comment` sink.

## Not Doing (and Why)

- **Slack, Gmail, Google, Linear, Composio connectors.** Each one is a product on its own.
  The module contract leaves room for them. Orca already does them if you need them today.
- **Bridging to Orca.** Runs would live in Orca's terminals, not Herdr's, and the mod would
  need Orca installed to be shareable. A possible later `orca` trigger module at most.
- **Cloud execution or "runs while the laptop sleeps" locally.** Not physically possible on a
  sleeping Mac. Catch-up on wake plus remote machines covers the real need.
- **Headless one-shot modes (`claude -p`).** Runs stay interactive so you can watch and take
  over, which is the whole reason to do this inside Herdr.
- **A visual flow or form builder.** Files plus "ask jcode to write it" are faster to build and
  easier to share. Revisit once the file format stops changing.
- **A chat UI for bots.** The bot's terminal is the chat.
- **Publishing to herdr.dev/mods** until all four slices run for two weeks without a bug.

## Open Questions

- Do Herdr toasts work from the runner while the window is open (`herdr-app do`), or does the
  runner need its own notification path both ways?
- Should one automation be allowed to own a long-lived bot terminal (a true standing bot that
  gets each event as a new message), or is every run a fresh terminal? Codex-style "wake the
  same thread" vs Cursor-style fresh runs.
- How many finished run tabs to keep before auto-settling or closing them (Codex keeps the 15
  most recent worktrees)?
- Should worktree-per-run reuse the shipped `worktree` mod's `<worktrees.directory>/<repo>/<branch>`
  convention so the Trees panel shows bot work automatically? (Likely yes.)
