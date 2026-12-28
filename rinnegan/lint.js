#!/usr/bin/env node
/**
 * lint.js - Rinnegan health check
 *
 * Health check for damage that breaks recall: stray top-level keys, field shape, unknown
 * project tags. Age, shared triggers and error-cache usage are not damage and are not checked.
 * Read-only unless --fix, which SessionStart passes and which rewrites data files.
 *
 * Usage:
 *   node lint.js             - full report
 *   node lint.js --quiet     - problems only (for SessionStart hook)
 *   node lint.js --json      - machine-readable output
 *   node lint.js --fix       - auto-fix: move stray top-level entries into their container,
 *                              normalise a string context to an array
 */

const fs = require('fs');
const path = require('path');
const atomicWrite = require('./shared/atomic-write');

const quiet = process.argv.includes('--quiet');
const jsonMode = process.argv.includes('--json');
const fixMode = process.argv.includes('--fix');

const rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');
const cacheDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan');

// -- Load data ---------------------------------------------------------------
let ontology, patterns, references;
try {
  ontology = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'ontology.json'), 'utf8'));
  patterns = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'patterns.json'), 'utf8'));
  references = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'references.json'), 'utf8'));
} catch (e) {
  console.error('[rinnegan-lint] Failed to load data files: ' + e.message);
  process.exit(1);
}

const issues = [];

// -- 0. Stray top-level keys --------------------------------------------------
// Every script reads only the nested container, so an entry written at the top level
// (`patterns.foo` instead of `patterns.patterns.foo`) is valid JSON and invisible: no
// lookup finds it, no recall surfaces it, and the write still reports success. The rule
// lived only in prose after 14 stranded patterns were migrated by hand, so nothing
// refused the next one. Runs before the key sets below so a moved entry is checked by
// every later pass in the same run. --fix moves only an entry-shaped object whose key
// the container does not already have; anything else stays put as an error, because
// moving it could overwrite an entry or plant a non-entry among them.
const CONTAINERS = { ontology: 'concepts', patterns: 'patterns', references: 'references', solutions: 'solutions' };
const dataRoots = { ontology: ontology, patterns: patterns, references: references };
try {
  dataRoots.solutions = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'solutions.json'), 'utf8'));
} catch (e) {}
var strayFixed = {};
for (var tFile in dataRoots) {
  var tRoot = dataRoots[tFile];
  var tName = CONTAINERS[tFile];
  var tBox = tRoot[tName];
  var hasBox = tBox && typeof tBox === 'object' && !Array.isArray(tBox);
  for (var tKey of Object.keys(tRoot)) {
    if (tKey === '_meta' || tKey === tName) continue;
    var tVal = tRoot[tKey];
    var why = !hasBox ? 'the file has no "' + tName + '" container'
      : tKey.charAt(0) === '_' ? 'an underscored key is metadata, not an entry'
      : !tVal || typeof tVal !== 'object' || Array.isArray(tVal) ? 'its value is not an entry object'
      : Object.prototype.hasOwnProperty.call(tBox, tKey) ? 'the container already has an entry with this key'
      : null;
    if (fixMode && !why) {
      tBox[tKey] = tVal;
      delete tRoot[tKey];
      strayFixed[tFile] = true;
      issues.push({ type: 'stray_top_level_key', severity: 'info', file: tFile, key: tKey,
        message: '"' + tKey + '" was at the top level of ' + tFile + '.json, moved into ' + tName });
    } else {
      issues.push({ type: 'stray_top_level_key', severity: 'error', file: tFile, key: tKey,
        message: '"' + tKey + '" sits at the top level of ' + tFile + '.json, where nothing reads it' +
          (why ? ' (not moved: ' + why + ')' : ' — run lint.js --fix to move it into ' + tName) });
    }
  }
}
for (var tf in strayFixed) {
  try {
    atomicWrite(path.join(rinneganDir, tf + '.json'), dataRoots[tf]);
  } catch (e) {}
}

const concepts = ontology.concepts || {};
const pats = patterns.patterns || {};
const refs = references.references || {};

const conceptKeys = new Set(Object.keys(concepts));
const patternKeys = new Set(Object.keys(pats));
const referenceKeys = new Set(Object.keys(refs));

// -- 9b. Field shape: context must be an array ------------------------------
// context is documented as a string array, and every consumer assumes it. A
// hand-written entry can arrive holding a bare string, which is invisible until
// something iterates it: on 2026-09-03 three entries held strings and
// classify.js:114 threw on .forEach, killing --batch-auto. That step runs under
// >/dev/null 2>&1 in rinnegan-session.sh, so the only trace was the statusline
// dropping to Systems WARN 14/15. classify.js now normalises the shape, but that
// fixes one call site rather than the data, so the corruption is caught here
// where it is visible in the health score and repairable with --fix.
const shapeRoots = { ontology: concepts, patterns: pats, references: refs };
var shapeFixed = {};
for (var sFile in shapeRoots) {
  var sRoot = shapeRoots[sFile];
  for (var sKey in sRoot) {
    var sCtx = sRoot[sKey].context;
    if (sCtx === undefined || Array.isArray(sCtx)) continue;
    if (fixMode && typeof sCtx === 'string') {
      // Split on the first space: the real tag, then anything wrongly appended.
      var sm = sCtx.match(/^(\S+)\s*([\s\S]*)$/);
      sRoot[sKey].context = sm ? [sm[1]] : [String(sCtx)];
      var spill = sm && sm[2] ? sm[2].trim() : '';
      if (spill && sRoot[sKey].description && sRoot[sKey].description.indexOf(spill) === -1) {
        sRoot[sKey].description = sRoot[sKey].description.replace(/\s*$/, '') + ' Provenance: ' + spill;
      }
      shapeFixed[sFile] = true;
      issues.push({ type: 'bad_field_shape', severity: 'info', file: sFile, key: sKey,
        message: 'context was a ' + typeof sCtx + ', normalised to an array' + (spill ? ' (spill moved to description)' : '') });
    } else {
      issues.push({ type: 'bad_field_shape', severity: 'error', file: sFile, key: sKey,
        message: 'context is a ' + typeof sCtx + ', must be a string array — run lint.js --fix' });
    }
  }
}
for (var sf in shapeFixed) {
  var sPath = path.join(rinneganDir, sf + '.json');
  try {
    var sData = JSON.parse(fs.readFileSync(sPath, 'utf8'));
    sData[sf === 'ontology' ? 'concepts' : sf] = shapeRoots[sf];
    atomicWrite(sPath, sData);
  } catch (e) {}
}

