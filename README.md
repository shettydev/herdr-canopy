# Canopy (`herdr-canopy`)

A Ghostty-style frosted dark glass layout for [Herdr](https://herdr.dev) built for running parallel coding agents across git worktrees.

![Canopy](preview.png)

## Features

- **Single-layer frosted glass**: `window_blur: true` + `terminal_opacity: 0.0` over a single 80% `#101216cc` canvas and Ghostty's `github-dark` palette — no muddy double-stacked sidebar alpha.
- **Worktrees & PRs panel (`trees`)**: a third **Trees** button beside Files and Changes that follows your focused repo, showing git worktrees, dirty/ahead-behind state, active agents/sub-agents, GitHub PR + CI status, and safe inline worktree removal.
- **Workspace Kanban Board (`board`)**: Orca-style full-screen board (`⌘⇧B` or **Board** in the status bar) with one card per tab across all spaces (or, with **A card per agent** in the filter menu, one per agent so agents in the same tab can sit in different columns), drag-and-drop columns, Pinned strip, search/filters, custom statuses, and board-only card aliases. Cards carry clickable **PR pills** for the branch's pull request and for PRs their agent has talked about (a background watcher remembers them after they scroll away); the pill's left part says which (branch or chat), the right shows state, number and checks. Columns collapse into droppable rails, a **Needs you** chip (`A`) cycles through blocked and finished agents, and the whole board works from the keyboard (arrows select, `↵` opens, `⇧`+arrows or `1`–`9` move cards, `?` lists every key).
- **Session Keeper (`session-keeper`)**: snapshots local tab split trees and running `claude` / `jcode` sessions, auto-resumes agents if `herdr-core` recreates a terminal after crash/reboot, and reopens closed tabs with `⌘⇧T`.
- **Status bar (`canopy-status`)**: a **Ports** button whose popover lists every listening port grouped by the space whose terminal started it (servers left running after their terminal closed come first, the rest of the computer's ports fold away). Click a row to jump to its pane, or open, copy or stop it, all from the keyboard too. Beside it are a quick **Board** launcher and a **plan usage** chip: one agent's 5-hour and weekly limits with reset countdowns, exactly as its own CLI reports them. Click it for a popover with every agent you're logged into (Claude Code, Codex, and each Antigravity quota group), and pick the one the bar shows. The checks run in the background, cost nothing and start no conversation.
- **Bots & Automations (`automations`, `bots`)**: the top of the sidebar is a `Spaces | Bots | Automations` stack switched by an icon tab bar (the active tab shows its name, a pill slides between tabs). Automations are Markdown files in `automations/` (schedule or agent-finished triggers, a precheck, guards, result sinks) fired by a Bun runner that can keep running with the window closed via a macOS LaunchAgent. Bots are `hc` templates with a per-bot memory file. Runs open as normal Herdr tabs, results land in an inbox.
- **Space avatars (`canopy-spaces`)**: click a space's avatar to give it one of 48 icons and 14 colors, and choose its display style — Icon + color, Icon (colored outline), Color, or Letter — for either **This space** or **All spaces**.
- **Board status from the pane menu (`canopy-menu`)**: right-click a terminal for Herdr's usual pane menu plus a **Board status** row showing the card's current column. Point at it and a submenu of your board columns opens beside it; click one (or use `1`–`9`, or the arrows and `↵`) to move that pane's Workspace Board card there, and a toast confirms it (click it to open the board). With **A card per agent** on, it moves the agent's own card, otherwise its tab's card.
- **jcode-aware Agents sidebar (`jcode-agents`)**: shows `jcode` session animal emojis, server/session tooltips and the names you gave agents on the Board; otherwise each row shows the title the agent gave its session (Claude Code's task, OpenCode's session title without its `OC |` prefix), even in a named tab, while keeping full support for every other coding agent.

![Canopy Workspace Board](board.png)

## Install

Paste this into your coding agent (Claude Code, Codex, Antigravity, etc.):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: herdr.dev/layouts/shettydev/herdr-canopy
```

### Bots & Automations setup

- Copy `automations/` and `bots/` into `~/.config/herdr-app/` and `templates/reviewer.md` into `~/.config/herdr-core/templates/`.
- The two example automations ship with `enabled: false`. Point `target.folder` / `space` at your repo before enabling them.
- Start the runner from the power button in the Automations header. It installs `~/Library/LaunchAgents/dev.herdr.runner.plist` so runs continue while Herdr is closed. A sleeping Mac runs nothing: missed runs catch up on wake within each automation's `grace`.

## Shortcuts (`keys.json`)

| Shortcut | Action |
|---|---|
| `⌘⇧B` | Open / close Workspace Board (`mod.open:board`) |
| `⌘⇧T` | Reopen most recently closed tab (`session-keeper.reopen`) |

## Requirements & optional tools

- **Herdr** (0.1.16+)
- **`git`** for the Worktrees (`trees`) panel
- **`gh`** *(optional)* for PR pills and CI status in the Worktrees panel
- **Claude Code** (`claude`), **Codex** (`codex`) and/or **Antigravity** (`agy`), logged into a plan with usage limits *(optional)*, for the plan usage chip in `canopy-status`; agents that aren't installed are left out, and with none the chip is hidden
- **`jcode`** *(optional)* for session emojis in `jcode-agents` (everything else works without it)
- **`ss`** (Linux) or **`lsof`** (macOS) for the Ports popover in `canopy-status`; `docker` *(optional)* names container ports
- **`python3`** *(optional)* used by `jcode-agents` only when local `jcode` sessions are running
- **`bun`** for the automations runner (`automations/runner.ts`); macOS for the LaunchAgent background mode

See [RECIPE.md](RECIPE.md) for the complete architecture, colors, behavior, and rebuild specification.

## License

[MIT](LICENSE)
