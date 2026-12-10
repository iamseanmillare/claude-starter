// heartbeat.js — record that a CC hook EVENT actually fired on the current CC version.
// Proves liveness across version updates: if CC silently stops invoking a hook event
// (renamed event, changed contract), the heartbeat for that event goes version-stale and
// smoke.js's hook_liveness test fails. Near-zero overhead: a fast-path existsSync skips
// all work once an event has been recorded for the current version.
//
//   module form:  require('./heartbeat')('PreToolUse', payloadObj)   // in-process, cheap
//   cli form:     node heartbeat.js <Event>                          // reads stdin for shape
module.exports = function heartbeat(event, payload) {
  try {
    const fs = require('fs'), path = require('path');
    const HOME = process.env.HOME || process.env.USERPROFILE;
    const verFile = path.join(HOME, '.claude', 'cache', 'skills', 'session-hook', 'cc-seen-version.txt');
    const ver = (fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : '') || 'unknown';
    const dir = path.join(HOME, '.claude', 'cache', 'hooks', 'heartbeats');
    const seen = path.join(dir, event + '@' + ver + '.seen');
    if (fs.existsSync(seen)) return; // fast path: already recorded this event for this version
    // Only Claude Code's own payload carries hook_event_name; smoke and hand tests send none,
    // and a heartbeat they wrote would prove nothing about Claude Code firing the event.
    if (!payload || typeof payload !== 'object' || !payload.hook_event_name) return;
    let shape = null;
    if (payload && typeof payload === 'object') {
      shape = {
        top: Object.keys(payload).sort(),
        tool_input: (payload.tool_input && typeof payload.tool_input === 'object') ? Object.keys(payload.tool_input).sort() : [],
      };
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, event + '.json'), JSON.stringify({ event, version: ver, shape, ts: new Date().toISOString() }, null, 2));
    fs.writeFileSync(seen, '');
    // Only the current version's marker is ever checked, so drop this event's older ones.
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(event + '@') && f.endsWith('.seen') && f !== path.basename(seen)) fs.unlinkSync(path.join(dir, f));
    }
  } catch (e) { /* never let liveness recording break a hook */ }
};

if (require.main === module) {
  let payload = null;
  try { const d = require('fs').readFileSync(0, 'utf8'); if (d.trim()) payload = JSON.parse(d); } catch (e) {}
  module.exports(process.argv[2] || 'unknown', payload);
}
