# token-guard

Keeps long Claude Code sessions honest about tokens and hands work to a visible successor session automatically. Plain Node + PowerShell scripts, no installs, **no environment variables needed**: the defaults are the working method.

## Install (pick one)
1. **Marketplace** (any PC): `claude plugin marketplace add ksoru/token-guard` then `claude plugin install token-guard@token-guard` (in a session: `/plugin install token-guard --marketplace ksoru/token-guard`). Private repo = your git credentials must work.
2. **Folder / junction**: put or link the folder at `~/.claude/skills/token-guard`. (Whether hooks load from there depends on your Claude Code version; if `node scripts/status.js` shows no context lines in a long session, use way 1 or 3.)
3. **One session**: `claude --plugin-dir <path-to>/token-guard`.

After an update run `/reload-plugins` (you type it; a model cannot).

## What is automatic after install
- **Context line** (hooks UserPromptSubmit + PostToolUse, `scripts/context-hook.js`): measures the lead's context from the transcript tail and injects one line at 100/150/200/250/300k. Subagent calls are ignored; any error = silent no-op.
- **Automatic successor**: when the context passes 200k with agents still running (300k when none run) the hook itself starts `scripts/start-successor.ps1`, detached and silent on errors, once per session and never while one is alive (lock + `successor-session.json` + process). Without a jobs file it writes `<project>/.token-guard/jobs.md` telling the successor to resume the project's `*-handoff.md` (fallback README / `git log`). The lead gets ONE line: "successor started in a new tab...". Guards: lock, 30 min cooldown, 3 per day.
- **Successor announces itself**: its first action is an `info` line "successor online" in the mailbox.
- **Close the lead**: `scripts/handover.js <mailbox> <summary>` writes the `handover` line + `lead-stopped.flag`, then runs `close-lead.ps1`: graceful `taskkill`, then (config `force`) a forced taskkill of that single pid. `close-lead.ps1` REFUSES unless the "successor online" line exists AND the recorded successor process is alive with the recorded start time; plus the old checks (handover line + flag, lead pid still `claude.exe` with the recorded start time, not the successor).
- **Auto trust**: `scripts/trust-folder.js` marks the successor's folder trusted in `~/.claude.json`, only when it equals, is inside or is the parent of the lead's own folder (the user already trusted that one). Otherwise you see the normal trust prompt once. Uses a backup `.claude.json.token-guard.bak` (newest only), re-read before write, temp file + rename, refuses unparsable files, prints only path and true/false.
- **Method skill** `token-guard-method`: the working rules (one agent per part, checkpoints, 250k agent limit, worktrees, mailbox, sleeping-user rule).
- **Agent watcher** `node scripts/watch-agents.js [dir|file ...]`: tokens per agent from `subagents/agent-<id>.jsonl`, writes `agents-over-limit.txt` over `agentLimit`, exit 2 = over (stop it with `TaskStop` after it saved).
- **Status** `node scripts/status.js`: effective config, state files, successor alive?

## Config
`config.json` in the state dir (`$CLAUDE_PLUGIN_DATA`, else `~/.claude/token-guard-state`, override `TOKEN_GUARD_STATE_DIR`) is created with these defaults on first run:

| key | default | meaning |
|---|---|---|
| enabled | true | `false` = everything off |
| autoStart | true | hook launches the successor |
| visible | true | Windows Terminal tab (false = hidden `claude -p`) |
| autoTrust | true | trust the folder as described above |
| closeLead | true | handover closes the lead |
| force | true | forced taskkill of the verified lead pid after the graceful one failed |
| thresholds | [100,150,200,250,300] | context hints (k tokens) |
| startSuccessorAt / startSuccessorIdleAt | 200 / 300 | k tokens, agents running / not running |
| agentLimit | 300000 | tokens per agent |
| promptDefault | "resume handoff" | prompt of `restart-headless.ps1` |
| sleepRule | true | successor's "user asleep" rule |
| window | 400000 | window for the % figure |

Env overrides (`0`/`false` = off, `1`/`true` = on): `TOKEN_GUARD_ENABLED`, `_RESTART` (autoStart), `_VISIBLE`, `_AUTOTRUST`, `_CLOSE_LEAD`, `_FORCE`, `_SLEEP_RULE`; numbers `_WINDOW`, `_AGENT_LIMIT`; text `_PROMPT`. **Turn it all off:** `"enabled": false` or `TOKEN_GUARD_ENABLED=0`.

## Platform
The successor tab, `close-lead.ps1` and the process recording are **Windows only** (Windows Terminal `wt.exe`, falls back to a new PowerShell window; PowerShell + CIM). On other systems the PowerShell parts do not run: no automatic successor and no lead close; the context line, watcher, mailbox, status and skill work. A headless successor needs PowerShell too (`pwsh`/`powershell`); not tested elsewhere.

## Mailbox
`lead-to-successor.jsonl` / `successor-to-lead.jsonl` in `<project>/.token-guard/mailbox`, one `{ts, from, type, text}` per line, type `info|question|done|handover`. `node scripts/mailbox.js append|read-new|tail <dir> ...` (cursor = byte offset, an unchanged file costs one stat).

## Manual use
`powershell -File scripts\start-successor.ps1 -WorkDir <project> -JobsFile <jobs.md> [-Mailbox <dir>] [-Headless] [-Resume] [-LeadCwd <dir>]`; `scripts\restart-headless.ps1 [-Manual]` (headless restart after the 300k request).

## Limits
- Context size comes from the last assistant message (one turn behind); the window is your number, not read from the model.
- Successor uses `--permission-mode auto`; edit `successor-tab.ps1` for another mode.
- The advisor model is a user setting (`advisorModel`); a plugin cannot set it.
- Tests: `node test/run-tests.js`.
