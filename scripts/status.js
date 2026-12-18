// token-guard status:  node scripts/status.js   (the "/token-guard" style check)
// Prints the effective config, the state files and whether a successor is alive. Read-only apart from
// creating config.json with the defaults on the very first run.
const fs = require('fs'), path = require('path');
const { config, stateDir, successorAlive } = require('./lib.js');
const dir = stateDir(), cfg = config();
console.log('state dir: ' + dir + '\n\neffective config (file + env overrides):\n' + JSON.stringify(cfg, null, 2) + '\n\nstate files:');
for (const f of fs.readdirSync(dir).sort()) { const s = fs.statSync(path.join(dir, f)); if (s.isFile()) console.log('  ' + f.padEnd(28) + s.size + ' B  ' + s.mtime.toISOString()); }
console.log('\nsuccessor alive: ' + (successorAlive(dir) ? 'yes' : 'no') + (cfg.enabled ? '' : '\nNOTE: enabled=false, token-guard is off'));
