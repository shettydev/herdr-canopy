import { div, image, svg } from "gpui-kit";
import { Button, Checkbox, Input, Textarea, h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";
import { DAYS, EVERY_DAY, WEEKDAYS } from "./schedule-form.js";
import { ICON } from "./utils.js";

export function button(t, id, label, activate, { primary = false, selected = false, disabled = false, danger = false, accessible = label } = {}) {
  const tone = danger ? t.ansi1 : t.accent;
  return Button.new(id)
    .h(30).px(10).rounded(6).flex().items_center().justify_center()
    .text_size(12).font_medium().accessibility_label(accessible)
    .border_1().border_color(primary || selected || danger ? tone : t.border)
    .bg(primary ? t.accent : selected ? t.selected : t.raised)
    .text_color(primary ? t.accent_foreground : danger ? tone : t.foreground)
    .focus((s) => s.border_color(t.foreground))
    .disabled(disabled).selected(selected)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.border_color(t.foreground)))
    .on_click(activate).child(label);
}

export function field(t, form, key, label, hint, multiline = false, errorKey = key) {
  const error = form.errors[errorKey];
  const input = (multiline ? Textarea : Input).new(form.fields[key])
    .w_full().min_w(0).h(multiline ? 116 : 32).px(9).rounded(6)
    .bg(t.background).text_color(t.foreground).text_size(13)
    .border_1().border_color(error ? t.blocked : t.input)
    .accessibility_label(error ? `${label}. ${error}` : label)
    .focus((s) => s.border_color(t.accent));
  return v_flex().gap(4).w_full().flex_none()
    .child(div().text_size(12).font_medium().child(label))
    .child(input)
    .when(Boolean(error || hint), (el) =>
      el.child(div().text_size(11).text_color(error ? t.blocked : t.muted).child(error || hint)),
    );
}

export function choices(t, form, key, label, options) {
  return v_flex().gap(6).flex_none()
    .child(div().text_size(12).font_medium().child(label))
    .child(h_flex().gap(6).flex_wrap().children(options.map(([value, text]) =>
      button(t, `automation-${key}-${value}`, text, (_e, cx) => form.change(key, value, cx), {
        selected: form.draft[key] === value,
        disabled: Boolean(form.saving),
      }),
    )));
}

export function checkbox(t, form, key, label) {
  const checked = Boolean(form.draft[key]);
  return Checkbox.new(`automation-${key}`).h(28).px(4).gap(8).rounded(6).flex().items_center()
    .self_start().cursor_pointer().text_size(12.5).accessibility_label(label)
    .checked(checked).disabled(Boolean(form.saving))
    .focus((s) => s.bg(t.selected)).hover((s) => s.bg(t.hover))
    .on_change((value, cx) => form.change(key, value, cx))
    .child(div().size(16).flex_none().rounded(4).border_1()
      .border_color(checked ? t.accent : t.input)
      .bg(checked ? t.accent : t.background).text_color(t.accent_foreground)
      .flex().justify_center().items_center()
      .when(checked, (el) => el.child("✓")))
    .child(label);
}

function agentIcon(t, agent) {
  if (!agent.icon) return div().size(14).flex_none();
  return agent.tint ? svg(agent.icon).size(14).flex_none().text_color(t.foreground) : image(agent.icon).size(14).flex_none();
}

