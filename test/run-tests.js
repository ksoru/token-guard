// Tests: node test/run-tests.js  -- feeds fake transcripts to context-hook.js and watch-agents.js.
const { spawnSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-'));
// Safety net: defaults are ON now, so every test env points at a temp state dir, a FAKE claude.json and a MOCK start
// script (nothing real can start), and has autoStart/autoTrust off unless a test turns them on.
const mockStart = path.join(tmp, 'mock-start.js'), mockLog = path.join(tmp, 'mock-start.log');
fs.writeFileSync(mockStart, `require('fs').appendFileSync(${JSON.stringify(mockLog)}, process.argv.slice(2).join(' ') + '\\n');`);
const env = { ...process.env, TOKEN_GUARD_STATE_DIR: tmp, TOKEN_GUARD_START_SCRIPT: mockStart, TOKEN_GUARD_CLAUDE_JSON: path.join(tmp, 'fake-claude.json'), TOKEN_GUARD_RESTART: '0', TOKEN_GUARD_AUTOTRUST: '0', TOKEN_GUARD_FORCE: '', TOKEN_GUARD_CLOSE_LEAD: '', TOKEN_GUARD_ENABLED: '' };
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
const r = spawnSync('powershell', ['-NoProfile', '-File', path.join(__dirname, '..', 'scripts', 'restart-headless.ps1'), '-Manual'], { env: { ...env, TOKEN_GUARD_RESTART: '0' }, encoding: 'utf8' });
ok(r.status === 1 && /disabled/.test(r.stdout), 'restart refused when TOKEN_GUARD_RESTART=0');
// 200k hint mentions successor; 300k mentions handover
ok(/SUCCESSOR/.test(run(200000, { session_id: 's9' })), '200k suggests successor');
ok(/handover/.test(run(305000, { session_id: 's9' })), '300k mentions handover');
// mailbox: append, cursor read-new, partial line, other side isolation
const mb = require('../scripts/mailbox.js'), { handover } = require('../scripts/handover.js'), md = path.join(tmp, 'mb');
mb.append(md, 'lead', 'info', 'one'); mb.append(md, 'lead', 'question', 'two');
let got = mb.readNew(md, 'successor'); ok(got.length === 2 && got[0].text === 'one' && got[1].type === 'question', 'readNew returns both lines');
ok(mb.readNew(md, 'successor').length === 0, 'cursor: second read empty');
mb.append(md, 'lead', 'done', 'three'); fs.appendFileSync(mb.fileOf(md, 'lead'), '{"half":');
got = mb.readNew(md, 'successor'); ok(got.length === 1 && got[0].text === 'three', 'only new complete line, half line ignored');
ok(mb.readNew(md, 'lead').length === 0, 'lead does not read its own file');
mb.append(md, 'successor', 'done', 'x'); ok(mb.readNew(md, 'lead')[0].text === 'x', 'lead reads successor file');
let threw = false; try { mb.append(md, 'lead', 'bogus', 'x'); } catch (e) { threw = true; } ok(threw, 'bad type rejected');
// handover: line + flag, and refuses missing summary
var md2; const sum = path.join(tmp, 'sum.md'); fs.writeFileSync(sum, 'state');
md2 = path.join(tmp, 'mb2'); ok(!fs.existsSync(path.join(md2, 'lead-stopped.flag')), 'no flag before handover');
let t2 = false; try { handover(md2, path.join(tmp, 'nope.md')); } catch (e) { t2 = true; } ok(t2 && !fs.existsSync(path.join(md2, 'lead-stopped.flag')), 'handover without summary refused');
handover(md2, sum); const h = mb.tail(md2, 1).map(l => { try { return JSON.parse(l); } catch (e) { return {}; } }).find(o => o.type === 'handover');
ok(fs.existsSync(path.join(md2, 'lead-stopped.flag')) && h && h.text === sum, 'handover writes flag and line');
// successor starter refuses when switch off
const r2 = spawnSync('powershell', ['-NoProfile', '-File', path.join(__dirname, '..', 'scripts', 'start-successor.ps1'), '-WorkDir', tmp, '-JobsFile', sum], { env: { ...env, TOKEN_GUARD_RESTART: '0' }, encoding: 'utf8' });
ok(r2.status === 1 && /disabled/.test(r2.stdout), 'successor refused when TOKEN_GUARD_RESTART=0');

// ---- visible successor, record-session, close-lead ----
const S = path.join(__dirname, '..', 'scripts'), PS = (f, a, e) => spawnSync('powershell', ['-NoProfile', '-File', path.join(S, f), ...a], { env: { ...env, ...e }, encoding: 'utf8' });
for (const f of ['start-successor.ps1', 'restart-headless.ps1', 'close-lead.ps1', 'successor-tab.ps1']) { // parser check
  const c = spawnSync('powershell', ['-NoProfile', '-Command', `$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${path.join(S, f)}',[ref]$null,[ref]$e);if($e){$e|%{$_.Message};exit 1}`], { encoding: 'utf8' });
  ok(c.status === 0, 'parses: ' + f + ' ' + c.stdout.trim());
}
// visible start with a mock wt (.cmd that records its args); -Resume text; guards
const work = path.join(tmp, 'work'); fs.mkdirSync(work); const wtLog = path.join(tmp, 'wt-args.txt');
const mockWt = path.join(tmp, 'mockwt.cmd'); fs.writeFileSync(mockWt, `@echo %* > "${wtLog}"\r\n`);
const sd = path.join(tmp, 'sd1'), mbx = path.join(tmp, 'mbx');
const v = PS('start-successor.ps1', ['-WorkDir', work, '-JobsFile', sum, '-Mailbox', mbx, '-Resume'], { TOKEN_GUARD_RESTART: '1', TOKEN_GUARD_WT: mockWt, TOKEN_GUARD_STATE_DIR: sd });
for (let i = 0; i < 20 && !fs.existsSync(wtLog); i++) spawnSync('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 250']); // Start-Process is async
const wa = fs.existsSync(wtLog) ? fs.readFileSync(wtLog, 'utf8') : '';
ok(v.status === 0 && /VISIBLE/.test(v.stdout), 'visible start ok: ' + v.stdout.trim() + v.stderr.trim());
ok(/-w 0 new-tab --title successor/.test(wa) && /successor-tab\.ps1/.test(wa) && /-NoExit/.test(wa), 'wt gets new-tab in window 0 + launcher');
const pr = fs.readFileSync(path.join(mbx, 'successor-prompt.md'), 'utf8');
ok(/REPLACEMENT SUCCESSOR/.test(pr) && /git log/.test(pr), '-Resume text in prompt');
ok(/successor online/.test(pr) && /asleep/.test(pr) && /worktree/.test(pr), 'prompt: announce line, sleep rule, worktree rule');
const v2 = PS('start-successor.ps1', ['-WorkDir', work, '-JobsFile', sum, '-Mailbox', mbx], { TOKEN_GUARD_RESTART: '1', TOKEN_GUARD_WT: mockWt, TOKEN_GUARD_STATE_DIR: sd });
ok(v2.status === 1 && /lock|cooldown/.test(v2.stdout), 'second start refused (lock/cooldown)');
// tab launcher with a mock claude in PATH that only echoes its args
const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin); const cOut = path.join(tmp, 'claude-args.txt');
fs.writeFileSync(path.join(bin, 'claude.cmd'), `@echo %* > "${cOut}"\r\n`);
const lk = path.join(tmp, 'x.lock'); fs.writeFileSync(lk, '');
PS('successor-tab.ps1', ['-WorkDir', work, '-PromptFile', 'P.md', '-Lock', lk], { PATH: bin + path.delimiter + process.env.PATH });
const ca = fs.existsSync(cOut) ? fs.readFileSync(cOut, 'utf8') : '';
ok(/--permission-mode auto/.test(ca) && /P\.md/.test(ca) && !/ -p /.test(ca) && !fs.existsSync(lk), 'tab launcher: interactive claude, no -p, lock removed');
// record-session: finds no claude ancestor in the test -> writes nothing; ancestor logic on a fake process list
const rs = require('../scripts/record-session.js');
const fake = [{ ProcessId: 1, ParentProcessId: 0, Name: 'claude.exe', Start: 'S' }, { ProcessId: 2, ParentProcessId: 1, Name: 'bash.exe' }, { ProcessId: 3, ParentProcessId: 2, Name: 'node.exe', CommandLine: 'node hook.js' }, { ProcessId: 9, ParentProcessId: 8, Name: 'node.exe' }];
ok(rs.findClaudeAncestor(fake, 3).pid === 1 && rs.findClaudeAncestor(fake, 9) === null, 'ancestor walk: finds claude.exe, null when none');
const sdr = path.join(tmp, 'sdr'); spawnSync('node', [path.join(S, 'record-session.js')], { input: '{"session_id":"z"}', env: { ...env, TOKEN_GUARD_STATE_DIR: sdr }, encoding: 'utf8' });
const rj = path.join(sdr, 'lead-session.json'); // under a real claude the ancestor exists; the file must then be a valid record
ok(!fs.existsSync(rj) || JSON.parse(fs.readFileSync(rj, 'utf8')).pid > 0, 'record-session: silent, record valid if written');
// close-lead with a FAKE process (ping.exe), never a claude
const cl = (mb, st, e = {}) => PS('close-lead.ps1', ['-Mailbox', mb, '-StateDir', st, '-ExpectedName', 'ping.exe', '-WaitSeconds', '2'], { TOKEN_GUARD_CLOSE_LEAD: '1', TOKEN_GUARD_FORCE: '0', ...e });
const fakeP = spawnSync('powershell', ['-NoProfile', '-Command', '(Start-Process ping -ArgumentList "-t","127.0.0.1" -WindowStyle Hidden -PassThru).Id'], { encoding: 'utf8' });
const fakeS = spawnSync('powershell', ['-NoProfile', '-Command', '(Start-Process ping -ArgumentList "-t","127.0.0.1" -WindowStyle Hidden -PassThru).Id'], { encoding: 'utf8' }); // fake SUCCESSOR
const fpid = Number(fakeP.stdout.trim()), spid = Number(fakeS.stdout.trim()), aliveP = id => spawnSync('powershell', ['-NoProfile', '-Command', `if(Get-Process -Id ${id} -ErrorAction SilentlyContinue){'yes'}else{'no'}`], { encoding: 'utf8' }).stdout.trim() === 'yes', alive = () => aliveP(fpid);
try {
  const info = rs.infoOf(rs.listProcs(), fpid), cs = path.join(tmp, 'cs'), cm = path.join(tmp, 'cm'); fs.mkdirSync(cs); fs.mkdirSync(cm);
  const rec = i => fs.writeFileSync(path.join(cs, 'lead-session.json'), JSON.stringify(i));
  rec(info);
  ok(PS('close-lead.ps1', ['-Mailbox', cm, '-StateDir', cs, '-ExpectedName', 'ping.exe'], { TOKEN_GUARD_CLOSE_LEAD: '0' }).status === 1 && alive(), 'close-lead refuses with TOKEN_GUARD_CLOSE_LEAD=0');
  let c = cl(cm, cs); ok(c.status === 1 && /flag/.test(c.stdout) && alive(), 'refuses without flag/handover');
  handover(cm, sum); // writes handover line + flag
  c = cl(cm, cs); ok(c.status === 1 && /successor online/.test(c.stdout) && alive(), 'refuses without "successor online" line');
  mb.append(cm, 'successor', 'info', 'successor online');
  c = cl(cm, cs); ok(c.status === 1 && /successor-session/.test(c.stdout) && alive(), 'refuses without a recorded successor');
  const sinfo = rs.infoOf(rs.listProcs(), spid); fs.writeFileSync(path.join(cs, 'successor-session.json'), JSON.stringify(sinfo));
  spawnSync('powershell', ['-NoProfile', '-Command', `Stop-Process -Id ${spid} -Force`]);
  c = cl(cm, cs); ok(c.status === 1 && /not alive/.test(c.stdout) && alive(), 'refuses when the successor process is dead');
  const fakeS2 = Number(spawnSync('powershell', ['-NoProfile', '-Command', '(Start-Process ping -ArgumentList "-t","127.0.0.1" -WindowStyle Hidden -PassThru).Id'], { encoding: 'utf8' }).stdout.trim()); // live fake successor
  const sinfo2 = rs.infoOf(rs.listProcs(), fakeS2); fs.writeFileSync(path.join(cs, 'successor-session.json'), JSON.stringify(sinfo2));
  rec({ ...info, start: new Date(Date.parse(info.start) - 60000).toISOString() });
  c = cl(cm, cs); ok(c.status === 1 && /start time/.test(c.stdout) && alive(), 'refuses with wrong start time');
  rec({ ...info, pid: fpid });
  c = PS('close-lead.ps1', ['-Mailbox', cm, '-StateDir', cs, '-ExpectedName', 'claude.exe', '-WaitSeconds', '2'], { TOKEN_GUARD_CLOSE_LEAD: '1' }); ok(c.status === 1 && /expected|not the recorded/.test(c.stdout) && alive(), 'refuses with wrong image name');
  fs.writeFileSync(path.join(cs, 'successor-session.json'), JSON.stringify(info));
  c = cl(cm, cs, { TOKEN_GUARD_FORCE: '1' }); ok(c.status === 1 && /successor/.test(c.stdout) && alive(), 'refuses when the pid is the successor');
  fs.writeFileSync(path.join(cs, 'successor-session.json'), JSON.stringify(sinfo2)); // back to the live fake successor
  c = cl(cm, cs); if (alive()) ok(c.status === 1 && /FORCE/.test(c.stdout), 'polite close ignored, no force when force is off'); else ok(c.status === 0, 'polite close worked');
  c = cl(cm, cs, { TOKEN_GUARD_FORCE: '1' }); ok(!alive(), 'closes the recorded process (forced when needed): ' + c.stdout.trim());
  ok(aliveP(fakeS2), 'the successor itself was not touched');
  spawnSync('powershell', ['-NoProfile', '-Command', `Stop-Process -Id ${fakeS2} -Force -ErrorAction SilentlyContinue`]);
} finally { spawnSync('powershell', ['-NoProfile', '-Command', `Stop-Process -Id ${fpid},${spid} -Force -ErrorAction SilentlyContinue`]); }

