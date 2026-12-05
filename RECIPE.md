# Canopy

A Ghostty-inspired frosted-glass upgrade to Herdr's main window built for running parallel coding agents across git worktrees: a single-layer 80% blurred GitHub Dark canvas, a right-hand **Trees** panel beside Files and Changes for worktrees and GitHub PRs, a full-screen kanban **Board** overlay for every tab, **Session Keeper** crash recovery and closed-tab reopen (`⌘⇧T`), a **Claude** 5h/7d usage meter in the status bar, and `jcode` session emojis in the Agents sidebar.

![Canopy](preview.png)

## What you see

- **Frosted dark glass window** (`titlebar: "none"`, `window_blur: true`, `terminal_opacity: 0.0`, `theme: "github-dark"`): a single translucent tint (`canvas: #101216cc`, 80% opacity) sits behind the entire window while `background`, `chrome` (`#10121600`) and pane frames (`#00000000`) stay transparent so blur layers never double-stack. 1px `border` dividers separate regions. macOS traffic lights sit at `[12, 16]`.
- **Left sidebar** (268px wide, 44–480px resizable, `chrome` background):
  - **Brand header** (`46px`, draggable): Herdr's shipped `workspace-chrome`.
  - **Sidebar top** (`sidebar-top`, `weight: 1`, `min: 140px`): a `32px` tab bar (`sidebar-tabs`, `automations` mod with `{ "sidebarTabs": true }`) over a `stack` (`sidebar-stack`) of **Spaces** (`canopy-spaces`), **Bots** (`bots`) and **Automations** (`automations`).
    - **Tab bar**: a `26px` segmented track (`surface`, `1px border`, `7px` radius) with three equal cells. Inactive cells show an icon only (layers, bot, zap; `13px`, `muted`). The active cell cross-fades (160ms) its icon to its label (`11.5px`, medium, `foreground`; `Auto` if `Automations` won't fit) under a `raised` pill that slides (`transition("left")`, 200ms ease-out). Automations badges sit absolutely on the cell corner: pulsing `working` dot while running, unread count (`accent`, or `blocked` when something needs you), `blocked` dot when paused. Below 160px it becomes a rail of icon buttons.
    - **Spaces** (`canopy-spaces`): the shipped list with a new avatar. Shared `"space.avatar"` picks how every space is shown: `icon-color` (default, white icon on an `18px` colored tile, `5px` radius), `icon` (the icon's outline in the space's color, no tile), `color` (a `10px` swatch), `letter` (the shipped letter tile). Clicking an avatar opens a `248×404` popup: live preview, a 4-way style switch, 14 color swatches in two rows of seven (shipped six + White; Amber, Red, Sky, Lime, Clay, Slate + Black), and a 48-icon Lucide grid (8 per row, arrows browse, Enter closes). White and Black get a `border` edge and dark/light ink so they stay visible.
    - **Bots** (`bots`): every `hc` template with its live agent status, Start / Focus, open persona and memory, and the automations that use it.
    - **Automations** (`automations`): inbox (unread results, `STATUS: nothing` runs auto-archive), each automation with enable toggle, next fire, last result, Run now and history, a runner power toggle and Pause all.
  - **Agents** (`weight: 1`, `min: 90px`, `jcode-agents`): Herdr's agents list (Priority or Grouped by space, collapsible groups, hover pin button, duration since state change, narrow rail below 160px) enhanced so `jcode` sessions display their animal emoji (e.g. `🦕`, `🐼`, `🐓`) and a tooltip with server icon/name, session name and title.
  - **Footer** (`69px`): shipped `workspace-chrome` (`{ "footer": true }`).
- **Main work column** (right of sidebar):
  - **Tab bar** (`42px`, draggable, `canopy-tabs`): scrollable pill tabs (`29px` tall, `7px` radius, `12.8px` text, drag-to-reorder, double-click to rename, wheel/trackpad swipe to cycle tabs), `+` new-menu button, and three panel toggles on the right — **Files**, **Changes**, and **Trees** (`26px` tall, `6px` radius, `selected` background when active, remembered per space).
  - **Work body** (`8px` padding, `8px` gap):
    - **Terminal area** (`tab: "active"`): every pane — including a lone pane (`lone: true`) — is a transparent card (`10px` radius, `8px` gap, `1px` `border`, `1px` `accent` when focused, `[14, 12]` terminal padding) with an always-visible `30px` top `pane` header.
    - **Side panel** (`368px` wide, `280–900px`, hidden by default): a `stack` (`panel-body`) switching between shipped `files`, shipped `changes`, and **`trees`** (Worktrees). The `trees` panel shows the focused repo name, live working count, `+ New` and refresh buttons, and a list of git worktrees with branch name, `main`/`here` badges, path, sync/dirty/ahead-behind status, last commit summary, active agent/terminal chips, GitHub PR pill (number, state, CI status), and inline remove flow.
  - **Status bar** (`28px`, `canopy-status`): left side shows machine (`This computer` or remote host), active git branch, agent count and `· N needs you` when any agent is blocked. Right side shows a **Board** button (`⌘⇧B`), a **Claude** usage chip (`5h` and `7d` 54px progress bars with percent and reset countdown; turns `blocked` color at ≥80%), and the command palette shortcut hint.
- **Workspace Board overlay** (`mods/board`, `94% × 92%` dialog, solid opaque surfaces): top bar with tab count, live search input, a **N need you** chip (`blocked` tint if any agent is blocked, else `done`), keyboard-shortcuts button, filter menu (`all` / `agents` / `attention`, plus **A card per agent** and **Hide empty columns** toggles), column settings gear, and close button; an optional **Pinned** drop strip; and horizontally arranged status columns (defaults: `Todo` `#8b949e`, `In progress` `#e3b341`, `In review` `#56d364`, `Done` `#c9a26d`) containing one card per tab across all spaces, with the space's mark as the Spaces sidebar draws it (icon, color and style from `canopy-spaces`), branch, agent icons, and status indicator. In per-agent mode (`perAgent` in shared `"board"`) each agent is its own card (`agent:<address>`) showing its program icon, tab, space and branch; a new agent card starts in its tab's column, right where the tab was.
- **Session Keeper** (`mods/session-keeper`): invisible background floating block anchored bottom-end; renders nothing (`null`).

![Canopy Workspace Board](board.png)

## How it behaves

- **Agent statuses** across tabs, Agents sidebar, Trees chips, status bar, and Board cards:
  - `working`: animated `working`-colored spinner (900ms spin).
  - `blocked`: `blocked`-colored dot/accent and `· N needs you` count in the status bar; ranked highest in priority sorting.
  - `done`: `done`-colored dot until viewed (then turns `idle`).
  - `idle`: muted/dim indicator.
- **Tab bar (`canopy-tabs`)**: click selects a tab; drag across tabs reorders via `tab.move`; double-click runs `tab.rename`; right-click opens the shipped `menu` popup; wheel or trackpad vertical scroll switches `tab.prev` / `tab.next`. Clicking **Files**, **Changes**, or **Trees** selects that child of `panel-body` and shows `panel` (or hides it if already open), persisting the open panel per space in `localStorage`.
- **Worktrees panel (`trees`)**: follows the focused terminal's `cwd` and machine. Polls `git worktree list --porcelain` and `git status --porcelain=v2 --branch` every 10s only while visible, and `gh pr list --state all --limit 100` every 60s (preferring an open PR per branch). Clicking a worktree selects its space or opens a new space in that folder; clicking an agent chip focuses its pane or peeks a sub-agent. Clicking remove opens an inline confirmation listing every space, tab, pane, and sub-agent inside that worktree, closes them, waits for terminals to exit, and runs `git worktree remove` (`--force` when dirty or requested) with an optional safe `git branch -d` (pre-checked when the PR is merged). Main and locked worktrees cannot be removed.
- **Workspace Board (`board`)**: opens with `⌘⇧B`, the status-bar **Board** button, or the command palette ("Workspace board"). Single click (after 230ms) switches to that space + tab and closes the board; double-click, pencil icon, or right-click → Rename sets a board-only `alias` in shared `"board"` state without renaming the underlying tab, space, or pane. Dragging a card (5px threshold) lifts a ghost following the pointer, leaves a dashed placeholder, highlights the target column and insertion slot, and drops into the column or Pinned strip (`Esc` or dropping outside cancels). Gear panel edits up to 12 custom statuses (name, icon, color, order, landing column).
  - **Collapsed columns**: the header fold button, double-clicking a column header, or `C` folds a column into a `44px` rail (status bar, unfold icon, status icon, count pill, a `blocked`/`done` dot or `working` spinner; the name is in its tooltip). Rails still take drops (cards land at the end); clicking one expands it. Collapsing and expanding slide the column's width (200ms ease-out) while its content keeps its final width; window resizes snap. Folded ids persist in shared `"board"` as `collapsed`; open columns share the remaining width.
  - **Keyboard**: arrows or `hjkl` move an `accent`-bordered selection (the first press starts on the most urgent card, else the current tab; clicking a card also selects it), `↵`/`O` opens, `⇧←/→` moves to the previous/next status, `⇧↑/↓` reorders, `1`–`9` sends to status N (into a folded column the selection stays behind), `A` cycles cards that need you (blocked first, then finished; unfolds their column), `R`/`F2` rename, `P` pin, `N` new tab in that column, `⇧C` expands all, `/` or `⌘F` search (`↵` opens the selected or first match, `↓` returns to the cards), `?` toggles the shortcuts panel. The selection scrolls into view both ways.
- **Session Keeper (`session-keeper`)**: snapshots local spaces, tab split trees, terminal cwds, and running `claude` / `jcode` sessions every 5s to `~/.config/herdr-app/session-keeper.json`. If `herdr-core` recreates a terminal as a bare shell after a crash or reboot (new PID), it sends the saved resume command via `hc send`. Pressing `⌘⇧T` (`session-keeper.reopen`) pops the most recently closed tab (up to 20 kept), rebuilds its split tree, and resumes each pane's agent.
- **Claude usage (`canopy-status`)**: polls `jcode usage --json` every 120s (caching last good data in shared `"claude.usage"`) and re-renders reset countdowns every 30s.
- **jcode agents (`jcode-agents`)**: whenever local `jcode` agents exist, runs `jcode-info.py` every 5s to resolve terminal PID → `~/.jcode/client_sessions` → session metadata and server icon/name.

## Built from

- **Layout** `layouts/canopy.json`: clone of Herdr 0.1.16's `main` with `theme: "github-dark"`, `window_blur: true`, `terminal_opacity: 0.0`, `colors: { background: "#10121600", canvas: "#101216cc", chrome: "#10121600" }`, `terminal_padding: [14, 12]`, `pane.background: "#00000000"`, `pane.lone: true`, `spaces` → `sidebar-top` (tab bar + `sidebar-stack` of `canopy-spaces` / `bots` / `automations`), `agents` → `jcode-agents`, `tabs` → `canopy-tabs`, `panel-body` stack `[files, changes, trees]`, `status` → `canopy-status`, and `floating` `[keeper → session-keeper]`.
- **Theme** `themes/github-dark.json`: Ghostty GitHub Dark palette (`#101216` background, `#c9d1d9` foreground, `#3b5070` selection, 16 ANSI colors).
- **Keys** `keys.json`: `"cmd-shift-b": "mod.open:board"`, `"cmd-shift-t": "session-keeper.reopen"`.
- **Automations runner** `automations/runner.ts` (Bun): loads modules from `automations/modules/{triggers,actions,sinks}` (`schedule`, `agent` over `hc events`; `bot`, `command`; `inbox`, `notify`), reads automation Markdown files (frontmatter = triggers, precheck, action, target, guards, results; body = prompt), records runs in `data/automations/`, and labels run terminals `herdr.space` / `herdr.tab` / `herdr.run` so they appear as tabs. `lib/launchagent.ts` installs `dev.herdr.runner`.
- **Shipped mods used**: `workspace-chrome` (brand + `{ footer: true }` + icons), `pane`, `files`, `changes`, `new-menu`, `menu`, `prompt`.
- **Custom mods**:
  - `mods/canopy-tabs/` (`main.js`, `mod.json`, `win-*.svg`): cloned `tabs` adding the `trees` toggle when `panel-body` contains a `trees` block. Calls `tab.select`, `tab.move`, `tab.rename`, `tab.close`, `tab.next`, `tab.prev`, `layout.select`, `layout.show`, `layout.hide`, `window.*`.
  - `mods/canopy-status/` (`main.js`, `mod.json`): cloned `workspace-status` adding the Board button (`mod.open:board`) and Claude usage chip via `exec("jcode", ["usage", "--json"])`.
  - `mods/trees/` (`main.js`, `mod.json`, 15 SVG icons): worktrees + GitHub PR panel. Calls `exec("git", ...)`, `exec("gh", ...)`, `space.select`, `space.new`, `space.close`, `tab.close`, `pane.focus`, `pane.close`, `terminal.peek`, `terminal.kill`.
  - `mods/board/` (`main.js`, `logic.js`, `mod.json`, `icons/*.svg`): full-screen kanban overlay storing state in shared `"board"`. `logic.js` holds the pure state, selection, reorder and needs-you logic (tested by `tests/board-logic.test.js` under `node --test`). Calls `space.select`, `tab.select`, `tab.close`, `openOverlay` (`prompt`).
  - `mods/jcode-agents/` (`main.js`, `mod.json`, `jcode-info.py`): cloned `agents` (supports `{ sortMenu: true }` popup; a row shows the name its agent or tab card has on the Workspace Board, from shared `"board"`) running `exec("python3", ["<appHome>/mods/jcode-agents/jcode-info.py", ...addrs])` which calls `hc get` and `ps`.
  - `mods/automations/` (`main.js`, `sidebar-tabs.js`, `editor.js`, `utils.js`, `icons/`): Automations panel, sidebar tab bar, Markdown editor pane and toast bridge. Calls `layout.select`, `exec("bun", ...)`, `watchFolder`, `notify`.
  - `mods/bots/` (`main.js`): bots list reading `hc templates --json` and `bots/<bot>/memory.md`.
  - `mods/canopy-spaces/` (`main.js`, `look.js`, `icons/*.svg`): cloned `spaces` with the avatar styles and look popup (the same mod opened with props `{ look: spaceId }`). Palette: "Spaces: Show as …" (`canopy-spaces.style-<style>`). Stores shared `space.icons`, `space.colors`, `space.avatar`.
  - `mods/session-keeper/` (`main.js`, `mod.json`): background floating mod using `hc` (`get`, `send`), `herdr-app do`, `nextCommand()` (`reopen`), `fs/promises` (`<appHome>/session-keeper.json`), and `notify`.

## Watch out

- **Single translucent layer**: do not add alpha to `colors.background`, `colors.chrome`, or `pane.background`. Sidebar and chrome paint multiple nested containers, so giving them non-zero alpha causes uneven dark bands; adjust overall glass opacity solely via the alpha byte of `colors.canvas` (`#101216cc`).
- **`terminal_opacity: 0.0`**: Herdr requires `0.0` (not `0.8`) with `window_blur: true` so the terminal lets `canvas` and desktop blur show through cleanly.
- **Optional CLI tools**:
  - `trees` uses `git` (required for worktrees) and `gh` (optional — without it, worktrees still render and PR pills are skipped).
  - `canopy-status` polls `jcode usage --json` for the Claude 5h/7d meter; without `jcode` logged into Anthropic, the chip displays `usage unavailable`.
  - `jcode-agents` calls `python3` + `jcode-info.py` only when a running agent matches `jcode`; non-`jcode` agents (Claude Code, Codex, Gemini, Antigravity, etc.) work identically to the shipped `agents` mod.
- **Scope & limits**:
  - `session-keeper` tracks local spaces only (remote spaces are skipped), keeps the last 20 closed tabs, and auto-resumes `claude` and `jcode` sessions.
  - `board` caps custom columns at 12 and uses solid opaque surfaces even over the translucent window.
  - `trees` fetches up to 100 PRs per repo and only polls while the panel is visible.
- **Automations**: the runner needs `bun` and the LaunchAgent is macOS-only. A sleeping Mac runs nothing; missed fires catch up on wake within `grace`. Keep `chain_depth` low on `agent` triggers so a finished run can't retrigger itself forever. Example automations ship disabled and point at `~/code/my-repo`.
- **Windows / Linux keys**: `keys.json` uses macOS `cmd-shift-b` / `cmd-shift-t`; rebind to `ctrl-shift-*` on Linux/Windows if preferred.

## Done when

- `herdr-app check` passes on all nine mods (`automations`, `board`, `bots`, `canopy-spaces`, `canopy-status`, `canopy-tabs`, `jcode-agents`, `session-keeper`, `trees`).
- The sidebar tab bar shows icons with the active tab's name, the pill slides between tabs, and widths never change when a badge appears.
- Clicking a space's avatar opens the look popup; picking an icon, color or style updates the list immediately.
- Enabling an automation and pressing Run now opens a run tab and, once it finishes, an inbox entry.
- Switching to `canopy` renders the frosted GitHub Dark translucent window (`window_blur: true`) with uniform opacity across sidebar, tabs, panes, and status bar.
- Clicking **Trees** in the tab bar opens the right-hand worktrees panel showing the focused repo's checkouts, branch state, active agents, and PR pills (when `gh` is authenticated).
- Pressing `⌘⇧B` (or clicking **Board** in the status bar) opens the kanban overlay with one card per tab, drag-and-drop between columns works, and renaming a card updates only its board alias.
- Closing a tab and pressing `⌘⇧T` reopens the tab with its split layout restored via `session-keeper`.
- The status bar displays the **Board** button and the **Claude** 5h/7d usage chip (or `usage unavailable` gracefully if `jcode` is absent).
