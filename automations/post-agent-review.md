---
name: Post-agent diff review
enabled: false
triggers:
  - agent: { status: done, space: "my-repo", app: [jcode, claude], not_from_runs: true }
action: { bot: reviewer, task_from: event, session: fresh }
target: { worktree: none, machine: null }
guards: { cooldown: 15m, max_per_day: 8, chain_depth: 2 }
results: [inbox, notify]
---
Review the changes made by the agent that just finished.
Focus on bugs, unintended regressions, and missing edge cases.
If the diff is clean or empty, write `STATUS: nothing` to `$HERDR_RUN_DIR/result.md` and stop.
Otherwise write `STATUS: report` with your concrete findings.
