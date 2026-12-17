// token-guard shared helpers. Used by context-hook.js and watch-agents.js.
const fs = require('fs'), path = require('path'), os = require('os');

// Read the last `bytes` of a file (cheap; never reads the whole transcript).
function tail(file, bytes = 262144) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, n = Math.min(bytes, size);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    const lines = buf.toString('utf8').split('\n');
    if (size > n) lines.shift(); // first line may be cut in half
    return lines;
  } finally { fs.closeSync(fd); }
}

// Context size of the newest assistant message that carries usage.
// Verified real fields: message.usage.{input_tokens,cache_read_input_tokens,cache_creation_input_tokens}.
function latestContext(file) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || l.indexOf('"usage"') < 0) continue;
    try {
      const u = (JSON.parse(l).message || {}).usage;
      if (!u) continue;
      const t = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      if (t > 0) return t; // skip synthetic zero-usage messages
    } catch (e) { /* partial/bad line: skip */ }
  }
  return null;
}

// Where small state files live.
function stateDir() {
  const d = process.env.TOKEN_GUARD_STATE_DIR || process.env.CLAUDE_PLUGIN_DATA || path.join(os.homedir(), '.claude', 'token-guard-state');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
module.exports = { tail, latestContext, stateDir };
