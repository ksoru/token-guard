// token-guard handover: the lead runs this when its agents are done.
//   node handover.js <mailbox-dir> <summary-file> [--no-close]   (closes the lead via close-lead.ps1 when config closeLead is on)
// Appends a `handover` line (text = the summary file's PATH, so the successor reads it) and writes
// lead-stopped.flag. The successor treats the flag as "the lead is gone, I own everything".
const fs = require('fs'), path = require('path');
const { append } = require('./mailbox.js');
function handover(dir, summary) {
  if (!summary || !fs.existsSync(summary)) throw new Error('summary file not found: ' + summary);
  append(dir, 'lead', 'handover', path.resolve(summary));
  fs.writeFileSync(path.join(dir, 'lead-stopped.flag'), new Date().toISOString() + '\n');
}
module.exports = { handover };
if (require.main === module) {
  try {
    const args = process.argv.slice(2), noClose = args.includes('--no-close'), [dir, summary] = args.filter(a => !a.startsWith('--'));
    handover(dir, summary);
    console.log('handover sent; lead-stopped.flag written.');
    const cfg = require('./lib.js').config();
    if (cfg.enabled && cfg.closeLead && !noClose) { // config closeLead (env TOKEN_GUARD_CLOSE_LEAD=0 = off). close-lead.ps1 itself refuses unless the successor is online + alive.
      console.log('closing the lead (graceful, then forced if config force)...');
      const r = require('child_process').spawnSync('powershell', ['-NoProfile', '-File', path.join(__dirname, 'close-lead.ps1'), '-Mailbox', path.resolve(dir)], { encoding: 'utf8' });
      console.log((r.stdout || '').trim() || (r.stderr || '').trim());
    } else console.log('lead not closed (closeLead off or --no-close).');
  } catch (e) { console.error('handover: ' + e.message); process.exit(1); }
}
