import { InputState, TextareaState } from "gpui-base";
import { focused, knownAgents, notify, props, run, spaces } from "herdr";
import { defaultDraft } from "./form-model.js";
import { renderAutomationForm } from "./form-view.js";
import { oneTimeExpression, readOneTimeSchedule, readRecurringSchedule, recurringExpression, WEEKDAYS } from "./schedule-form.js";
import { automationFiles, automationsDir, sendRunnerCommand, writeAutomationForm } from "./utils.js";

const SCHEDULES = { cron: "@weekdays", every: "30m", once: "" };
const PLACEHOLDERS = {
  name: "e.g. Weekday review",
  schedule: "",
  clock: "9:00",
  date: "YYYY-MM-DD",
  timezone: "Runner’s local timezone",
  grace: "15m by default",
  agentSpace: "Any space",
  agentApps: "Any app",
  bot: "e.g. reviewer",
  folder: "Runner’s default folder",
  precheck: "No precheck",
  cooldown: "No cooldown",
  maxPerDay: "No daily limit",
};

export class AutomationForm {
  constructor(file) {
    this.file = file;
    this.loading = Boolean(file);
    this.fields = {};
    this.errors = {};
    this.schedules = { ...SCHEDULES };
  }

  init(cx) {
    if (!this.file) {
      const folder = spaces().find((space) => space.active)?.folder ?? "";
      this.setDraft({ ...defaultDraft(folder), actionType: "agent" }, cx);
      this.loadAgents(cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const { draft, revision, machine } = await automationFiles("read", this.file);
        if (this.closed) return;
        this.revision = revision;
        this.machine = machine;
        if (draft) {
          this.setDraft(draft, cx);
          this.loadAgents(cx);
        } else this.markdownOnly = true;
      } catch (error) {
        this.error = String(error?.message ?? error);
      } finally {
        this.loading = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  // The same installed-agent list as Herdr's "Start an agent" menu, for the rule's machine.
  loadAgents(cx) {
    this.agents = null;
    this.agentsFailed = false;
    cx.spawn(async (cx) => {
      try {
        const agents = await knownAgents({ on: this.machine ?? null });
        if (this.closed) return;
        this.agents = agents.filter((agent) => agent.installed);
        const first = this.agents[0];
        if (!this.file && first && !this.draft.agent) {
          // A new rule starts with the first installed agent, so an untouched form is not "changed".
          this.draft.agent = { key: first.key, name: first.name, argv: [...first.run] };
          this.initial = { ...this.initial, agent: this.draft.agent };
        }
      } catch {
        if (!this.closed) this.agentsFailed = true;
      }
      if (!this.closed) cx.notify();
    });
  }

  chooseAgent(agent, cx) {
    this.draft.agent = { key: agent.key, name: agent.name, argv: [...agent.run] };
    delete this.errors.agent;
    this.confirmDiscard = false;
    this.confirmDelete = false;
    cx.notify();
  }

  setDraft(draft, cx) {
    this.draft = { ...draft };
    this.initial = draft;
    this.schedules[draft.scheduleMode] = draft.schedule;
    const recurring = readRecurringSchedule(this.schedules.cron);
    const once = readOneTimeSchedule(this.schedules.once);
    this.timing = {
      cron: { ...(recurring ?? { days: [...WEEKDAYS], time: "9:00", period: "AM" }), custom: !recurring, hasCustomValue: !recurring },
      once: {
        ...(once ?? { date: "", time: "9:00", period: "AM" }),
        custom: Boolean(this.schedules.once && !once),
        hasCustomValue: Boolean(this.schedules.once && !once),
      },
    };
    for (const [key, placeholder] of Object.entries(PLACEHOLDERS)) {
      this.fields[key] = InputState.new({ value: draft[key] ?? "", placeholder });
    }
    this.restoreTiming(draft.scheduleMode);
    this.fields.instructions = TextareaState.new({
      value: draft.instructions,
      placeholder: "What should it do when this automation runs?",
      rows: 5,
    });
    for (const [key, field] of Object.entries(this.fields)) {
      field.on("change", (_e, cx) => {
        const errorKey = ["clock", "date"].includes(key) ? "schedule" : key;
        if (!this.errors[errorKey] && !this.confirmDiscard && !this.confirmDelete) return;
        delete this.errors[errorKey];
        this.confirmDiscard = false;
        this.confirmDelete = false;
        cx.notify();
      });
    }
    cx.notify();
  }

  close() {
    this.closed = true;
    for (const field of Object.values(this.fields)) field.release();
  }

  values() {
    const { clock, date, ...fields } = this.fields;
    return { ...this.draft, ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value()])), schedule: this.scheduleValue() };
  }

  scheduleValue() {
    const mode = this.draft.scheduleMode;
    const current = this.fields.schedule.value();
    const timing = this.timing[mode];
    if (!timing || timing.custom) return current;
    const time = this.fields.clock.value();
    if (mode === "cron") {
      const value = recurringExpression(timing.days, time, timing.period);
      const previous = readRecurringSchedule(current);
      return value && previous && value === recurringExpression(previous.days, previous.time, previous.period) ? current : value ?? "";
    }
    const value = oneTimeExpression(this.fields.date.value(), time, timing.period);
    const previous = readOneTimeSchedule(current);
    return value && previous && value === oneTimeExpression(previous.date, previous.time, previous.period) ? current : value ?? "";
  }

