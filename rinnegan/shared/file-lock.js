var fs = require('fs');

function lockedAppend(filePath, data, maxRetries) {
  maxRetries = maxRetries || 5;
  var lockPath = filePath + '.lock';
  var acquired = false;

  for (var i = 0; i < maxRetries; i++) {
    try {
      var fd = fs.openSync(lockPath, 'wx');
      fs.closeSync(fd);
      acquired = true;
      break;
    } catch (e) {
      if (e.code === 'EEXIST') {
        try {
          var stat = fs.statSync(lockPath);
          if (Date.now() - stat.mtimeMs > 5000) {
            try { fs.unlinkSync(lockPath); } catch (e2) {}
            continue;
          }
        } catch (e2) {
          try { fs.unlinkSync(lockPath); } catch (e3) {}
          continue;
        }
        // lock held by another process — retry immediately (no spin)
      } else {
        break;
      }
    }
  }

  try {
    fs.appendFileSync(filePath, data);
  } finally {
    if (acquired) {
      try { fs.unlinkSync(lockPath); } catch (e) {}
    }
  }
}

module.exports = { lockedAppend: lockedAppend };
