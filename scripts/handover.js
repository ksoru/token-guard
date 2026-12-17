// token-guard handover: the lead runs this when its agents are done.
//   node handover.js <mailbox-dir> <summary-file> [--close]   (--close runs close-lead.ps1 if TOKEN_GUARD_CLOSE_LEAD=1)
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
const closeCmd = () => `powershell -File "${path.join(__dirname, 'close-lead.ps1')}" -Mailbox`;
if (require.main === module) {
  try {
    const args = process.argv.slice(2), close = args.includes('--close'), [dir, summary] = args.filter(a => a !== '--close');
    handover(dir, summary);
    const cmd = `${closeCmd()} "${path.resolve(dir)}"`;
    console.log('handover sent; lead-stopped.flag written.\nNext (needs TOKEN_GUARD_CLOSE_LEAD=1): ' + cmd);
    if (close && process.env.TOKEN_GUARD_CLOSE_LEAD === '1') {
      const r = require('child_process').spawnSync('powershell', ['-NoProfile', '-File', path.join(__dirname, 'close-lead.ps1'), '-Mailbox', path.resolve(dir)], { encoding: 'utf8' });
      console.log(r.stdout.trim());
    } else if (close) console.log('--close ignored: TOKEN_GUARD_CLOSE_LEAD is not 1');
  } catch (e) { console.error('handover: ' + e.message); process.exit(1); }
}
