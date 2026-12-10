#!/usr/bin/env node
/**
 * classify.js - Rinnegan project tagging
 *
 * Post-save tool that suggests and applies context tags (project scoping).
 *
 * Usage:
 *   node classify.js <key> <file>            - tag an entry
 *   node classify.js --suggest <key> <file>  - suggest only, don't write
 *   node classify.js --audit                 - show entries missing context tags
 *   node classify.js --batch-auto            - tag every untagged entry
 *   node classify.js --batch-auto --dry-run  - preview batch changes
 */

const fs = require('fs');
const path = require('path');
const atomicWrite = require('./shared/atomic-write');

const rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
const files = {
  ontology: path.join(rinneganDir, 'ontology.json'),
  patterns: path.join(rinneganDir, 'patterns.json'),
  references: path.join(rinneganDir, 'references.json')
};

// -- Load data ----------------------------------------------------------------
function loadAll() {
  var o = JSON.parse(fs.readFileSync(files.ontology, 'utf8'));
  var p = JSON.parse(fs.readFileSync(files.patterns, 'utf8'));
  var r = JSON.parse(fs.readFileSync(files.references, 'utf8'));
  var proj = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'projects.json'), 'utf8'));
  return {
    ontology: o, patterns: p, references: r, projects: proj,
    concepts: o.concepts || {}, pats: p.patterns || {}, refs: r.references || {}
  };
}

// -- Text extraction for matching ---------------------------------------------
function getSearchableText(entry) {
  var parts = [
    entry.name || '',
    entry.definition || '',
    entry.description || ''
  ];
  if (entry.aliases) {
    for (var domain in entry.aliases) {
      parts = parts.concat(entry.aliases[domain]);
    }
  }
  if (entry.tags) parts = parts.concat(entry.tags);
  if (entry.trigger) parts = parts.concat([].concat(entry.trigger));
  if (entry.steps) parts = parts.concat(entry.steps);
  if (entry.takeaways) parts = parts.concat(entry.takeaways);
  if (entry.anti_pattern) parts.push(entry.anti_pattern);
  return parts.join(' ').toLowerCase();
}

// -- Suggest context tags -----------------------------------------------------
// A tag is suggested when the entry's text names one of a project's folder patterns.
function suggestContext(entry) {
  var suggestions = new Set(entry.context || []);
  var projs = allData.projects.projects || {};
  var entryText = getSearchableText(entry);
  for (var projName in projs) {
    var patterns = projs[projName].patterns || [];
    for (var i = 0; i < patterns.length; i++) {
      if (entryText.includes(patterns[i].replace(/[\\/]/g, '').toLowerCase())) {
        suggestions.add(projName);
      }
    }
  }
  return Array.from(suggestions);
}

// A retired entry (resolved/archived) is hidden from recall and lookup.js, so tagging it is
// noise. A session reference is tagged by tag-digest.js from the digest's own project fields.
function isRetired(e) { return e.status === 'resolved' || e.status === 'archived'; }
function isSession(e) { return e.type === 'session'; }

// -- Audit --------------------------------------------------------------------
function audit() {
  var issues = [];
  var pools = [
    { data: allData.concepts, name: 'ontology' },
    { data: allData.pats, name: 'patterns' },
    { data: allData.refs, name: 'references' }
  ];
  for (var pi = 0; pi < pools.length; pi++) {
    for (var k in pools[pi].data) {
      var e = pools[pi].data[k];
      if (!e.context || e.context.length === 0) issues.push({ key: k, file: pools[pi].name, issue: 'no context tags' });
    }
  }
  return issues;
}

// -- Write back ---------------------------------------------------------------
function writeBack() {
  atomicWrite(files.ontology, allData.ontology);
  atomicWrite(files.patterns, allData.patterns);
  atomicWrite(files.references, allData.references);
}

// -- CLI ----------------------------------------------------------------------
var cliArgs = process.argv.slice(2);
var allData = loadAll();
var dataMap = { ontology: allData.concepts, patterns: allData.pats, references: allData.refs };

if (cliArgs[0] === '--audit') {
  var issues = audit();
  if (issues.length === 0) {
    console.log('All entries have context tags.');
  } else {
    console.log(issues.length + ' issues found:');
    for (var ai = 0; ai < issues.length; ai++) {
      console.log('  [' + issues[ai].file + '] ' + issues[ai].key + ': ' + issues[ai].issue);
    }
  }
  process.exit(0);
}

if (cliArgs[0] === '--batch-auto') {
  var baDryRun = cliArgs.includes('--dry-run');
  var noContext = audit();
  var totalTagged = 0;

  for (var ni = 0; ni < noContext.length; ni++) {
    var item = noContext[ni];
    var entry = dataMap[item.file][item.key];
    if (isRetired(entry) || isSession(entry)) continue;
    var ctxSuggestions = suggestContext(entry);
    if (!ctxSuggestions.length) continue;
    if (!baDryRun) entry.context = ctxSuggestions;
    totalTagged++;
    console.log('  ' + item.key + ': +ctx(' + ctxSuggestions.join(',') + ')');
  }

  console.log('');
  console.log((baDryRun ? '[dry-run] ' : '') + 'Processed ' + noContext.length + ' untagged entries: ' + totalTagged + ' context tags added');
  if (totalTagged && !baDryRun) {
    writeBack();
    console.log('Written.');
  }
  process.exit(0);
}

// Single entry classification
var suggestOnly = false;
if (cliArgs[0] === '--suggest') {
  suggestOnly = true;
  cliArgs.shift();
}

var targetKey = cliArgs[0];
var targetFile = cliArgs[1];

if (!targetKey || !targetFile) {
  console.log('Usage:');
  console.log('  node classify.js <key> <file>            - tag an entry');
  console.log('  node classify.js --suggest <key> <file>  - suggest only');
  console.log('  node classify.js --audit                 - find entries missing context tags');
  console.log('  node classify.js --batch-auto            - tag every untagged entry');
  console.log('  node classify.js --batch-auto --dry-run  - preview batch changes');
  console.log('');
  console.log('  <file>: ontology | patterns | references');
  process.exit(1);
}

var entry = (dataMap[targetFile] || {})[targetKey];
if (!entry) {
  console.error('Entry not found: ' + targetKey + ' in ' + targetFile);
  process.exit(1);
}

var ctxSuggestions = suggestContext(entry);
var ctxNew = ctxSuggestions.filter(function(c) { return !(entry.context || []).includes(c); });

console.log('=== Classification: ' + targetKey + ' (' + targetFile + ') ===');
console.log('');

if (!ctxNew.length) {
  console.log('Context: OK (' + (entry.context || []).join(', ') + ')');
} else if (suggestOnly) {
  console.log('Context suggestions: +' + ctxNew.join(', +'));
  console.log('  (current: ' + (entry.context || []).join(', ') + ')');
} else {
  entry.context = ctxSuggestions;
  writeBack();
  console.log('Applied context: ' + ctxSuggestions.join(', '));
  console.log('Written.');
}
