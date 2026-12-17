// token-guard handover: the lead runs this when its agents are done.
//   node handover.js <mailbox-dir> <summary-file>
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
  try { handover(process.argv[2], process.argv[3]); console.log('handover sent; lead-stopped.flag written. Now stop this session.'); }
  catch (e) { console.error('handover: ' + e.message); process.exit(1); }
}