export function agentPicker(t, form, hint = "Starts a fresh session each run and types the instructions in once it is ready.") {
  const chosen = form.draft.agent;
  const installed = form.agents ?? [];
  const missing = chosen && form.agents && !installed.some((agent) => agent.key === chosen.key);
  const error = form.errors.agent;
  const status = form.agentsFailed ? "Could not check installed agents."
    : !form.agents ? "Checking installed agents…"
    : installed.length === 0 && !chosen ? "No supported agents are installed on this machine." : null;
  const chip = (agent, selected, note) => Button.new(`automation-agent-${agent.key}`)
    .h(32).px(10).gap(8).rounded(6).flex().items_center()
    .text_size(12.5).accessibility_label(note ? `${agent.name}, ${note}` : agent.name)
    .border_1().border_color(selected ? t.accent : t.border)
    .bg(selected ? t.selected : t.raised).text_color(t.foreground)
    .focus((s) => s.border_color(t.foreground))
    .selected(selected).disabled(Boolean(form.saving))
    .when(!form.saving, (el) => el.cursor_pointer().hover((s) => s.border_color(t.foreground)))
    .on_click((_e, cx) => form.chooseAgent(agent, cx))
    .child(agentIcon(t, agent))
    .child(agent.name)
    .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(t.muted).child(note)))
    .when(selected, (el) => el.child(div().text_size(12).text_color(t.accent).child("✓")));
  return v_flex().gap(6).flex_none()
    .child(div().text_size(12).font_medium().child("Agent"))
    .child(h_flex().gap(6).flex_wrap()
      .when(Boolean(missing), (el) => el.child(chip({ ...chosen, icon: null, run: chosen.argv }, true, "not installed")))
      .children(installed.map((agent) => chip(agent, chosen?.key === agent.key))))
    .when(Boolean(status), (el) => el.child(div().text_size(11).text_color(t.muted).child(status)))
    .child(div().text_size(11).text_color(error ? t.blocked : t.muted)
      .child(error || hint));
}

export function section(t, title, description) {
  return v_flex().w_full().flex_none().gap(12).p(14).rounded(8).bg(t.surface).border_1().border_color(t.border)
    .child(v_flex().gap(3)
      .child(div().text_size(14).font_semibold().child(title))
      .child(div().text_size(12).text_color(t.muted).child(description)));
}

const SCHEDULE_FIELDS = {
  cron: ["Cron expression", "Enter minute, hour, day of month, month, and day of week."],
  every: ["Interval", "Use a duration such as 30m or 2h."],
  once: ["Date and time", "Use a timestamp with an offset, such as 2027-01-20T09:00:00+05:30."],
};

function timeControls(t, form, mode) {
  const timing = form.timing[mode];
  const recurring = mode === "cron";
  const set = (key, value) => (_e, cx) => form.changeTiming(key, value, cx);
  const option = (id, label, key, value, selected, accessible) => button(t, `automation-time-${id}`, label, set(key, value), {
    selected, disabled: form.saving, accessible,
  });
  const modeSwitch = timing.custom ? "Use day and time controls" : recurring ? "Use custom cron" : "Use an exact timestamp";
  if (timing.custom) {
    return v_flex().gap(8)
      .child(field(t, form, "schedule", ...SCHEDULE_FIELDS[mode]))
      .child(option("switch", modeSwitch, "custom", false, false).self_start());
  }

  return v_flex().gap(10)
    .when(recurring, (el) => el
      .child(div().text_size(12).font_medium().child("Run on"))
      .child(h_flex().gap(6).flex_wrap()
        .child(option("daily", "Every day", "days", EVERY_DAY, timing.days.length === 7))
        .child(option("weekdays", "Weekdays", "days", WEEKDAYS, timing.days.slice().sort().join() === WEEKDAYS.join())))
      .child(h_flex().gap(6).flex_wrap().children(DAYS.map(([label, accessible], day) => {
        const selected = timing.days.includes(day);
        const days = selected ? timing.days.filter((value) => value !== day) : [...timing.days, day];
        return option(`day-${day}`, label, "days", days, selected, accessible);
      }))))
    .when(!recurring, (el) => el.child(field(t, form, "date", "Date", "Use YYYY-MM-DD. Runs in the runner’s local timezone.").max_w(240)))
    .child(v_flex().gap(4)
      .child(h_flex().items_end().gap(6).flex_wrap()
        .child(field(t, form, "clock", "Time", null, false, "clock").w(112))
        .child(option("am", "AM", "period", "AM", timing.period === "AM"))
        .child(option("pm", "PM", "period", "PM", timing.period === "PM")))
      .when(Boolean(form.errors.schedule), (el) => el.child(div().text_size(11).text_color(t.blocked).child(form.errors.schedule))))
    .child(option("switch", modeSwitch, "custom", true, false).self_start());
}

