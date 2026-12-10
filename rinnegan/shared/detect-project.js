var fs = require('fs');
var path = require('path');

var projectsFile = path.join(path.dirname(__dirname), 'projects.json');

function detectProject(cwd) {
  var cwdNorm = (cwd || process.cwd()).replace(/\\/g, '/').toLowerCase();
  var best = null;
  var bestPos = -1;
  try {
    var projs = JSON.parse(fs.readFileSync(projectsFile, 'utf8')).projects || {};
    for (var name in projs) {
      var ptns = projs[name].patterns || [];
      for (var j = 0; j < ptns.length; j++) {
        var pos = cwdNorm.indexOf(ptns[j].toLowerCase());
        if (pos > bestPos) { best = name; bestPos = pos; }
      }
    }
  } catch (e) {}
  return best;
}

function detectProjectWithAliases(cwd) {
  var cwdNorm = (cwd || process.cwd()).replace(/\\/g, '/').toLowerCase();
  var best = null;
  var bestPos = -1;
  var bestAliases = [];
  try {
    var projs = JSON.parse(fs.readFileSync(projectsFile, 'utf8')).projects || {};
    for (var name in projs) {
      var ptns = projs[name].patterns || [];
      for (var j = 0; j < ptns.length; j++) {
        var pos = cwdNorm.indexOf(ptns[j].toLowerCase());
        if (pos > bestPos) {
          best = name;
          bestPos = pos;
          bestAliases = [name];
          for (var a = 0; a < ptns.length; a++) {
            var stripped = ptns[a].replace(/^[/\\]+/, '').toLowerCase();
            if (bestAliases.indexOf(stripped) === -1) bestAliases.push(stripped);
          }
        }
      }
    }
  } catch (e) {}
  return { tag: best, aliases: bestAliases };
}

module.exports = detectProject;
module.exports.withAliases = detectProjectWithAliases;
