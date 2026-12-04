---
name: Nightly dependency check
enabled: false
triggers:
  - schedule: { cron: "0 2 * * 1-5", timezone: Asia/Kolkata, grace: 6h }
precheck: "git fetch -q && test -n \"$(git log HEAD..@{u} --oneline 2>/dev/null)\""
action: { bot: reviewer, session: fresh }
target: { folder: ~/code/my-repo, worktree: per-run, machine: null }
guards: { cooldown: 1h, max_per_day: 3, chain_depth: 2 }
results: [inbox, notify]
---
Check for outdated or vulnerable dependencies in this repository.
If there is nothing worth acting on, write `STATUS: nothing` to `$HERDR_RUN_DIR/result.md` and stop.
Otherwise write `STATUS: report` followed by a concise summary of actionable findings.