function triggerSection(t, form) {
  const { trigger, scheduleMode } = form.draft;
  return section(t, "Trigger", "Choose when this automation should run.")
    .child(choices(t, form, "trigger", "Run when", [
      ["schedule", "On a schedule"], ["agent", "An agent finishes"], ["manual", "Manually"],
    ]))
    .when(trigger === "schedule", (el) => el
      .child(choices(t, form, "scheduleMode", "Frequency", [["cron", "Recurring"], ["every", "At an interval"], ["once", "Once"]]))
      .when(scheduleMode !== "every", (el) => el.child(timeControls(t, form, scheduleMode)))
      .when(scheduleMode === "every", (el) => el.child(field(t, form, "schedule", ...SCHEDULE_FIELDS.every)))
      .when(scheduleMode === "cron", (el) => el.child(field(t, form, "timezone", "Timezone", "Optional · use a name such as America/New_York."))))
    .when(trigger === "agent", (el) => el
      .child(field(t, form, "agentSpace", "Space filter", "Optional · separate multiple spaces with commas."))
      .child(field(t, form, "agentApps", "Agent app filter", "Optional · for example, opencode, jcode.")))
    .when(trigger === "manual", (el) => el.child(div().text_size(12).text_color(t.muted).child("Start it with Run now from the Automations sidebar.")));
}

function formSections(t, form) {
  return [
    section(t, "Details", "Give the rule a name you’ll recognize in the sidebar.")
      .child(field(t, form, "name", "Name"))
      .when(Boolean(form.file), (el) => el.child(checkbox(t, form, "enabled", "Enabled"))),
    triggerSection(t, form),
    section(t, "Action", "Choose what runs the task, then describe it.")
      .child(choices(t, form, "actionType", "Run with", [["agent", "Installed agent"], ["template", "Bot template"]]))
      .when(form.draft.actionType === "agent", (el) => el.child(agentPicker(t, form)))
      .when(form.draft.actionType !== "agent", (el) =>
        el.child(field(t, form, "bot", "Bot template", "Use the template name as shown under Bots.")))
      .child(field(t, form, "folder", "Target folder", "Optional · leave blank to use the automation’s default target."))
      .child(field(t, form, "instructions", "Instructions", "Markdown is supported.", true)),
    section(t, "Results", "Run results are saved to the Automations inbox.")
      .child(checkbox(t, form, "notify", "Also show desktop notifications")),
    button(t, "automation-advanced", form.advanced ? "Hide advanced settings" : "Show advanced settings", (_e, cx) => {
      form.advanced = !form.advanced;
      cx.notify();
    }).self_start(),
    ...(form.advanced ? [
      section(t, "Advanced settings", "Adjust where the bot runs and how often it can run.")
        .child(checkbox(t, form, "worktree", "Use a new Git worktree for each run"))
        .when(form.draft.trigger === "schedule", (el) =>
          el.child(field(t, form, "grace", "Catch-up window", "How long a missed run can still start.")),
        )
        .child(field(t, form, "precheck", "Precheck command", "Optional · run only if this command succeeds."))
        .child(field(t, form, "cooldown", "Cooldown", "Minimum time between runs, such as 15m."))
        .child(field(t, form, "maxPerDay", "Daily run limit")),
    ] : []),
  ];
}

