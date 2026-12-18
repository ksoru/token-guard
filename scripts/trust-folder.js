// token-guard autoTrust helper:  node trust-folder.js <folder>
// Sets projects[<folder with forward slashes>].hasTrustDialogAccepted = true in ~/.claude.json (env
// TOKEN_GUARD_CLAUDE_JSON overrides the file, for tests), and the same for any case-variant key of that path
// the file already holds (e.g. lowercase drive letter). ~/.claude.json is written concurrently by running Claude
// sessions, so: Node JSON (case-differing keys are fine), backup first (.claude.json.token-guard.bak, newest only),
// re-read right before writing, temp file in the same folder + rename, refuse if it does not parse.
// Prints ONLY the folder path and true/false - never any other value from the file. Exit 0 = trusted, 1 = not.
const fs = require('fs'), path = require('path'), os = require('os');
function trust(folder, file) {
  const key = path.resolve(folder).replace(/\\/g, '/');
  // set the flag on `d` (parsed data); returns true when something changed
  const apply = d => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('unexpected file shape');
    if (d.projects === undefined) d.projects = {};
    const keys = [key, ...Object.keys(d.projects).filter(k => k.replace(/\\/g, '/').toLowerCase() === key.toLowerCase())];
    let changed = false;
    for (const k of new Set(keys)) {
      if (!d.projects[k] || typeof d.projects[k] !== 'object') d.projects[k] = {};
      if (d.projects[k].hasTrustDialogAccepted !== true) { d.projects[k].hasTrustDialogAccepted = true; changed = true; }
    }
    return changed;
  };
  const first = JSON.parse(fs.readFileSync(file, 'utf8')); // throws if unparsable -> refuse, file untouched
  if (!apply(first)) return key; // already trusted: no write at all
  fs.copyFileSync(file, path.join(path.dirname(file), '.claude.json.token-guard.bak'));
  const fresh = JSON.parse(fs.readFileSync(file, 'utf8')); // re-read right before writing: keep other sessions' changes
  if (apply(fresh)) {
    const tmp = path.join(path.dirname(file), `.claude.json.tg-${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(fresh, null, 2));
    fs.renameSync(tmp, file);
  }
  return key;
}
module.exports = { trust };
if (require.main === module) {
  const folder = process.argv[2], file = process.env.TOKEN_GUARD_CLAUDE_JSON || path.join(os.homedir(), '.claude.json');
  try {
    if (!folder) throw new Error('usage: trust-folder.js <folder>');
    console.log(`trusted ${trust(folder, file)} true`);
  } catch (e) { console.log(`trusted ${folder || ''} false`); process.exit(1); } // message never contains file content
}
