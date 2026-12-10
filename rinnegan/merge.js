#!/usr/bin/env node
/**
 * merge.js — Merge two rinnegan entries into one
 *
 * Unions triggers, tags, context. Sums hits. Keeps the longer description.
 * Deletes source entry.
 *
 * Usage:
 *   node merge.js <source-key> <target-key>           — merge source INTO target, delete source
 *   node merge.js <source-key> <target-key> --dry-run — preview what would change
 */

var fs = require('fs');
var path = require('path');
var atomicWrite = require('./shared/atomic-write');

var rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
var filePaths = {
  ontology: path.join(rinneganDir, 'ontology.json'),
  patterns: path.join(rinneganDir, 'patterns.json'),
  references: path.join(rinneganDir, 'references.json')
};

var dryRun = process.argv.includes('--dry-run');
var args = process.argv.slice(2).filter(function(a) { return !a.startsWith('--'); });

if (args.length < 2) {
  console.log('Usage: node merge.js <source-key> <target-key> [--dry-run]');
  console.log('  Merges source INTO target. Source is deleted after merge.');
  process.exit(1);
}

var sourceKey = args[0];
var targetKey = args[1];

if (sourceKey === targetKey) {
  console.error('Source and target cannot be the same entry.');
  process.exit(1);
}

// Load all data files
var rawData = {};
var containers = {};
try {
  rawData.ontology = JSON.parse(fs.readFileSync(filePaths.ontology, 'utf8'));
  rawData.patterns = JSON.parse(fs.readFileSync(filePaths.patterns, 'utf8'));
  rawData.references = JSON.parse(fs.readFileSync(filePaths.references, 'utf8'));
  containers.ontology = rawData.ontology.concepts || {};
  containers.patterns = rawData.patterns.patterns || {};
  containers.references = rawData.references.references || {};
} catch (e) {
  console.error('Failed to load data files:', e.message);
  process.exit(1);
}

function findEntry(key) {
  if (containers.ontology[key]) return { file: 'ontology', entry: containers.ontology[key] };
  if (containers.patterns[key]) return { file: 'patterns', entry: containers.patterns[key] };
  if (containers.references[key]) return { file: 'references', entry: containers.references[key] };
  return null;
}

var source = findEntry(sourceKey);
var target = findEntry(targetKey);

if (!source) { console.error('Source not found: ' + sourceKey); process.exit(1); }
if (!target) { console.error('Target not found: ' + targetKey); process.exit(1); }
if (source.file !== target.file) {
  console.error('Cannot merge across files: ' + sourceKey + ' (' + source.file + ') → ' + targetKey + ' (' + target.file + ')');
  process.exit(1);
}

var s = source.entry;
var t = target.entry;
var changes = [];

// Union array fields
var arrayFields = ['trigger', 'tags', 'context', 'steps', 'source', 'conditions', 'limitations',
  'takeaways', 'applicable_to', 'concepts'];

for (var i = 0; i < arrayFields.length; i++) {
  var field = arrayFields[i];
  var sArr = [].concat(s[field] || []);
  var tArr = [].concat(t[field] || []);
  if (sArr.length === 0) continue;
  var before = tArr.length;
  var merged = tArr.slice();
  for (var j = 0; j < sArr.length; j++) {
    if (merged.indexOf(sArr[j]) === -1 && sArr[j] !== targetKey) {
      merged.push(sArr[j]);
    }
  }
  // Remove self-reference to source key
  merged = merged.filter(function(v) { return v !== sourceKey; });
  if (merged.length !== before) {
    t[field] = merged;
    changes.push('  ' + field + ': ' + before + ' → ' + merged.length + ' (+' + (merged.length - before) + ' from source)');
  }
}

// Merge hits (sum)
var sHits = s._hits || 0;
var tHits = t._hits || 0;
if (sHits > 0) {
  t._hits = tHits + sHits;
  changes.push('  _hits: ' + tHits + ' → ' + t._hits + ' (added ' + sHits + ' from source)');
}

// Keep more recent _last_hit
if (s._last_hit && (!t._last_hit || s._last_hit > t._last_hit)) {
  t._last_hit = s._last_hit;
  changes.push('  _last_hit: updated to ' + s._last_hit + ' (source was more recent)');
}

// Merge text fields — keep longer version
var textFields = ['definition', 'description', 'resolution', 'anti_pattern', 'value'];
for (var ti = 0; ti < textFields.length; ti++) {
  var tf = textFields[ti];
  if (s[tf] && (!t[tf] || s[tf].length > t[tf].length)) {
    t[tf] = s[tf];
    changes.push('  ' + tf + ': took source version (longer)');
  }
}

// Merge aliases (ontology only)
if (s.aliases && typeof s.aliases === 'object') {
  if (!t.aliases) t.aliases = {};
  for (var platform in s.aliases) {
    if (!t.aliases[platform]) {
      t.aliases[platform] = s.aliases[platform];
      changes.push('  aliases.' + platform + ': copied from source');
    }
  }
}

// Delete source entry
var containerKey = source.file === 'ontology' ? 'concepts' : source.file;
delete containers[source.file][sourceKey];

// Update _meta
var metaKey = source.file === 'ontology' ? 'concepts' : source.file;
rawData[source.file]._meta.updated = new Date().toISOString().slice(0, 10);

// Update modified date on target
t.modified = new Date().toISOString().slice(0, 10);

if (dryRun) {
  console.log('DRY RUN — would merge ' + sourceKey + ' INTO ' + targetKey + ' (' + source.file + ')');
  console.log('');
  console.log('Changes:');
  if (changes.length === 0) console.log('  (no field changes — entries are identical)');
  else changes.forEach(function(c) { console.log(c); });
  console.log('');
  console.log('Would delete: ' + sourceKey);
  console.log('Would leave: ' + Object.keys(containers[source.file]).length + ' entries in ' + source.file);
  process.exit(0);
}

// Write the merged file
atomicWrite(filePaths[source.file], rawData[source.file]);

console.log('Merged ' + sourceKey + ' INTO ' + targetKey + ' (' + source.file + ')');
console.log('');
if (changes.length > 0) {
  console.log('Changes:');
  changes.forEach(function(c) { console.log(c); });
  console.log('');
}
console.log('Deleted: ' + sourceKey);
console.log('Remaining count: ' + Object.keys(containers[source.file]).length);
