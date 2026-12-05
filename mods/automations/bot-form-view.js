import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { agentPicker, checkbox, choices, field, renderFormFrame, section } from "./form-view.js";

function sections(t, form) {
  const editing = Boolean(form.id);
  const agent = form.draft.mode === "agent";
  return [
    section(t, "Details", editing ? "The name identifies this bot in automations, so it can’t be changed." : "Give the bot a short name. It becomes the bot’s ID.")
      .child(editing
        ? v_flex().gap(4)
            .child(div().text_size(12).font_medium().child("Name"))
            .child(div().h(32).px(9).flex().items_center().rounded(6).bg(t.raised).border_1().border_color(t.border)
              .text_size(13).text_color(t.muted).child(form.id))
        : field(t, form, "id", "Name", "Lowercase letters, numbers, dashes or underscores. It can’t be changed later."))
      .child(field(t, form, "description", "Description", "Optional · shown on the bot’s card.")),
    section(t, "Agent", "Choose which agent powers this bot.")
      .child(choices(t, form, "mode", "Run with", [["agent", "Installed agent"], ["custom", "Custom command"]]))
      .when(agent, (el) => el
        .child(agentPicker(t, form, "The bot starts in the folder you start it from."))
        .child(field(t, form, "args", "Model and arguments", "Optional · for example --model sonnet.", false)))
      .when(!agent, (el) => el.child(field(t, form, "command", "Command", "The full command that starts the agent, including any model flags."))),
    section(t, "Instructions", "How this bot should behave every time it starts.")
      .child(field(t, form, "instructions", "Persona", "Markdown is supported.", true))
      .child(checkbox(t, form, "readonly", "Read-only: reviews and reports without changing code")),
  ];
}

export function renderBotForm(form) {
  const linked = form.linked ?? [];
  const used = linked.length ? ` ${linked.length === 1 ? "An automation uses" : `${linked.length} automations use`} it (${linked.join(", ")}) and will stop working.` : "";
  return renderFormFrame(form, {
    idPrefix: "bot",
    icon: "bot",
    eyebrow: "Bots",
    editing: Boolean(form.id),
    newTitle: "New bot",
    editTitle: "Edit bot",
    newSubtitle: "A standing persona you can start any time or run from an automation.",
    subtitle: form.id,
    loadingText: "Loading bot…",
    sections,
    deleteWarning: `Delete “${form.id}”? Its template and memory are moved to a recoverable archive.${used}`,
    deleteLabel: "Delete bot",
    createLabel: "Create bot",
    footnote: "A memory file is created with the bot.",
  });
}