  restoreTiming(mode) {
    const timing = this.timing[mode];
    if (!timing) return;
    this.fields.clock.set_value(timing.time);
    this.fields.date.set_value(timing.date ?? "");
  }

  change(key, value, cx) {
    if (key === "scheduleMode" && value !== this.draft.scheduleMode) {
      const previous = this.draft.scheduleMode;
      this.schedules[previous] = this.fields.schedule.value();
      if (this.timing[previous]) {
        this.timing[previous].time = this.fields.clock.value();
        this.timing[previous].date = this.fields.date.value();
      }
      this.fields.schedule.set_value(this.schedules[value]);
      this.restoreTiming(value);
      delete this.errors.schedule;
      delete this.errors.timezone;
    }
    if (key === "actionType") {
      delete this.errors.agent;
      delete this.errors.bot;
    }
    if (key === "trigger") {
      for (const field of ["schedule", "timezone", "grace"]) delete this.errors[field];
    }
    this.draft[key] = value;
    this.confirmDiscard = false;
    this.confirmDelete = false;
    cx.notify();
  }

  changeTiming(key, value, cx) {
    const timing = this.timing[this.draft.scheduleMode];
    if (key === "custom" && value && !timing.hasCustomValue) {
      this.fields.schedule.set_value(this.scheduleValue() || this.fields.schedule.value());
      timing.hasCustomValue = true;
    }
    timing[key] = value;
    delete this.errors.schedule;
    this.confirmDiscard = false;
    this.confirmDelete = false;
    cx.notify();
  }

  dismiss(cx) {
    if (this.saving) return;
    if (this.confirmDelete) {
      this.confirmDelete = false;
      this.error = null;
      cx.notify();
      return;
    }
    if (this.draft && !this.confirmDiscard && Object.entries(this.values()).some(([key, value]) => value !== this.initial[key])) {
      this.confirmDiscard = true;
      cx.notify();
      return;
    }
    this.closePane();
  }

  closePane() {
    const pane = props()?.pane ?? focused()?.pane;
    if (pane) run("pane.close", { pane });
  }

  openMarkdown() {
    const pane = props()?.pane ?? focused()?.pane;
    run("tab.new", {
      name: this.file,
      mod: "automations",
      props: { editFile: `${automationsDir()}/${this.file}`, title: this.file },
    });
    // Keep an editable draft open so switching views cannot discard changes.
    if (!this.draft && pane) run("pane.close", { pane });
  }

  save(cx) {
    if (!this.draft || this.saving || this.confirmDelete) return;
    const draft = this.values();
    if (draft.trigger === "schedule" && this.timing[draft.scheduleMode]?.custom === false && !draft.schedule) {
      this.error = null;
      this.errors.schedule = draft.scheduleMode === "once"
        ? "Enter a valid date and time."
        : this.timing.cron.days.length ? "Enter a time from 1:00 to 12:59." : "Select at least one day.";
      cx.notify();
      return;
    }
    const pane = props()?.pane ?? focused()?.pane;
    this.saving = true;
    this.errors = {};
    this.error = null;
    this.confirmDiscard = false;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await writeAutomationForm("save", { file: this.file, revision: this.revision, draft });
        if (result.errors) {
          if (this.closed) return;
          this.errors = result.errors;
          if (result.errors.grace || result.errors.cooldown || result.errors.maxPerDay) this.advanced = true;
          return;
        }
        // The runner also watches files; the command makes the refresh explicit.
        await sendRunnerCommand({ type: "reload" }).catch(() => {});
        notify({
          title: this.file ? "Automation saved" : "Automation created",
          body: this.file ? draft.name.trim() : `${draft.name.trim()} · Disabled`,
          level: "success",
          timeout: 2600,
        });
        if (this.closed) return;
        this.file = result.file;
        this.revision = result.revision;
        this.initial = { ...draft, name: draft.name.trim() };
        if (pane && Object.entries(this.values()).every(([key, value]) => value === draft[key])) {
          run("pane.close", { pane });
        }
      } catch (error) {
        this.error = String(error?.message ?? error);
      } finally {
        this.saving = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  delete(cx) {
    if (!this.revision || this.saving) return;
    this.error = null;
    if (!this.confirmDelete) {
      this.confirmDelete = true;
      this.confirmDiscard = false;
      cx.notify();
      return;
    }
    const pane = props()?.pane ?? focused()?.pane;
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeAutomationForm("delete", { file: this.file, revision: this.revision });
        await sendRunnerCommand({ type: "reload" }).catch(() => {});
        notify({ title: "Automation deleted", body: this.initial?.name ?? this.file, level: "success", timeout: 2600 });
        if (!this.closed && pane) run("pane.close", { pane });
      } catch (error) {
        this.error = String(error?.message ?? error);
      } finally {
        this.saving = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  render() {
    return renderAutomationForm(this);
  }
}
