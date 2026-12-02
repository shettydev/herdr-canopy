# Canopy (`herdr-canopy`)

A Ghostty-style frosted dark glass layout for [Herdr](https://herdr.dev) built for running parallel coding agents across git worktrees.

![Canopy](preview.png)

## Features

- **Single-layer frosted glass**: `window_blur: true` + `terminal_opacity: 0.0` over a single 80% `#101216cc` canvas and Ghostty's `github-dark` palette — no muddy double-stacked sidebar alpha.
- **Worktrees & PRs panel (`trees`)**: a third **Trees** button beside Files and Changes that follows your focused repo, showing git worktrees, dirty/ahead-behind state, active agents/sub-agents, GitHub PR + CI status, and safe inline worktree removal.
- **Workspace Kanban Board (`board`)**: Orca-style full-screen board (`⌘⇧B` or **Board** in the status bar) with one card per tab across all spaces, drag-and-drop columns, Pinned strip, search/filters, custom statuses, and board-only card aliases.
- **Session Keeper (`session-keeper`)**: snapshots local tab split trees and running `claude` / `jcode` sessions, auto-resumes agents if `herdr-core` recreates a terminal after crash/reboot, and reopens closed tabs with `⌘⇧T`.
- **Claude usage status bar (`canopy-status`)**: live 5-hour and 7-day Claude usage progress bars with reset countdowns (via `jcode usage --json`) alongside a quick **Board** launcher.
- **jcode-aware Agents sidebar (`jcode-agents`)**: shows `jcode` session animal emojis and server/session tooltips while keeping full support for every other coding agent.

![Canopy Workspace Board](board.png)

## Install

Paste this into your coding agent (Claude Code, Codex, Antigravity, etc.):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: herdr.dev/layouts/shettydev/herdr-canopy
```

## Shortcuts (`keys.json`)

| Shortcut | Action |
|---|---|
| `⌘⇧B` | Open / close Workspace Board (`mod.open:board`) |
| `⌘⇧T` | Reopen most recently closed tab (`session-keeper.reopen`) |

## Requirements & optional tools

- **Herdr** (0.1.16+)
- **`git`** for the Worktrees (`trees`) panel
- **`gh`** *(optional)* for PR pills and CI status in the Worktrees panel
- **`jcode`** *(optional)* for Claude 5h/7d usage bars in `canopy-status` and session emojis in `jcode-agents` (everything else works without it)
- **`python3`** *(optional)* used by `jcode-agents` only when local `jcode` sessions are running

See [RECIPE.md](RECIPE.md) for the complete architecture, colors, behavior, and rebuild specification.

## License

[MIT](LICENSE)
