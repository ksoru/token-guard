// token-guard hook (UserPromptSubmit + PostToolUse).
// Reads hook JSON on stdin, measures the lead session's context from the tail of
// transcript_path, and injects ONE line via additionalContext the first time each
// threshold (100k..300k) is crossed. At 300k it also writes restart-request.json
// (it never starts a session). Any error = silent no-op (exit 0, no output).
// Env: TOKEN_GUARD_WINDOW (default 400000) for the % figure.
try {
  const fs = require('fs'), path = require('path');
  const { latestContext, stateDir } = require('./lib.js');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.agent_id || !input.transcript_path || !fs.existsSync(input.transcript_path)) process.exit(0); // lead session only
  const tokens = latestContext(input.transcript_path);
  if (!tokens) process.exit(0);
  const TH = [100000, 150000, 200000, 250000, 300000];
  const crossed = TH.filter(t => tokens >= t).pop() || 0; // highest threshold now crossed
  const dir = stateDir(), sf = path.join(dir, 'context-state.json');
  let st = {}; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch (e) {}
  const sid = input.session_id || 'unknown';
  const fired = st[sid] || 0;
  if (crossed === fired) process.exit(0);
  st[sid] = crossed; // also lowers after /compact so thresholds can fire again
  fs.writeFileSync(sf, JSON.stringify(st));
  if (crossed < fired || crossed === 0) process.exit(0);
  const win = Number(process.env.TOKEN_GUARD_WINDOW) || 400000;
  let msg = `context: ${Math.round(tokens / 1000)}k tokens (${Math.round(100 * tokens / win)}% of ${Math.round(win / 1000)}k)`;
  if (crossed === 200000) msg += ' - if subagents are still running, start the visible SUCCESSOR now (scripts/start-successor.ps1, opens a new tab), then hand over (scripts/handover.js) and close the lead (scripts/close-lead.ps1) when the agents are done; talk to it through the mailbox.';
  if (crossed >= 300000) {
    msg += ' - LIMIT REACHED: save all progress to the handoff file now, write the summary, run scripts/handover.js (sends the handover line), then scripts/close-lead.ps1 (needs the visible successor already running), tell the user, and stop. A restart request was recorded.';
    fs.writeFileSync(path.join(dir, 'restart-request.json'), JSON.stringify({ session_id: sid, tokens, at: new Date().toISOString() }));
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name || 'UserPromptSubmit', additionalContext: msg } }));
} catch (e) { /* never break a session */ }
process.exit(0);
