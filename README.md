# token-guard

Keeps long Claude Code sessions honest about tokens. Plain Node scripts, no installs.

## What it does
1. **Context line** (`scripts/context-hook.js`, hooks UserPromptSubmit + PostToolUse): reads the tail of the session transcript, sums `input_tokens + cache_read_input_tokens + cache_creation_input_tokens` of the latest assistant message and injects e.g. `context: 182k tokens (46% of 400k)` once each at 100k/150k/200k/250k/300k. At 300k the line tells the model to save the handoff and stop, and a `restart-request.json` is written. Any error = silent no-op. Subagent hook calls are ignored. Set `TOKEN_GUARD_WINDOW` to change the 400k used for the percentage.
2. **Agent watcher** (`scripts/watch-agents.js`): `node scripts/watch-agents.js [dir|file ...]` prints tokens per agent and writes `agents-over-limit.txt` (state dir) when one passes `TOKEN_GUARD_AGENT_LIMIT` (default 300000); exit code 2 = over. No argument = newest session's `~/.claude/projects/*/<session>/subagents/`. The harness `tasks/*.output` files are 0 bytes while agents run, so use the `subagents/agent-<id>.jsonl` transcripts (same `<id>` as the task id). Lead session: run it with Bash or Monitor (e.g. a loop with `sleep 60`), and when it reports OVER, call `TaskStop` with that agent id after the agent saved its handoff.
3. **Restart helper** (`scripts/restart-headless.ps1`): starts `claude -p "resume winri handoff" --permission-mode auto` in a hidden process, log in the state dir. Guards: lock file, 30 min cooldown, max 3 per day, needs the request file (or `-Manual`). **Off by default.**

State dir: `$CLAUDE_PLUGIN_DATA`, else `~/.claude/token-guard-state` (override: `TOKEN_GUARD_STATE_DIR`).

## Enable
`claude --plugin-dir <path-to>\token-guard` (or add it as a local plugin). Turn off: start without that flag / disable the plugin.

## Turn on auto-restart
Set `TOKEN_GUARD_RESTART=1` in the environment of whoever runs the helper, then run `powershell -File scripts\restart-headless.ps1 -WorkDir <your-project-folder>` (the lead session does this after saving the handoff). Optional: `TOKEN_GUARD_PROMPT`, `TOKEN_GUARD_MAX_PER_DAY`. The hook itself never starts anything.

## Limits
- Context size is read from the last assistant message, so it is one turn behind.
- The 400k window and 300k limits are your numbers, not read from the model.
- `--permission-mode auto` assumes the headless run may be classified/denied like any auto session; use `acceptEdits` by editing the script if you prefer.
- Tests: `node test/run-tests.js`.