// ---- config: defaults, file, env override ----
const lib = require('../scripts/lib.js');
const cfgRun = (e, dir) => JSON.parse(spawnSync('node', [path.join(S, 'lib.js'), 'config'], { env: { ...process.env, TOKEN_GUARD_STATE_DIR: dir, TOKEN_GUARD_ENABLED: '', TOKEN_GUARD_RESTART: '', TOKEN_GUARD_CLOSE_LEAD: '', TOKEN_GUARD_FORCE: '', TOKEN_GUARD_AUTOTRUST: '', TOKEN_GUARD_VISIBLE: '', TOKEN_GUARD_SLEEP_RULE: '', TOKEN_GUARD_PROMPT: '', TOKEN_GUARD_WINDOW: '', TOKEN_GUARD_AGENT_LIMIT: '', ...e }, encoding: 'utf8' }).stdout);
const cd = path.join(tmp, 'cfg1'), c0 = cfgRun({}, cd);
ok(JSON.stringify(c0) === JSON.stringify(lib.DEFAULTS) && c0.autoStart && c0.visible && c0.autoTrust && c0.closeLead && c0.force && c0.startSuccessorAt === 200 && c0.startSuccessorIdleAt === 300 && c0.promptDefault === 'resume handoff', 'config defaults = the working method');
ok(fs.existsSync(path.join(cd, 'config.json')) && /enabled/.test(fs.readFileSync(path.join(cd, 'config.json'), 'utf8')), 'config.json created with defaults on first run');
fs.writeFileSync(path.join(cd, 'config.json'), JSON.stringify({ closeLead: false, thresholds: 'bad', agentLimit: 5 }));
const c1 = cfgRun({}, cd); ok(c1.closeLead === false && c1.agentLimit === 5 && c1.thresholds.length === 5 && c1.autoStart === true, 'file overrides; wrong type -> default');
const c2 = cfgRun({ TOKEN_GUARD_RESTART: '0', TOKEN_GUARD_CLOSE_LEAD: '1', TOKEN_GUARD_ENABLED: '0', TOKEN_GUARD_AGENT_LIMIT: '7', TOKEN_GUARD_PROMPT: 'x' }, cd);
ok(c2.autoStart === false && c2.closeLead === true && c2.enabled === false && c2.agentLimit === 7 && c2.promptDefault === 'x', 'env overrides file (0 = off, 1 = on)');
const stat = spawnSync('node', [path.join(S, 'status.js')], { env: { ...env, TOKEN_GUARD_STATE_DIR: cd }, encoding: 'utf8' });
ok(stat.status === 0 && /effective config/.test(stat.stdout) && /successor alive: no/.test(stat.stdout), 'status.js prints config + successor state');

