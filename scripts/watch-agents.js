// Usage: node watch-agents.js [dir-or-file ...]
// Sums the latest context usage (input + cache read + cache creation) per agent
// transcript, prints a table, and writes agents-over-limit.txt (in the state dir)
// when any agent exceeds config agentLimit (default 300000). Exit code 2 = over.
// Default dir: the newest session's subagents folder under ~/.claude/projects.
// Note: the harness *.output task files are often 0 bytes while running, so the
// reliable source is projects/<proj>/<session>/subagents/agent-<id>.jsonl (same <id>).
const fs = require('fs'), path = require('path'), os = require('os');
const { latestContext, stateDir } = require('./lib.js');
const limit = require('./lib.js').config().agentLimit; // config agentLimit (env TOKEN_GUARD_AGENT_LIMIT overrides)

function newestSubagentsDir() {
  const root = path.join(os.homedir(), '.claude', 'projects');
  let best = null, bt = 0;
  for (const p of fs.readdirSync(root)) for (const s of safe(() => fs.readdirSync(path.join(root, p)), [])) {
    const d = path.join(root, p, s, 'subagents'), t = safe(() => fs.statSync(d).mtimeMs, 0);
    if (t > bt) { bt = t; best = d; }
  }
  return best;
}
function safe(f, d) { try { return f(); } catch (e) { return d; } }

const args = process.argv.slice(2);
const targets = args.length ? args : [newestSubagentsDir()].filter(Boolean);
const files = [];
for (const t of targets) {
  const st = safe(() => fs.statSync(t), null); if (!st) continue;
  if (st.isDirectory()) fs.readdirSync(t).filter(f => /\.(jsonl|output)$/.test(f)).forEach(f => files.push(path.join(t, f)));
  else files.push(t);
}
const rows = [];
for (const f of files) {
  const tokens = safe(() => latestContext(f), null);
  if (tokens) rows.push({ agent: path.basename(f).replace(/^agent-|\.(jsonl|output)$/g, ''), tokens, over: tokens > limit });
}
rows.sort((a, b) => b.tokens - a.tokens);
console.log('agent'.padEnd(22) + 'tokens'.padStart(9) + '  status   (limit ' + limit + ')');
for (const r of rows) console.log(r.agent.padEnd(22) + String(r.tokens).padStart(9) + '  ' + (r.over ? 'OVER' : 'ok'));
const over = rows.filter(r => r.over);
const out = path.join(stateDir(), 'agents-over-limit.txt');
if (over.length) { fs.writeFileSync(out, over.map(r => r.agent + ' ' + r.tokens).join('\n') + '\n'); console.log('OVER LIMIT -> ' + out + ' (stop with TaskStop task_id=<agent id>)'); process.exit(2); }
else if (fs.existsSync(out)) fs.unlinkSync(out);
