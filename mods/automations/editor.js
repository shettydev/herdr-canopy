import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState } from "gpui-base";
import { appHome, exec, theme, settings, readTextFile, notify, run, props } from "herdr";
import * as fs from "fs/promises";
import { bunCommand, CHROME_ICON, sendRunnerCommand } from "./utils.js";

export class FileEditorController {
  constructor(filePath, title) {
    this.filePath = filePath;
    this.title = title || filePath.split("/").pop() || "File";
    this.editor = null;
    this.savedText = "";
    this.dirty = false;
    this.loading = true;
    this.saving = false;
    this.error = null;
    this.savedBadge = false;
  }

  init(cx) {
    this.load(cx);
  }

  close() {
    this.editor?.release();
    this.editor = null;
  }

  load(cx) {
    this.loading = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const text = (await readTextFile(this.filePath)) ?? "";
        this.savedText = text;
        this.dirty = false;
        const t = theme();
        const ext = this.filePath.includes(".") ? this.filePath.split(".").pop().toLowerCase() : "md";
        const language = ext === "md" || ext === "markdown" ? "markdown" : ext;
        this.editor?.release();
        this.editor = EditorState.new({
          language,
          value: text,
          readonly: false,
          soft_wrap: true,
          tab_size: 2,
          font_family: settings().font_family,
          syntax: {
            heading: t.accent,
            strong: t.foreground,
            emphasis: t.ansi5,
            code: t.ansi2,
            quote: t.muted,
            list: t.ansi4,
            link: t.ansi6,
            keyword: t.ansi5,
            string: t.ansi2,
            comment: t.dim,
            function: t.ansi4,
            type: t.ansi3,
            number: t.ansi1,
            constant: t.ansi6,
          },
        });
        this.editor.on("change", (_e, cx) => {
          const next = this.editor?.value() ?? "";
          const isDirty = next !== this.savedText;
          if (isDirty !== this.dirty || this.savedBadge) {
            this.dirty = isDirty;
            this.savedBadge = false;
            cx.notify();
          }
        });
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  save(cx) {
    if (!this.editor || this.saving) return;
    this.saving = true;
    this.error = null;
    cx.notify();
    const content = this.editor.value();
    cx.spawn(async (cx) => {
      try {
        if (this.filePath.startsWith(appHome())) {
          await fs.writeFile(this.filePath, content, "utf8");
        } else {
          const r = await exec(await bunCommand(), [
            "-e",
            `const fs = require("node:fs"); const p = require("node:path"); fs.mkdirSync(p.dirname(process.argv[1]), { recursive: true }); fs.writeFileSync(process.argv[1], process.argv[2], "utf8");`,
            this.filePath,
            content,
          ]);
          if (r.code !== 0) throw new Error(r.stderr || "Write failed");
        }
        this.savedText = content;
        this.dirty = false;
        this.savedBadge = true;
        await sendRunnerCommand({ type: "reload" }).catch(() => {});
        notify({ title: "Saved", body: this.title, level: "success", timeout: 2000 });
      } catch (e) {
        this.error = `Save failed: ${e?.message ?? e}`;
      } finally {
        this.saving = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const s = settings();
    const shortPath = this.filePath.replace(/^\/Users\/[^/]+/, "~");

    return v_flex()
      .id("auto-editor-root")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((e, cx) => {
        if ((e.modifiers?.platform || e.modifiers?.control) && e.key?.toLowerCase() === "s") {
          this.save(cx);
        }
      })
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome)
          .child(svg(CHROME_ICON("file-text")).size(14).flex_none().text_color(t.muted))
          .child(div().font_semibold().truncate().child(this.title))
          .when(this.dirty, (el) =>
            el.child(
              div()
                .px(5)
                .h(16)
                .rounded(4)
                .flex()
                .items_center()
                .text_size(10.5)
                .bg(t.blocked + "24")
                .text_color(t.blocked)
                .child("Unsaved"),
            ),
          )
          .when(this.savedBadge && !this.dirty, (el) =>
            el.child(div().text_size(11).text_color(t.ansi2).child("Saved")),
          )
          .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(shortPath))
          .when(this.dirty, (el) =>
            el.child(
              div()
                .id("editor-revert")
                .h(24)
                .px(8)
                .rounded(6)
                .flex()
                .items_center()
                .text_size(11.5)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => this.load(cx))
                .child("Revert"),
            ),
          )
          .child(
            div()
              .id("editor-save")
              .h(24)
              .px(10)
              .rounded(6)
              .flex()
              .items_center()
              .text_size(11.5)
              .font_medium()
              .cursor_pointer()
              .when(this.dirty, (el) => el.bg(t.accent).text_color(t.accent_foreground))
              .when(!this.dirty, (el) => el.bg(t.raised).text_color(t.muted).hover((st) => st.bg(t.hover).text_color(t.foreground)))
              .tooltip("Save file (⌘S)")
              .on_click((_e, cx) => this.save(cx))
              .child(this.saving ? "Saving…" : "Save"),
          )
          .when(Boolean(props()?.pane), (el) =>
            el.child(
              div()
                .id("editor-close")
                .size(24)
                .rounded(6)
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.dim)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover).text_color(t.foreground))
                .tooltip("Close pane")
                .on_click(() => run("pane.close", { pane: props().pane }))
                .child(svg(CHROME_ICON("x")).size(13)),
            ),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          div()
            .px(12)
            .py(6)
            .bg(t.blocked + "20")
            .text_size(11.5)
            .text_color(t.blocked)
            .child(this.error),
        ),
      )
      .child(
        this.editor
          ? Editor.new(this.editor)
              .font_family(s.font_family)
              .text_size(s.font_size ?? 14)
              .flex_1()
              .min_h(0)
          : div()
              .p(14)
              .text_size(12.5)
              .text_color(t.dim)
              .child(this.loading ? "Loading file…" : "Unable to open editor"),
      );
  }
}