// ---- autoStart from the hook (mock start script): once, never twice ----
const ad2 = path.join(tmp, 'as'); fs.mkdirSync(path.join(ad2, 'proj'), { recursive: true }); fs.writeFileSync(path.join(ad2, 'proj', 'demo-handoff.md'), 'state');
const hookRun = (n, e = {}, extra = {}) => {
  fs.writeFileSync(tr, line(2, n - 2, 0) + '\n');
  const r = spawnSync('node', [hook], { input: JSON.stringify({ session_id: 'as1', transcript_path: tr, cwd: path.join(ad2, 'proj'), hook_event_name: 'PostToolUse', ...extra }), env: { ...env, TOKEN_GUARD_STATE_DIR: ad2, TOKEN_GUARD_RESTART: '', ...e }, encoding: 'utf8' });
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
};
const sleepMs = ms => spawnSync('node', ['-e', `setTimeout(()=>{},${ms})`]);
const launches = () => { sleepMs(700); return fs.existsSync(mockLog) ? fs.readFileSync(mockLog, 'utf8').split('\n').filter(Boolean).length : 0; };
fs.rmSync(mockLog, { force: true });
ok(!/started/.test(hookRun(150000)) && launches() === 0, 'autoStart: nothing below the threshold');
const sub = path.join(tr.replace(/\.jsonl$/, ''), 'subagents'); fs.mkdirSync(sub, { recursive: true }); fs.writeFileSync(path.join(sub, 'agent-x.jsonl'), '{}\n'); // a running agent
const am = hookRun(205000);
ok(/successor started in a new tab/.test(am) && launches() === 1, 'autoStart: 200k with agents running launches the mock once: ' + am);
const la = fs.readFileSync(mockLog, 'utf8');
ok(/-WorkDir .*proj/.test(la) && /-LeadCwd/.test(la) && /jobs\.md/.test(la), 'autoStart: WorkDir/LeadCwd/jobs passed');
ok(/demo-handoff\.md/.test(fs.readFileSync(path.join(ad2, 'proj', '.token-guard', 'jobs.md'), 'utf8')), 'default jobs file points at the *-handoff.md');
hookRun(260000); hookRun(320000); ok(launches() === 1, 'autoStart: never a second launch in the same session');
// lock = a successor is alive -> no start even over the threshold
fs.rmSync(mockLog, { force: true }); fs.writeFileSync(path.join(ad2, 'successor.lock'), '');
hookRun(300000, {}, { session_id: 'as2' }); ok(launches() === 0, 'autoStart: a live successor (fresh lock) blocks a second start');
fs.rmSync(path.join(ad2, 'successor.lock'));
// no agents running -> waits for 300k; enabled:false / autoStart off -> never
fs.rmSync(sub, { recursive: true });
hookRun(250000, {}, { session_id: 'as3' }); ok(launches() === 0, 'autoStart: no agents running, 250k does not start');
hookRun(300000, { TOKEN_GUARD_ENABLED: '0' }, { session_id: 'as3' }); ok(launches() === 0, 'enabled:false = hook does nothing');
hookRun(300000, { TOKEN_GUARD_RESTART: '0' }, { session_id: 'as3' }); ok(launches() === 0, 'autoStart off (TOKEN_GUARD_RESTART=0) = no start');
hookRun(300000, {}, { session_id: 'as3' }); ok(launches() === 1, 'autoStart: no agents running, 300k starts');

