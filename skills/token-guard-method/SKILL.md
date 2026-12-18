---
name: token-guard-method
description: Method for long Claude Code jobs that use subagents, handoff files or successor sessions. Use when planning or running work that spans many subagents, when the context grows past about 200k tokens, when a handoff or successor session comes up, or when the token-guard hook reports a context size.
---

# Long-session method (token-guard)

Short rules. The token-guard hooks do the mechanics; you follow these.

## Agents
1. One subagent per independent part. At most 3-4 at once. Small scope each.
2. Each agent writes a checkpoint file after every step, with an `UNFINISHED` section (what is left, next step).
3. At about 250k tokens an agent saves its checkpoint and stops; a fresh agent continues from the file.
4. Run `node <plugin>/scripts/watch-agents.js` to see agent tokens; an agent over the limit (config `agentLimit`) gets stopped with `TaskStop` after it saved.
5. The lead never reads agent transcripts, only their checkpoint files and final reports.
6. Agent isolation via `worktree` needs the folder to be trusted (the successor start trusts it for you when `autoTrust` is on and the folder is the lead's own).

## Context and the successor
7. When the lead's context passes the successor threshold (config `startSuccessorAt`, 200k with agents running, else 300k) the hook starts a visible successor session by itself. Keep working and controlling your agents.
8. Two sessions never edit the same files. The lead moves into its own worktree: `git worktree add ../<repo>-lead -b lead/<topic>`. The successor owns the shared folder and works on `successor/<topic>`. The lead merges to main.
9. Only one session edits the handoff file at a time; the successor owns it after the `handover` line.
10. Talk through the mailbox: `node <plugin>/scripts/mailbox.js read-new <dir> <lead|successor>` at the start of each step, `append` for `info|question|done|handover`.
11. When the lead's agents are finished: save everything, write a summary file, run `node <plugin>/scripts/handover.js <mailbox> <summary>`. With `closeLead` on, the lead is closed once the successor has written its `successor online` line and is alive.
12. After the plugin is updated the successor must run `/reload-plugins`. A model cannot type it: ask the user to.

## Sleeping user (only when config `sleepRule` is true; check with `node <plugin>/scripts/status.js`)
13. If the user does not answer for about a minute they are asleep: write the open question into the handoff file and continue with jobs that need no decision.

Everything is off with `"enabled": false` in `config.json` (state dir) or env `TOKEN_GUARD_ENABLED=0`.
