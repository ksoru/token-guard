// token-guard hook (UserPromptSubmit + PostToolUse).
// Reads hook JSON on stdin, measures the lead session's context from the tail of
// transcript_path and injects ONE line via additionalContext the first time each
// threshold (config.thresholds, default 100k..300k) is crossed. At the last threshold it also writes
// restart-request.json. When config autoStart is on and the context passes startSuccessorAt (agents still
// running) / startSuccessorIdleAt (none), it launches scripts/start-successor.ps1 ONCE, detached
// (never twice: per-session flag + successorAlive()). Any error = silent no-op (exit 0, no output).
try {
  const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
  const { latestContext, stateDir, config, successorAlive, agentsRunning, defaultJobs } = require('./lib.js');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (input.agent_id || !input.transcript_path || !fs.existsSync(input.transcript_path)) process.exit(0); // lead session only
  const cfg = config();
  if (!cfg.enabled) process.exit(0);
  const tokens = latestContext(input.transcript_path);
  if (!tokens) process.exit(0);
  const TH = cfg.thresholds.map(k => k * 1000).sort((a, b) => a - b), LAST = TH[TH.length - 1];
  const crossed = TH.filter(t => tokens >= t).pop() || 0; // highest threshold now crossed
  const dir = stateDir(), sf = path.join(dir, 'context-state.json');
  let st = {}; try { st = JSON.parse(fs.readFileSync(sf, 'utf8')); } catch (e) {}
  const sid = input.session_id || 'unknown', fired = st[sid] || 0;
  const parts = [];
  if (crossed !== fired) {
    st[sid] = crossed; // also lowers after /compact so thresholds can fire again
    if (crossed > fired && crossed > 0) {
      parts.push(`context: ${Math.round(tokens / 1000)}k tokens (${Math.round(100 * tokens / cfg.window)}% of ${Math.round(cfg.window / 1000)}k)`);
      if (crossed >= cfg.startSuccessorAt * 1000 && crossed < LAST) parts.push(cfg.autoStart
        ? 'a SUCCESSOR session starts by itself when needed; keep working with your agents, then run scripts/handover.js'
        : 'if subagents are still running, start the visible SUCCESSOR now (scripts/start-successor.ps1)');
      if (crossed >= LAST) {
        parts.push('LIMIT REACHED: save all progress to the handoff file now, write the summary, run scripts/handover.js (handover line; closes the lead once the successor is online), tell the user, and stop');
        fs.writeFileSync(path.join(dir, 'restart-request.json'), JSON.stringify({ session_id: sid, tokens, at: new Date().toISOString() }));
      }
    }
  }
  // automatic successor: once per session, never while one is alive
  const skey = 's:' + sid;
  if (cfg.autoStart && !st[skey] && tokens >= (agentsRunning(input.transcript_path) ? cfg.startSuccessorAt : cfg.startSuccessorIdleAt) * 1000 && !successorAlive(dir)) {
    st[skey] = 1; // set first: even if the launch fails we do not retry on every tool call
    try {
      const cwd = input.cwd || process.cwd(), jobs = defaultJobs(cwd), ps = path.join(__dirname, 'start-successor.ps1');
      const script = process.env.TOKEN_GUARD_START_SCRIPT || ps; // env: tests use a mock
      const common = ['-WorkDir', cwd, '-JobsFile', jobs, '-LeadCwd', cwd];
      const [exe, args] = /\.js$/i.test(script) ? ['node', [script, ...common]] : ['powershell', ['-NoProfile', '-File', script, ...common]];
      spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, TOKEN_GUARD_STATE_DIR: dir } }).on('error', () => {}).unref();
      parts.push('successor started in a new tab; keep working with your agents, then run handover');
    } catch (e) {}
  }
  fs.writeFileSync(sf, JSON.stringify(st));
  if (parts.length) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name || 'UserPromptSubmit', additionalContext: parts.join(' - ') } }));
} catch (e) { /* never break a session */ }
process.exit(0);
