// Inbox flags live in data/automations/inbox-state.json: { read: { runId: ms }, archived: { runId: ms } }.
// The sidebar changes them itself, so the inbox clears even while the runner is stopped; the
// runner reads the same file for each snapshot and its inbox sink auto-archives "nothing" runs.

function normalizeInboxState(raw) {
  const st = raw && typeof raw === "object" ? raw : {};
  return {
    read: st.read && typeof st.read === "object" ? { ...st.read } : {},
    archived: st.archived && typeof st.archived === "object" ? { ...st.archived } : {},
  };
}

/** The inbox state after a run is marked "read", archived ("archive") or restored ("unarchive"). */
export function applyInboxChange(raw, runId, change, now = Date.now()) {
  if (!runId) throw new Error("Missing run ID.");
  const st = normalizeInboxState(raw);
  if (change === "unarchive") {
    delete st.archived[runId];
  } else if (change === "archive" || change === "read") {
    st.read[runId] = now;
    if (change === "archive") st.archived[runId] = now;
  } else {
    throw new Error(`Unknown inbox change: ${change}`);
  }
  return st;
}

/** The runner's snapshot with each inbox item's flags read from the inbox file (fresher than it). */
export function withInboxState(state, raw) {
  if (!Array.isArray(state?.inbox) || !raw) return state;
  const st = normalizeInboxState(raw);
  return {
    ...state,
    inbox: state.inbox.map((item) => ({
      ...item,
      read: Boolean(st.read[item.runId]),
      archived: Boolean(st.archived[item.runId]),
    })),
  };
}
