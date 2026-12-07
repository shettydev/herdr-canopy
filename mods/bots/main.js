import { View, div, svg } from "gpui-kit";
import { Button, v_flex, h_flex } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  focused,
  hc,
  home,
  layout,
  notify,
  panes,
  readTextFile,
  run,
  spaces,
  terminals,
  theme,
  watchFolder,
  window,
} from "herdr";
import * as fs from "fs/promises";

const CHROME_ICON = (n) => `mods/workspace-chrome/${n}.svg`;
const AUTO_ICON = (n) => `mods/automations/icons/${n}.svg`;
const SPIN_MS = 900; // one full turn of the refresh icon
const MARK = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a"];

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const isNarrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const templatesDir = () => `${home()}/.config/herdr-core/templates`;
const botsDir = () => `${appHome()}/bots`;
const stateFile = () => `${appHome()}/data/automations/state.json`;

function botColor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return MARK[h % MARK.length];
}

function parseSimpleFrontmatter(raw) {
  const text = (raw || "").replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { data: {}, body: text.trim() };
  const end = text.indexOf("\n---", 3);
  if (end === -1) return { data: {}, body: text.trim() };
  const data = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (m) data[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return { data, body: text.slice(end + 4).trim() };
}

function openEditorPane(file, title) {
  const f = focused();
  const props = { editFile: file, title };
  if (f?.pane) run("pane.split", { direction: "right", pane: f.pane, mod: "automations", props });
  else run("tab.new", { name: title, mod: "automations", props });
}

function openBotForm(id) {
  const title = id ? `Edit ${id}` : "New bot";
  run("tab.new", { name: title, mod: "automations", props: { botForm: true, botId: id, title } });
}

function activeFolder() {
  const f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const sp = spaces().find((s) => s.active);
  return pane?.cwd || f?.cwd || sp?.folder || home();
}

export default class Bots extends View {
  init(_props, cx) {
    this.bots = [];
    this.automations = [];
    this.loading = true;
    this.starting = new Set();
    this.watches = new Map(); // dir -> its pending watch (one per folder, replaced each event)
    this.shown = "";          // what the list showed last, to skip redraws when nothing changed

    if (checking()) {
      this.loading = false;
      return;
    }

    this.refresh(cx);
    this.watchDir(templatesDir(), cx, () => this.loadBots());
    this.watchDir(botsDir(), cx, () => this.loadBots());
    // Only the runner's automation list is read from here; templates come from the watches above.
    this.watchDir(`${appHome()}/data/automations`, cx, () => this.loadAutomations());
    // A backstop for changes a watch missed (a folder made after start). Every redraw of a mod
    // redraws the whole window, so it only redraws when the list changed.
    cx.timer.every(60_000, (cx) => {
      if (window()?.visible === false) return;
      this.refresh(cx);
    });
  }

  async close() {
    for (const w of this.watches.values()) w?.cancel();
  }

  watchDir(dir, cx, load) {
    cx.spawn(async (cx) => {
      for (;;) {
        try {
          const w = watchFolder(dir);
          this.watches.set(dir, w);
          const changed = await w;
          if (!changed.length) break;
          await load();
          if (this.changed()) cx.notify();
        } catch {
          await cx.sleep(5000);
        }
      }
    });
  }

  // Runs on a timer and from the refresh button. A manual refresh holds the spinner for one
  // full turn even when the reload is instant, then confirms with a brief check mark.
  refresh(cx, manual = false) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.spinning = manual;
    this.refreshed = false;
    if (manual) cx.notify();
    const wasLoading = this.loading;
    cx.spawn(async (cx) => {
      const started = Date.now();
      await this.loadBots();
      if (manual) await cx.sleep(Math.max(0, SPIN_MS - (Date.now() - started)));
      this.loading = false;
      this.refreshing = false;
      this.spinning = false;
      this.refreshed = manual;
      if (this.changed() || manual || wasLoading) cx.notify();
      if (manual) {
        await cx.sleep(1400);
        this.refreshed = false;
        cx.notify();
      }
    });
  }

  async loadBots() {
    const byId = new Map();

    // 1. Read hc templates (`~/.config/herdr-core/templates/*.md`)
    try {
      const r = await hc(["templates", "--json"]);
      if (r.code === 0) {
        const list = JSON.parse(r.stdout || "{}").templates ?? [];
        for (const tpl of list) {
          const id = tpl.name;
          const file = `${templatesDir()}/${id}.md`;
          const raw = await readTextFile(file);
          const parsed = parseSimpleFrontmatter(raw || "");
          byId.set(id, {
            id,
            name: parsed.data.name || id,
            description: tpl.description || parsed.data.description || "",
            command: tpl.command || parsed.data.command || "jcode",
            readonly: parsed.data.readonly === "true",
            personaFile: file,
            memoryFile: `${botsDir()}/${id}/memory.md`,
            memoryLines: 0,
          });
        }
      }
    } catch {}

    // 2. Also detect any bot folders in `~/.config/herdr-app/bots/`
    try {
      const entries = await fs.readdir(botsDir());
      for (const id of entries) {
        if (id.startsWith(".")) continue;
        const memFile = `${botsDir()}/${id}/memory.md`;
        const memRaw = await readTextFile(memFile);
        const lines = memRaw ? memRaw.split("\n").filter((l) => l.trim() && !l.startsWith("#")).length : 0;
        if (byId.has(id)) {
          byId.get(id).memoryLines = lines;
        } else {
          const personaFile = `${templatesDir()}/${id}.md`;
          const raw = await readTextFile(personaFile);
          const parsed = parseSimpleFrontmatter(raw || "");
          byId.set(id, {
            id,
            name: parsed.data.name || id,
            description: parsed.data.description || "",
            command: parsed.data.command || "jcode",
            readonly: parsed.data.readonly === "true",
            personaFile,
            memoryFile: memFile,
            memoryLines: lines,
          });
        }
      }
    } catch {}

    // Ensure memory line counts for template-only bots
    for (const bot of byId.values()) {
      if (bot.memoryLines === 0) {
        const memRaw = await readTextFile(bot.memoryFile);
        if (memRaw) bot.memoryLines = memRaw.split("\n").filter((l) => l.trim() && !l.startsWith("#")).length;
      }
    }

    // 3. Load automation references from runner snapshot
    await this.loadAutomations();

    this.bots = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async loadAutomations() {
    try {
      const stRaw = await readTextFile(stateFile());
      const st = stRaw ? JSON.parse(stRaw) : null;
      this.automations = st?.automations ?? [];
    } catch {
      this.automations = [];
    }
  }

  // True when the bots or the automations that use them differ from the last call.
  changed() {
    const key = JSON.stringify([this.bots, this.automations.map((a) => [a.id, a.name, a.enabled, a.action, a.runningRun?.id ?? null, a.lastRun?.id ?? null])]);
    if (key === this.shown) return false;
    this.shown = key;
    return true;
  }

  liveInstance(botId) {
    const terms = terminals().filter((t) => t.state === "live");
    const agList = agents();
    const match = terms.find((t) => t.labels?.["herdr.bot"] === botId || t.template === botId);
    if (!match) return null;
    const ag = agList.find((a) => a.address === match.address);
    return {
      address: match.address,
      pane: ag?.pane ?? null,
      status: ag?.status ?? match.status ?? "idle",
      spaceName: ag?.space_name ?? null,
    };
  }

  startBot(bot, cx) {
    if (this.starting.has(bot.id)) return;
    this.starting.add(bot.id);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const sp = spaces().find((s) => s.active);
        const cwd = activeFolder();
        const tabId = `tb${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
        const spaceId = sp?.id?.includes("/") ? sp.id.split("/")[1] : sp?.id;
        await fs.mkdir(`${botsDir()}/${bot.id}`, { recursive: true });
        const memRaw = (await readTextFile(bot.memoryFile)) || "";
        const task = memRaw.trim()
          ? `Read your memory at ${bot.memoryFile} for context, then greet me briefly and wait for my task.`
          : `Ready as standing bot "${bot.name}". Greet me briefly and wait for my task.`;

        const args = [
          "run",
          "--bg",
          "--keep",
          "--no-parent",
          "--no-notify",
          "--json",
          "--cwd",
          cwd,
          "--label",
          `herdr.bot=${bot.id}`,
        ];
        if (spaceId) args.push("--label", `herdr.space=${spaceId}`);
        args.push("--label", `herdr.tab=${tabId}`);
        args.push(bot.id, task);

        const r = await hc(args);
        if (r.code !== 0) {
          throw new Error(r.stderr || r.stdout || "Failed to start bot");
        }
        let addr = null;
        try { addr = JSON.parse(r.stdout || "{}").address; } catch {}
        await cx.sleep(400);
        if (addr) run("pane.focus", { terminal: addr });
        notify({ title: `Started ${bot.name}`, body: cwd.replace(/^\/Users\/[^/]+/, "~"), level: "success", timeout: 2500 });
      } catch (e) {
        notify({ title: `Couldn't start ${bot.name}`, body: String(e?.message ?? e), level: "error", timeout: 4000 });
      } finally {
        this.starting.delete(bot.id);
        cx.notify();
      }
    });
  }

  statusIndicator(t, live) {
    if (!live) return div().size(7).rounded_full().flex_none().border(1.5).border_color(t.dim);
    if (live.status === "working") {
      return svg(CHROME_ICON("spinner")).size(12).flex_none().text_color(t.working).spin(900);
    }
    if (live.status === "blocked") {
      return div()
        .px(5)
        .h(15)
        .rounded(4)
        .bg(t.blocked + "26")
        .text_size(9.5)
        .font_semibold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .child("Needs you");
    }
    if (live.status === "done") return div().size(7).rounded_full().flex_none().bg(t.done);
    return div().size(7).rounded_full().flex_none().bg(t.ansi2);
  }

  renderBotCard(bot, t, cx) {
    const live = this.liveInstance(bot.id);
    const starting = this.starting.has(bot.id);
    const linked = this.automations.filter((a) => a.action?.cfg?.bot === bot.id);
    const avatarBg = botColor(bot.id);

    return v_flex()
      .id(`bot-card-${bot.id}`)
      .p(8)
      .gap(6)
      .rounded(8)
      .bg(live ? t.surface : t.chrome)
      .border_1()
      .border_color(live?.status === "blocked" ? t.blocked + "66" : t.border)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .size(20)
              .flex_none()
              .rounded(5)
              .bg(avatarBg)
              .items_center()
              .justify_center()
              .text_size(10.5)
              .font_bold()
              .text_color("#ffffff")
              .child(bot.name.slice(0, 1).toUpperCase()),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(
                h_flex()
                  .gap(5)
                  .items_center()
                  .child(div().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(bot.name))
                  .child(this.statusIndicator(t, live)),
              )
              .child(
                div()
                  .truncate()
                  .text_size(10.5)
                  .text_color(t.muted)
                  .child(bot.command || "jcode"),
              ),
          )
          .child(
            div()
              .id(`bot-edit-${bot.id}`)
              .size(22)
              .flex_none()
              .rounded(5)
              .flex()
              .items_center()
              .justify_center()
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(`Edit ${bot.name}`)
              .on_click(() => openBotForm(bot.id))
              .child(svg(CHROME_ICON("square-pen")).size(12.5)),
          )
          .child(
            div()
              .id(`bot-act-${bot.id}`)
              .h(22)
              .px(8)
              .rounded(5)
              .flex()
              .items_center()
              .text_size(11)
              .font_medium()
              .cursor_pointer()
              .when(Boolean(live), (el) =>
                el.bg(t.accent).text_color(t.accent_foreground).tooltip(`Focus ${bot.name} (${live.address})`),
              )
              .when(!live, (el) =>
                el.bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)).tooltip(`Start ${bot.name} in current folder`),
              )
              .on_click((_e, cx) => {
                if (live) {
                  run("pane.focus", live.pane ? { pane: live.pane } : { terminal: live.address });
                } else {
                  this.startBot(bot, cx);
                }
              })
              .child(starting ? "…" : live ? "Focus" : "Start"),
          ),
      )
      .when(Boolean(bot.description), (el) =>
        el.child(div().text_size(11).text_color(t.muted).truncate().child(bot.description)),
      )
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .child(
            h_flex()
              .id(`bot-mem-${bot.id}`)
              .flex_1()
              .h(22)
              .px(6)
              .gap(4)
              .rounded(5)
              .bg(t.raised)
              .border_1()
              .border_color(t.border)
              .items_center()
              .justify_center()
              .text_size(10.5)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(`Open ${bot.memoryFile}`)
              .on_click(async () => {
                await fs.mkdir(`${botsDir()}/${bot.id}`, { recursive: true });
                if ((await readTextFile(bot.memoryFile)) === null) {
                  await fs.writeFile(bot.memoryFile, `# ${bot.name} Memory\n\n`, "utf8");
                }
                openEditorPane(bot.memoryFile, `${bot.id} · memory.md`);
              })
              .child(svg(AUTO_ICON("brain")).size(11).flex_none())
              .child(bot.memoryLines > 0 ? `Memory (${bot.memoryLines})` : "Memory"),
          )
          .child(
            h_flex()
              .id(`bot-persona-${bot.id}`)
              .flex_1()
              .h(22)
              .px(6)
              .gap(4)
              .rounded(5)
              .bg(t.raised)
              .border_1()
              .border_color(t.border)
              .items_center()
              .justify_center()
              .text_size(10.5)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(`Open ${bot.personaFile}`)
              .on_click(() => openEditorPane(bot.personaFile, `${bot.id} · persona.md`))
              .child(svg(CHROME_ICON("file-text")).size(11).flex_none())
              .child("Persona"),
          ),
      )
      .when(linked.length > 0, (el) =>
        el.child(
          v_flex()
            .gap(2)
            .pt(2)
            .border_t(1)
            .border_color(t.border)
            .child(div().text_size(10.5).text_color(t.muted).child(`Used by ${linked.length} automation${linked.length === 1 ? "" : "s"}`))
            .children(
              linked.map((a) =>
                h_flex()
                  .id(`bot-auto-${bot.id}-${a.id}`)
                  .h(20)
                  .px(4)
                  .gap(5)
                  .rounded(4)
                  .items_center()
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => run("layout.select", { stack: "sidebar-stack", child: "automations" }))
                  .child(div().size(5).rounded_full().flex_none().bg(a.runningRun ? t.working : a.enabled ? t.ansi2 : t.dim))
                  .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(a.name)),
              ),
            ),
        ),
      );
  }

  refreshButton(t) {
    const done = t.done ?? t.ansi2;
    const label = this.spinning && !this.refreshed ? "Refreshing bots…" : this.refreshed ? "Bots updated" : "Refresh bots";
    return Button.new("bot-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5)
      .text_color(this.spinning ? t.accent : this.refreshed ? done : t.dim)
      .when(this.spinning, (el) => el.bg(t.accent + "24"))
      .when(!this.spinning && this.refreshed, (el) => el.bg(done + "24"))
      .disabled(Boolean(this.spinning))
      .when(!this.spinning, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .focus((s) => s.bg(t.selected).text_color(t.foreground))
      .accessibility_label(label).tooltip(label)
      .on_click((_e, cx) => this.refresh(cx, true))
      .child(this.refreshed && !this.spinning
        ? svg("mods/bots/check.svg").size(13).flex_none()
        : svg(AUTO_ICON("refresh")).size(13).flex_none().when(Boolean(this.spinning), (el) => el.spin(SPIN_MS)));
  }

  render(cx) {
    const t = theme();
    const collapsed = isNarrow();

    if (collapsed) {
      return v_flex()
        .size_full()
        .min_h(0)
        .bg(t.chrome)
        .py(6)
        .gap(5)
        .items_center()
        .children(
          this.bots.map((bot) => {
            const live = this.liveInstance(bot.id);
            return div()
              .id(`bot-rail-${bot.id}`)
              .relative()
              .size(28)
              .rounded(6)
              .bg(live ? t.selected : t.surface)
              .flex()
              .items_center()
              .justify_center()
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .tooltip(`${bot.name} (${live ? live.status : "offline"})`)
              .on_click((_e, cx) => {
                if (live) run("pane.focus", live.pane ? { pane: live.pane } : { terminal: live.address });
                else this.startBot(bot, cx);
              })
              .child(div().text_size(11).font_bold().text_color(t.foreground).child(bot.name.slice(0, 1).toUpperCase()))
              .when(Boolean(live), (el) =>
                el.child(
                  div()
                    .absolute()
                    .right(2)
                    .bottom(2)
                    .size(6)
                    .rounded_full()
                    .bg(live.status === "blocked" ? t.blocked : live.status === "working" ? t.working : t.ansi2),
                ),
              );
          }),
        );
    }

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(14)
          .pr(8)
          .items_center()
          .justify_between()
          .flex_none()
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Bots"))
              .when(this.bots.length > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(String(this.bots.length)))),
          )
          .child(h_flex().gap(2).items_center().child(this.refreshButton(t)).child(
            div()
              .id("bot-new")
              .size(22)
              .rounded(5)
              .flex()
              .items_center()
              .justify_center()
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("New bot")
              .on_click(() => openBotForm())
              .child(svg(CHROME_ICON("plus")).size(13)),
          )),
      )
      .child(
        v_flex()
          .id("bots-scroll")
          .flex_1()
          .min_h(0)
          .px(8)
          .pb(12)
          .gap(6)
          .overflow_y_scrollbar()
          .mode("always")
          .when(this.loading, (el) =>
            el.child(div().px(6).py(8).text_size(11.5).text_color(t.dim).child("Loading bots…")),
          )
          .when(!this.loading && this.bots.length === 0, (el) =>
            el.child(
              v_flex()
                .p(10)
                .gap(6)
                .rounded(8)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .child(div().text_size(12).font_medium().text_color(t.foreground).child("No bots yet"))
                .child(
                  div()
                    .text_size(11)
                    .text_color(t.dim)
                    .child("A bot is a standing persona: an agent with instructions and a memory file you can start any time or run from an automation."),
                )
                .child(
                  div()
                    .id("bot-empty-create")
                    .self_start()
                    .px(8)
                    .h(24)
                    .rounded(6)
                    .bg(t.accent)
                    .text_color(t.accent_foreground)
                    .flex()
                    .items_center()
                    .text_size(11.5)
                    .font_medium()
                    .cursor_pointer()
                    .on_click(() => openBotForm())
                    .child("New bot"),
                ),
            ),
          )
          .when(!this.loading && this.bots.length > 0, (el) =>
            el.children(this.bots.map((bot) => this.renderBotCard(bot, t, cx))),
          ),
      );
  }
}
