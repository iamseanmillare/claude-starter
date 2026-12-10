var fs = require('fs');
var path = require('path');

var rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
var SOURCE_FILES = ['ontology.json', 'patterns.json', 'references.json', 'solutions.json'];

module.exports = function computeFingerprint() {
  return SOURCE_FILES.map(function(f) {
    try { var s = fs.statSync(path.join(rinneganDir, f)); return s.size + ':' + s.mtimeMs; }
    catch (e) { return '0:0'; }
  }).join('|');
};