// ---- trust-folder.js on a COPY of a fake claude.json with case-duplicate keys ----
const T = path.join(S, 'trust-folder.js'), cj = path.join(tmp, 'cj', '.claude.json'); fs.mkdirSync(path.dirname(cj));
const proj = path.join(tmp, 'trustme'); fs.mkdirSync(proj);
const fwd = path.resolve(proj).replace(/\\/g, '/'), lowDrive = fwd[0].toLowerCase() + fwd.slice(1), upDrive = fwd[0].toUpperCase() + fwd.slice(1);
const fake1 = { secretToken: 'SECRET-VALUE-123', projects: { [upDrive]: { allowedTools: ['x'], hasTrustDialogAccepted: false }, [lowDrive]: { note: 'keep' }, other: { hasTrustDialogAccepted: false } } };
fs.writeFileSync(cj, JSON.stringify(fake1));
const tf = spawnSync('node', [T, proj], { env: { ...env, TOKEN_GUARD_CLAUDE_JSON: cj }, encoding: 'utf8' });
const after = JSON.parse(fs.readFileSync(cj, 'utf8'));
ok(tf.status === 0 && after.projects[upDrive].hasTrustDialogAccepted === true && after.projects[lowDrive].hasTrustDialogAccepted === true && after.projects[lowDrive].note === 'keep' && after.projects.other.hasTrustDialogAccepted === false && after.secretToken === 'SECRET-VALUE-123', 'trust-folder: both case variants trusted, other keys kept');
ok(JSON.parse(fs.readFileSync(path.join(path.dirname(cj), '.claude.json.token-guard.bak'), 'utf8')).projects[upDrive].hasTrustDialogAccepted === false, 'trust-folder: backup of the old file made');
ok(!/SECRET|allowedTools|keep/.test(tf.stdout + tf.stderr) && /true$/.test(tf.stdout.trim()), 'trust-folder: prints only path + true');
const mt = fs.statSync(cj).mtimeMs; sleepMs(50); spawnSync('node', [T, proj], { env: { ...env, TOKEN_GUARD_CLAUDE_JSON: cj } });
ok(fs.statSync(cj).mtimeMs === mt, 'trust-folder: already trusted = no write');
fs.writeFileSync(cj, '{ not json SECRET-VALUE-123'); const bad2 = spawnSync('node', [T, proj], { env: { ...env, TOKEN_GUARD_CLAUDE_JSON: cj }, encoding: 'utf8' });
ok(bad2.status === 1 && /false$/.test(bad2.stdout.trim()) && !/SECRET/.test(bad2.stdout + bad2.stderr) && fs.readFileSync(cj, 'utf8') === '{ not json SECRET-VALUE-123', 'trust-folder: unparsable file refused, untouched, nothing leaked');
ok(!fs.readdirSync(path.dirname(cj)).some(f => /\.tmp$/.test(f)), 'trust-folder: no temp file left');
process.exit(fail);
