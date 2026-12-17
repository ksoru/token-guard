// Tests: node test/run-tests.js  -- feeds fake transcripts to context-hook.js and watch-agents.js.
const { spawnSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-')), env = { ...process.env, TOKEN_GUARD_STATE_DIR: tmp };
const hook = path.join(__dirname, '..', 'scripts', 'context-hook.js'), watch = path.join(__dirname, '..', 'scripts', 'watch-agents.js');
let fail = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail = 1; };
const line = (inp, cr, cc) => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: inp, cache_read_input_tokens: cr, cache_creation_input_tokens: cc, output_tokens: 5 } } });
const tr = path.join(tmp, 't.jsonl');
const run = (n, extra = {}) => { // write transcript (with junk + synthetic zero line last), run hook
  fs.writeFileSync(tr, 'x'.repeat(300000) + '\n' + line(2, n - 2, 0) + '\n' + line(0, 0, 0) + '\n{"type":"user"}\n');
  const r = spawnSync('node', [hook], { input: JSON.stringify({ session_id: 's1', transcript_path: tr, hook_event_name: 'UserPromptSubmit', ...extra }), env, encoding: 'utf8' });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
};
ok(run(50000) === '', '50k silent');
ok(/^context: 100k tokens \(25% of 400k\)$/.test(run(100000)), '100k injects');
ok(run(120000) === '', '120k same threshold silent (once)');
ok(/150k/.test(run(150000)), '150k injects');
ok(/200k/.test(run(200000)) && /250k/.test(run(250000)), '200k, 250k inject');
ok(!fs.existsSync(path.join(tmp, 'restart-request.json')), 'no request before 300k');
const m = run(310000); ok(/310k/.test(m) && /handoff/.test(m) && /stop/.test(m), '300k strong line');
ok(fs.existsSync(path.join(tmp, 'restart-request.json')), '300k writes restart-request.json');
ok(run(320000) === '', 'no repeat at 300k');
ok(run(10, { agent_id: 'a1' }) === '' , 'subagent input is no-op');
const bad = spawnSync('node', [hook], { input: 'garbage', env, encoding: 'utf8' }); ok(bad.status === 0 && !bad.stdout, 'garbage input: silent no-op');
// watcher
const ad = path.join(tmp, 'agents'); fs.mkdirSync(ad);
fs.writeFileSync(path.join(ad, 'agent-aaa.jsonl'), line(1, 100000, 0) + '\n');
fs.writeFileSync(path.join(ad, 'agent-bbb.jsonl'), line(1, 250000, 60000) + '\n');
let w = spawnSync('node', [watch, ad], { env, encoding: 'utf8' });
ok(w.status === 2 && /bbb/.test(fs.readFileSync(path.join(tmp, 'agents-over-limit.txt'), 'utf8')) && !/aaa/.test(fs.readFileSync(path.join(tmp, 'agents-over-limit.txt'), 'utf8')), 'watcher flags only bbb (310001)');
w = spawnSync('node', [watch, ad], { env: { ...env, TOKEN_GUARD_AGENT_LIMIT: '400000' }, encoding: 'utf8' });
ok(w.status === 0 && !fs.existsSync(path.join(tmp, 'agents-over-limit.txt')), 'limit env respected, file cleared');
// restart helper must refuse when switch is off
const r = spawnSync('powershell', ['-NoProfile', '-File', path.join(__dirname, '..', 'scripts', 'restart-headless.ps1'), '-Manual'], { env: { ...env, TOKEN_GUARD_RESTART: '' }, encoding: 'utf8' });
ok(r.status === 1 && /not 1/.test(r.stdout), 'restart refused when TOKEN_GUARD_RESTART unset');
process.exit(fail);
