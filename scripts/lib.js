// token-guard shared helpers. Used by context-hook.js and watch-agents.js.
const fs = require('fs'), path = require('path'), os = require('os');

// Read the last `bytes` of a file (cheap; never reads the whole transcript).
function tail(file, bytes = 262144) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, n = Math.min(bytes, size);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    const lines = buf.toString('utf8').split('\n');
    if (size > n) lines.shift(); // first line may be cut in half
    return lines;
  } finally { fs.closeSync(fd); }
}

// Context size of the newest assistant message that carries usage.
// Verified real fields: message.usage.{input_tokens,cache_read_input_tokens,cache_creation_input_tokens}.
function latestContext(file) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || l.indexOf('"usage"') < 0) continue;
    try {
      const u = (JSON.parse(l).message || {}).usage;
      if (!u) continue;
      const t = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      if (t > 0) return t; // skip synthetic zero-usage messages
    } catch (e) { /* partial/bad line: skip */ }
  }
  return null;
}

// Where small state files live.
function stateDir() {
  const d = process.env.TOKEN_GUARD_STATE_DIR || process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.claude', 'token-guard-state');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// ---- config: defaults = the working method; config.json (state dir) and env only override ----
const DEFAULTS = {
  enabled: true,            // master switch: false = the plugin does nothing
  autoStart: true,          // context hook launches the successor itself
  visible: true,            // successor in a visible Windows Terminal tab (false = headless)
  autoTrust: true,          // mark the work folder trusted for the successor (see trust-folder.js)
  closeLead: true,          // handover.js closes the lead after handover + successor online
  force: true,              // allow forced taskkill of the one verified lead pid
  thresholds: [100, 150, 200, 250, 300], // context hints, in k tokens
  startSuccessorAt: 200,    // k tokens: start the successor when agents are still running
  startSuccessorIdleAt: 300, // k tokens: ... and when no agent is running
  agentLimit: 300000,       // tokens per subagent before watch-agents flags it
  promptDefault: 'resume handoff', // prompt of restart-headless.ps1
  sleepRule: true,          // no answer for ~1 min = user asleep: record question, go on
  window: 400000,           // context window used for the % figure
};
// env override: '0'/'false' = off, '1'/'true' = on. Old switches keep working (RESTART -> autoStart).
const ENV_BOOL = { enabled: 'ENABLED', autoStart: 'RESTART', visible: 'VISIBLE', autoTrust: 'AUTOTRUST', closeLead: 'CLOSE_LEAD', force: 'FORCE', sleepRule: 'SLEEP_RULE' };
const ENV_NUM = { window: 'WINDOW', agentLimit: 'AGENT_LIMIT' };
function config() {
  const dir = stateDir(), f = path.join(dir, 'config.json');
  let file = null; try { file = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
  if (!file) { // first run: write the documented defaults
    try { fs.writeFileSync(f, JSON.stringify({ _readme: 'token-guard config. Delete a key to get its default. Env TOKEN_GUARD_<NAME> overrides (0 = off). enabled:false turns everything off.', ...DEFAULTS }, null, 2)); } catch (e) {}
    file = {};
  }
  const c = {};
  for (const k of Object.keys(DEFAULTS)) { // wrong type in the file -> default
    const d = DEFAULTS[k], v = file[k];
    c[k] = (Array.isArray(d) ? Array.isArray(v) && v.length && v.every(Number.isFinite) : typeof v === typeof d && v === v) ? v : d;
  }
  for (const [k, n] of Object.entries(ENV_BOOL)) { const e = String(process.env['TOKEN_GUARD_' + n] || '').toLowerCase(); if (['0', 'false'].includes(e)) c[k] = false; else if (['1', 'true'].includes(e)) c[k] = true; }
  for (const [k, n] of Object.entries(ENV_NUM)) { const e = Number(process.env['TOKEN_GUARD_' + n]); if (e > 0) c[k] = e; }
  if (process.env.TOKEN_GUARD_PROMPT) c.promptDefault = process.env.TOKEN_GUARD_PROMPT;
  return c;
}

// ---- successor bookkeeping ----
// Is a successor alive? = fresh successor.lock (start-successor.ps1 makes it, removes it when claude exits)
// OR the pid recorded in successor-session.json exists. Only used to SUPPRESS a second start (pid reuse is harmless here).
function successorAlive(dir) {
  try { if (Date.now() - fs.statSync(path.join(dir, 'successor.lock')).mtimeMs < 6 * 3600e3) return true; } catch (e) {}
  try { process.kill(JSON.parse(fs.readFileSync(path.join(dir, 'successor-session.json'), 'utf8')).pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// Any agent transcript of this session written to in the last `sec` seconds = agents still running.
function agentsRunning(transcript, sec = 120) {
  try {
    const d = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
    return fs.readdirSync(d).some(f => /\.jsonl$/.test(f) && Date.now() - fs.statSync(path.join(d, f)).mtimeMs < sec * 1000);
  } catch (e) { return false; }
}
// Default job file for an automatic successor: resume the project's handoff (fallback README / git log).
function defaultJobs(cwd) {
  const jf = path.join(cwd, '.token-guard', 'jobs.md');
  if (fs.existsSync(jf)) return jf;
  const newest = (dir, re) => { try { return fs.readdirSync(dir).filter(n => re.test(n)).map(n => [n, fs.statSync(path.join(dir, n)).mtimeMs]).sort((a, b) => b[1] - a[1]).map(x => path.join(dir, x[0]))[0]; } catch (e) { return null; } };
  const h = newest(cwd, /-handoff\.md$/i) || newest(path.join(cwd, 'docs'), /-handoff\.md$/i), r = newest(cwd, /^readme/i);
  let t;
  if (h) t = `Resume the work described in the handoff file:\n${h}\nRead it first. Take the open items (look for UNFINISHED / TODO sections) that the lead's still-running agents do not own, and continue them.`;
  else {
    let log = ''; try { log = require('child_process').execFileSync('git', ['log', '--oneline', '-10'], { cwd, encoding: 'utf8', timeout: 5000 }); } catch (e) {}
    t = `No *-handoff.md found. Orient yourself from ${r || 'the project files'} and the recent history, then ask the lead (mailbox) which open work to take.\n${log}`;
  }
  fs.mkdirSync(path.dirname(jf), { recursive: true });
  fs.writeFileSync(jf, '# Jobs for the successor (generated by token-guard)\n\n' + t + '\n');
  return jf;
}
module.exports = { tail, latestContext, stateDir, config, DEFAULTS, successorAlive, agentsRunning, defaultJobs };
if (require.main === module && process.argv[2] === 'config') console.log(JSON.stringify(config())); // used by the .ps1 scripts