// -- 9c. Unknown project tags -------------------------------------------------
// reactive.js evalEntry() matches context tags against the cwd project's name and folder
// patterns (shared/detect-project.js withAliases) plus the wildcards general/all.
// Any other tag never matches, so an entry carrying only such tags is ranked as
// another project's everywhere. Retired entries are skipped: recall never shows them.
// No --fix: which project a stray tag meant is a guess. Skipped when projects.json
// cannot be read, because then every tag would look unknown.
try {
  const projs = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'projects.json'), 'utf8')).projects || {};
  const knownTags = new Set(['general', 'all']);
  for (const [pName, pVal] of Object.entries(projs)) {
    knownTags.add(pName.toLowerCase());
    for (const ptn of (pVal.patterns || [])) knownTags.add(ptn.replace(/^[/\\]+/, '').toLowerCase());
  }
  for (const [uFile, uRoot] of Object.entries(shapeRoots)) {
    for (const [uKey, e] of Object.entries(uRoot)) {
      if (e.status === 'archived' || e.status === 'resolved' || !Array.isArray(e.context)) continue;
      const unknown = e.context.filter(function(t) { return typeof t !== 'string' || !knownTags.has(t.toLowerCase()); });
      if (unknown.length === 0) continue;
      issues.push({ type: 'unknown_context_tag', severity: 'warn', file: uFile, key: uKey,
        message: '"' + (e.name || uKey) + '" has context tag(s) no project matches: ' + unknown.join(', ') +
          (unknown.length === e.context.length ? ' (no valid tag, so recall ranks it as another project everywhere)' : '') });
    }
  }
} catch (e) {}

// -- Score --------------------------------------------------------------------
const errors = issues.filter(function(i) { return i.severity === 'error'; }).length;
const warns = issues.filter(function(i) { return i.severity === 'warn'; }).length;
const infos = issues.filter(function(i) { return i.severity === 'info'; }).length;
const total = conceptKeys.size + patternKeys.size + referenceKeys.size;
var infoWeight = Math.min(1, 100 / Math.max(total, 1)) * 0.25;
const score = Math.max(0, Math.round(100 - (errors * 5) - (warns * 2) - (infos * infoWeight)));

// -- Stamp each issue ---------------------------------------------------------
const ts = new Date().toISOString();
for (const issue of issues) { issue.timestamp = ts; }

// -- Output -------------------------------------------------------------------
const report = {
  totals: { concepts: conceptKeys.size, patterns: patternKeys.size, references: referenceKeys.size },
  score: score,
  counts: { errors: errors, warnings: warns, info: infos },
  issues: issues
};

if (jsonMode) {
  console.log(JSON.stringify(report, null, 2));
} else if (quiet) {
  var parts = [];
  if (errors) parts.push(errors + ' errors');
  if (warns) parts.push(warns + ' warnings');
  if (infos) parts.push(infos + ' info');
  var summary = parts.length ? parts.join(', ') : 'clean';
  console.log('[rinnegan-lint] ' + total + ' entries | Score: ' + score + '/100 | ' + summary);
  for (var ii = 0; ii < issues.length; ii++) {
    if (issues[ii].severity === 'info') continue;
    var icon = issues[ii].severity === 'error' ? 'x' : '!';
    console.log('  ' + icon + ' ' + issues[ii].message);
  }
} else {
  console.log('Rinnegan Health Check (' + conceptKeys.size + ' concepts, ' + patternKeys.size + ' patterns, ' + referenceKeys.size + ' references)');
  console.log('Score: ' + score + '/100');
  console.log('');

  var byType = {};
  for (var i = 0; i < issues.length; i++) {
    if (!byType[issues[i].type]) byType[issues[i].type] = [];
    byType[issues[i].type].push(issues[i]);
  }

  var typeOrder = [
    ['stray_top_level_key', 'Stray top-level keys'],
    ['bad_field_shape', 'Bad field shape'],
    ['unknown_context_tag', 'Unknown project tags']
  ];

  for (var t = 0; t < typeOrder.length; t++) {
    var type = typeOrder[t][0];
    var label = typeOrder[t][1];
    var group = byType[type];
    if (!group || group.length === 0) {
      console.log('  + ' + label + ': none');
    } else {
      var gIcon = group[0].severity === 'error' ? 'x' : group[0].severity === 'warn' ? '!' : 'o';
      console.log('  ' + gIcon + ' ' + label + ': ' + group.length);
      for (var g = 0; g < group.length; g++) {
        console.log('    - ' + group[g].message);
      }
    }
  }
}

// -- Cache result -------------------------------------------------------------
try {
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'lint.json'), JSON.stringify(report, null, 2));
} catch (e) {}
