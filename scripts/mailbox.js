// token-guard mailbox: two append-only JSONL files shared by the lead and the successor session.
//   lead-to-successor.jsonl / successor-to-lead.jsonl, one {ts, from, type, text} per line.
// CLI:  node mailbox.js append <dir> <lead|successor> <info|question|done|handover> <text>
//       node mailbox.js read-new <dir> <lead|successor>   (prints new lines of the OTHER side's file, moves cursor)
//       node mailbox.js tail <dir> [n]                    (last n lines of both files, default 5)
// Cheap check: the cursor file stores the byte offset, so an unchanged file costs one stat().
const fs = require('fs'), path = require('path');
const TYPES = ['info', 'question', 'done', 'handover'], SIDES = ['lead', 'successor'];
const fileOf = (dir, from) => path.join(dir, `${from}-to-${from === 'lead' ? 'successor' : 'lead'}.jsonl`);

function append(dir, from, type, text) {
  if (!SIDES.includes(from)) throw new Error('from must be lead|successor');
  if (!TYPES.includes(type)) throw new Error('type must be ' + TYPES.join('|'));
  fs.mkdirSync(dir, { recursive: true });
  const rec = { ts: new Date().toISOString(), from, type, text: String(text) };
  fs.appendFileSync(fileOf(dir, from), JSON.stringify(rec) + '\n'); // single small write = atomic enough for append-only
  return rec;
}

// Returns the new records the OTHER side wrote since `me` last called this.
function readNew(dir, me) {
  const other = me === 'lead' ? 'successor' : 'lead', f = fileOf(dir, other), cf = path.join(dir, `cursor-${me}.json`);
  let off = 0; try { off = JSON.parse(fs.readFileSync(cf, 'utf8')).offset || 0; } catch (e) {}
  let size; try { size = fs.statSync(f).size; } catch (e) { return []; }
  if (size < off) off = 0; // file was replaced: start over
  if (size === off) return [];
  const fd = fs.openSync(f, 'r'), buf = Buffer.alloc(size - off);
  try { fs.readSync(fd, buf, 0, buf.length, off); } finally { fs.closeSync(fd); }
  const s = buf.toString('utf8'), end = s.lastIndexOf('\n') + 1; // ignore a half-written last line
  fs.writeFileSync(cf, JSON.stringify({ offset: off + Buffer.byteLength(s.slice(0, end)) }));
  return s.slice(0, end).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return { type: 'info', text: l }; } });
}

function tail(dir, n = 5) {
  return SIDES.map(s => { try { return fs.readFileSync(fileOf(dir, s), 'utf8').split('\n').filter(Boolean).slice(-n); } catch (e) { return []; } }).flat();
}
module.exports = { append, readNew, tail, fileOf };

if (require.main === module) {
  const [cmd, dir, a, b, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'append') console.log(JSON.stringify(append(dir, a, b, rest.join(' '))));
    else if (cmd === 'read-new') readNew(dir, a).forEach(r => console.log(JSON.stringify(r)));
    else if (cmd === 'tail') tail(dir, Number(a) || 5).forEach(l => console.log(l));
    else { console.error('usage: mailbox.js append|read-new|tail <dir> ...'); process.exit(1); }
  } catch (e) { console.error('mailbox: ' + e.message); process.exit(1); }
}
