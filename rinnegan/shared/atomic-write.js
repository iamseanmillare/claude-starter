var fs = require('fs');

// Windows refuses a rename onto a destination another process holds open — an
// antivirus scan mid-file, or a concurrent reader — and throws EPERM/EBUSY.
// Unguarded, that propagates out and leaves the draft on disk forever while the
// write silently never lands (one such orphan sat in cache/rinnegan for 5 weeks).
// Holders release in milliseconds, so a few short retries clear it.
// Retries are synchronous because every caller is, and hook callers must finish
// before the prompt proceeds.
// Budget totals ~1.9s. Measured: a reader holding the file for 1.5s outlasts a
// 155ms budget, and an antivirus pass over a multi-MB json is the same order.
// The cost is only ever paid on the failure path, which beats losing the write.
var RETRYABLE = { EPERM: true, EBUSY: true, EACCES: true };
var BACKOFF_MS = [15, 40, 100, 250, 500, 1000];

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = function atomicWrite(filePath, data) {
  var content = typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n';
  var tmp = filePath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, content);

  for (var attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      if (!RETRYABLE[err.code] || attempt >= BACKOFF_MS.length) {
        // Never leave the draft behind. An orphaned .tmp is invisible debris that
        // hides the fact this write never landed.
        try { fs.unlinkSync(tmp); } catch (e) {}
        throw err;
      }
      sleepSync(BACKOFF_MS[attempt]);
    }
  }
};
