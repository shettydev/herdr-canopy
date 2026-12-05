import { InputState, TextareaState } from "gpui-base";
import { focused, knownAgents, notify, props, run } from "herdr";
import { defaultBot, resolveCommand, validateBot } from "./bot-model.js";
import { renderBotForm } from "./bot-form-view.js";
import { automationFiles, readBotFile, templatesDir, writeBotForm } from "./utils.js";

const PLACEHOLDERS = {
  id: "e.g. code-reviewer",
  description: "What this bot is for",
  args: "e.g. --model sonnet",
  command: "e.g. claude --model sonnet",
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class BotForm {
  constructor(id) {
    this.id = id ?? null;
    this.loading = Boolean(id);
    this.fields = {};
    this.errors = {};
    this.linked = [];
  }

  init(cx) {
    if (!this.id) {
      this.setDraft(defaultBot(), cx);
      this.loadAgents(cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const { draft, revision } = await readBotFile(this.id);
        if (this.closed) return;
        this.revision = revision;
        if (draft) {
          this.setDraft({ ...defaultBot(), ...draft, mode: "custom" }, cx);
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

  // The same installed-agent list as Herdr's "Start an agent" menu.
  loadAgents(cx) {
    cx.spawn(async (cx) => {
      try {
        const agents = (await knownAgents({ on: null })).filter((agent) => agent.installed);
        if (this.closed) return;
        this.agents = agents;
        if (!this.id) {
          const first = agents[0];
          if (first) this.draft.agent = { key: first.key, name: first.name, argv: [...first.run] };
        } else {
          // Show a saved command as its agent plus any extra arguments, when it starts with one.
          const resolved = resolveCommand(this.draft.command, agents);
          Object.assign(this.draft, { mode: resolved.mode, agent: resolved.agent });
          this.fields.args.set_value(resolved.args);
        }
        this.initial = this.values();
      } catch {
        if (!this.closed) {
          this.agentsFailed = true;
          this.agents = [];
        }
      }
      if (!this.closed) cx.notify();
    });
  }

  setDraft(draft, cx) {
    this.draft = { ...draft };
    for (const [key, placeholder] of Object.entries(PLACEHOLDERS)) {
      this.fields[key] = InputState.new({ value: draft[key] ?? "", placeholder });
    }
    this.fields.instructions = TextareaState.new({
      value: draft.instructions,
      placeholder: "Describe the role, tone and rules this bot should follow.",
      rows: 6,
    });
    for (const [key, field] of Object.entries(this.fields)) {
      field.on("change", (_e, cx) => {
        if (!this.errors[key] && !this.confirmDiscard && !this.confirmDelete) return;
        delete this.errors[key];
        this.confirmDiscard = false;
        this.confirmDelete = false;
        cx.notify();
      });
    }
    this.initial = this.values();
    cx.notify();
  }

  close() {
    this.closed = true;
    for (const field of Object.values(this.fields)) field.release();
  }

  values() {
    const fields = Object.fromEntries(Object.entries(this.fields).map(([key, field]) => [key, field.value()]));
    return { ...this.draft, ...fields, id: this.id ?? fields.id };
  }

  isDirty() {
    return Boolean(this.draft) && !same(this.values(), this.initial);
  }

  change(key, value, cx) {
    this.draft[key] = value;
    if (key === "mode") for (const field of ["agent", "command", "args"]) delete this.errors[field];
    this.confirmDiscard = false;
    this.confirmDelete = false;
    cx.notify();
  }

  chooseAgent(agent, cx) {
    this.draft.agent = { key: agent.key, name: agent.name, argv: [...agent.run] };
    delete this.errors.agent;
    this.confirmDiscard = false;
    this.confirmDelete = false;
    cx.notify();
  }

  paneId() {
    return props()?.pane ?? focused()?.pane;
  }

  dismiss(cx) {
    if (this.saving) return;
    if (this.confirmDelete) {
      this.confirmDelete = false;
      this.error = null;
      cx.notify();
      return;
    }
    if (this.isDirty() && !this.confirmDiscard) {
      this.confirmDiscard = true;
      cx.notify();
      return;
    }
    const pane = this.paneId();
    if (pane) run("pane.close", { pane });
  }

  openMarkdown() {
    const pane = this.paneId();
    const file = `${templatesDir()}/${this.id}.md`;
    run("tab.new", { name: `${this.id}.md`, mod: "automations", props: { editFile: file, title: `${this.id}.md` } });
    // Keep an editable form open so switching views cannot discard changes.
    if (!this.draft && pane) run("pane.close", { pane });
  }

  save(cx) {
    if (!this.draft || this.saving || this.confirmDelete) return;
    const draft = this.values();
    const errors = validateBot(draft, !this.id);
    this.error = null;
    this.confirmDiscard = false;
    if (Object.keys(errors).length) {
      this.errors = errors;
      cx.notify();
      return;
    }
    const pane = this.paneId();
    const creating = !this.id;
    this.errors = {};
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await writeBotForm("save", { id: this.id, revision: this.revision, draft });
        if (result.errors) {
          if (!this.closed) this.errors = result.errors;
          return;
        }
        notify({ title: creating ? "Bot created" : "Bot saved", body: draft.id, level: "success", timeout: 2600 });
        if (this.closed) return;
        this.id = result.id;
        this.revision = result.revision;
        this.initial = draft;
        // Close once saved, unless the form was edited again while saving.
        if (pane && same(this.values(), draft)) run("pane.close", { pane });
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
      // Automations that start this bot will stop working, so say which ones.
      cx.spawn(async (cx) => {
        try {
          const rules = await automationFiles("list");
          this.linked = rules.filter((rule) => rule.action?.cfg?.bot === this.id).map((rule) => rule.name);
        } catch {
          this.linked = [];
        }
        if (!this.closed) cx.notify();
      });
      return;
    }
    const pane = this.paneId();
    this.saving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeBotForm("delete", { id: this.id, revision: this.revision });
        notify({ title: "Bot deleted", body: this.id, level: "success", timeout: 2600 });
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
    return renderBotForm(this);
  }
}