// The page shared by the automation and bot forms: a scrolling body and a sticky footer with
// Edit Markdown / Delete on the left and Cancel / Save on the right.
export function renderFormFrame(form, o) {
  const t = theme();
  const editing = Boolean(o.editing);
  const validationError = Object.values(form.errors)[0];
  const confirmation = form.confirmDelete ? o.deleteWarning
    : form.confirmDiscard ? "Discard your unsaved changes?" : null;
  const message = form.error || confirmation || validationError;
  const id = o.idPrefix;
  return v_flex().id(`${id}-form`).size_full().min_h(0).bg(t.background).text_color(t.foreground)
    .on_key_down((e, cx) => {
      if ((e.modifiers?.control || e.modifiers?.platform) && e.key?.toLowerCase() === "s") {
        cx.stop_propagation();
        form.save(cx);
      }
    })
    .child(v_flex().id(`${id}-form-scroll`).flex_1().min_h(0).overflow_y_scrollbar()
      .child(v_flex().w_full().max_w(680).mx_auto().p(20).gap(14)
        .child(v_flex().gap(5)
          .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
            .child(svg(ICON(o.icon)).size(13).flex_none()).child(o.eyebrow))
          .child(div().text_size(23).font_semibold().child(editing ? o.editTitle : o.newTitle))
          .child(div().text_size(12).text_color(t.muted).child(editing ? o.subtitle : o.newSubtitle)))
        .when(form.loading, (el) => el.child(div().text_size(13).text_color(t.muted).child(o.loadingText)))
        .when(Boolean(form.markdownOnly), (el) => el.child(section(t, "Edit in Markdown",
          "This configuration uses settings the form can’t edit. Open the original file to change it.")))
        .when(Boolean(form.draft), (el) => el.children(o.sections(t, form)))))
    .child(v_flex().w_full().flex_none().border_t(1).border_color(t.border).bg(t.chrome)
      .child(v_flex().w_full().max_w(680).mx_auto().px(20).py(12).gap(8)
        .when(Boolean(message), (el) => el.child(div().text_size(12).text_color(t.blocked).child(message)))
        .child(h_flex().gap(8).items_center().justify_between().flex_wrap()
          .child(editing
            ? h_flex().gap(8).flex_wrap()
                .when(!form.confirmDelete, (el) => el
                  .child(button(t, `${id}-markdown`, "Edit Markdown", () => form.openMarkdown(), { disabled: form.loading || form.saving }))
                  .when(Boolean(form.revision), (el) => el.child(button(t, `${id}-delete`, "Delete…",
                    (_e, cx) => form.delete(cx), { danger: true, disabled: form.saving, accessible: o.deleteLabel },
                  ))))
            : div().text_size(11.5).text_color(t.muted).child(o.footnote))
          .child(h_flex().gap(8)
            .child(button(t, `${id}-cancel`, form.confirmDiscard ? "Discard changes" : "Cancel", (_e, cx) => form.dismiss(cx), { disabled: form.saving }))
            .when(Boolean(form.draft) && !form.confirmDelete, (el) => el.child(button(t, `${id}-save`,
              form.saving ? "Saving…" : editing ? "Save changes" : o.createLabel,
              (_e, cx) => form.save(cx), { primary: true, disabled: form.saving },
            )))
            .when(Boolean(form.confirmDelete), (el) => el.child(button(t, `${id}-confirm-delete`,
              form.saving ? "Deleting…" : o.deleteLabel, (_e, cx) => form.delete(cx), { danger: true, disabled: form.saving },
            )))))));
}

export function renderAutomationForm(form) {
  const name = form.initial?.name ?? form.file;
  return renderFormFrame(form, {
    idPrefix: "automation",
    icon: "zap",
    eyebrow: "Automations",
    editing: Boolean(form.file),
    newTitle: "New automation",
    editTitle: "Edit automation",
    newSubtitle: "Set up a rule for a bot to run on your behalf.",
    subtitle: form.file,
    loadingText: "Loading automation…",
    sections: formSections,
    deleteWarning: `Delete “${name}”? It will stop scheduling new runs. Past results stay in the inbox.`,
    deleteLabel: "Delete automation",
    createLabel: "Create automation",
    footnote: "New automations start disabled.",
  });
}
