// token-guard SessionStart hook: records WHICH claude process runs this session, so close-lead.ps1
// can later close exactly that one process. Writes lead-session.json (or successor-session.json when
// env TOKEN_GUARD_ROLE=successor, set by successor-tab.ps1) = {pid,name,start,session_id,at}.
// Walks up the parent chain from this hook process; only an ancestor named claude.exe (or node.exe whose
// command line mentions claude) is accepted - never guessed. Any error = silent no-op.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');

// One CIM query lists all processes; Start is UTC ISO so it can be compared later.
function listProcs() {
  const ps = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine," +
    "@{n='Start';e={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress";
  const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 12000, maxBuffer: 64 << 20 });
  const j = JSON.parse(r.stdout); return Array.isArray(j) ? j : [j];
}
const isClaude = p => /^claude\.exe$/i.test(p.Name) || (/^node\.exe$/i.test(p.Name) && /claude/i.test(p.CommandLine || ''));

// First claude ancestor of `pid` (excluded itself), or null.
function findClaudeAncestor(procs, pid) {
  const by = new Map(procs.map(p => [p.ProcessId, p]));
  let cur = by.get(pid);
  for (let i = 0; i < 25 && cur; i++) {
    cur = by.get(cur.ParentProcessId);
    if (cur && isClaude(cur)) return { pid: cur.ProcessId, name: cur.Name, start: cur.Start };
  }
  return null;
}
// Info for one pid (used by tests to build a record for a fake process).
const infoOf = (procs, pid) => { const p = procs.find(x => x.ProcessId === pid); return p && { pid: p.ProcessId, name: p.Name, start: p.Start }; };
module.exports = { listProcs, findClaudeAncestor, infoOf, isClaude };

if (require.main === module) {
  try {
    const { stateDir } = require('./lib.js');
    let input = {}; try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch (e) {}
    if (input.agent_id) process.exit(0);
    const found = findClaudeAncestor(listProcs(), process.pid);
    if (!found) process.exit(0);
    const f = process.env.TOKEN_GUARD_ROLE === 'successor' ? 'successor-session.json' : 'lead-session.json';
    fs.writeFileSync(path.join(stateDir(), f), JSON.stringify({ ...found, session_id: input.session_id || '', at: new Date().toISOString() }));
  } catch (e) { /* never break a session */ }
  process.exit(0);
}
