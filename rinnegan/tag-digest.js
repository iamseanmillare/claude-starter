#!/usr/bin/env node
/**
 * tag-digest.js — Tag a session digest as a rinnegan reference entry
 *
 * Selective tagging: only tags digests that meet quality thresholds.
 * Tagged sessions become discoverable via lookup.js and reactive recall.
 *
 * Usage:
 *   node tag-digest.js <digest-path>           — tag a specific digest file
 *   node tag-digest.js --session <session_id>   — find and tag by session ID
 *   node tag-digest.js --auto                   — tag the most recent untagged digest
 *
 * Module: require('./tag-digest')(digestObj) → { tagged: bool, key: string|null, reason: string }
 */

var fs = require('fs');
var path = require('path');
var atomicWrite = require('./shared/atomic-write');
var runtimeMeta = require('./runtime-meta');

var home = require('os').homedir();
var rinneganDir = path.join(home, '.claude', 'rinnegan');
var refsFile = path.join(rinneganDir, 'references.json');
var digestsDir = path.join(rinneganDir, 'digests');

var QUALITY_THRESHOLDS = {
  manualMinDecisions: 0,
  autoMinDecisions: 2,
  autoMinTurns: 10
};

// 'skill' (/digest) and 'replay' (older files from the retired replay skill) are both model-authored from
// live session context, so they share the manual thresholds. Only 'auto'
// (digest.js's regex compression of the journal) gets the stricter turn gate.
// Keying this off source === 'skill' alone silently dropped every replay-skill digest
// under 10 turns, however many decisions it carried.
var MANUAL_SOURCES = ['skill', 'replay'];

function shouldTag(digest) {
  if (MANUAL_SOURCES.indexOf(digest.source) !== -1) {
    if (digest.duration_turns >= 5 || (digest.decisions && digest.decisions.length >= QUALITY_THRESHOLDS.manualMinDecisions)) {
      return { tag: true, reason: 'manual digest' };
    }
    return { tag: false, reason: 'manual digest too short (< 5 turns, 0 decisions)' };
  }

  var dominated = (digest.decisions && digest.decisions.length >= QUALITY_THRESHOLDS.autoMinDecisions);
  var longEnough = (digest.duration_turns || 0) >= QUALITY_THRESHOLDS.autoMinTurns;

  if (dominated && longEnough) return { tag: true, reason: 'auto digest with decisions' };
  return { tag: false, reason: 'auto digest below quality threshold' };
}

// `file` is the digest's path when the caller has it. The source must name that file: a session
// that runs past midnight keeps its first day's file name on a /digest re-run while `date` moves
// on, so a path rebuilt from `date` points at nothing.
function sourceFor(digest, file) {
  if (!file) return '~/.claude/rinnegan/digests/' + digest.date + '_' + digest.session_id + '.json';
  var rel = path.relative(home, path.resolve(file));
  return rel.startsWith('..') || path.isAbsolute(rel) ? path.resolve(file).replace(/\\/g, '/') : '~/' + rel.replace(/\\/g, '/');
}

function tagDigest(digest, file) {
  var check = shouldTag(digest);
  if (!check.tag) return { tagged: false, key: null, reason: check.reason };

  var refs = { _meta: { version: '1.0', updated: '' }, references: {} };
  try { refs = JSON.parse(fs.readFileSync(refsFile, 'utf8')); } catch (e) {}

  var key = 'session_' + (digest.session_id || 'unknown');

  var topics = digest.topics || [];
  var rt = runtimeMeta.fromDigest(digest);
  var modelTags = [
    'agent:' + rt.agent,
    'model:' + rt.model,
    'provider:' + rt.model_provider,
    'model_family:' + rt.model_family,
    'reasoning:' + rt.reasoning_effort,
    'cli:' + rt.cli,
    'cli_version:' + rt.cli_version
  ].filter(function(tag) { return !/:unknown$/.test(tag); });

  var existing = refs.references[key] || {};
  var entry = {
    name: digest.headline || 'Session ' + digest.date,
    type: 'session',
    description: (digest.duration_turns || '?') + ' turns, ' + (digest.duration_minutes || '?') + ' min. ' + (digest.digest || '').substring(0, 200),
    source: sourceFor(digest, file),
    takeaways: digest.decisions || [], // all of them: recall picks the ones a prompt is about
    applicable_to: (digest.files_touched || []).slice(0, 5),
    conditions: [],
    limitations: [],
    status: existing.status || 'active',
    found_via: digest.source === 'skill' ? '/digest' : (digest.source === 'replay' ? '/replay --digest' : 'auto-digest'),
    added: existing.added || digest.date || new Date().toISOString().split('T')[0],
    modified: digest.date || new Date().toISOString().split('T')[0],
    tags: topics.slice(0, 10).concat(modelTags).filter(function(v, i, a) { return a.indexOf(v) === i; }),
    context: [].concat(digest.project ? [digest.project] : [], digest.secondary_projects || []),
    _hits: existing._hits || 0,
    _last_hit: existing._last_hit || null,
    _session_meta: {
      turns: digest.duration_turns || 0,
      minutes: digest.duration_minutes || 0,
      agent: rt.agent,
      model: rt.model,
      model_provider: rt.model_provider,
      model_family: rt.model_family,
      reasoning_effort: rt.reasoning_effort,
      cli: rt.cli,
      cli_version: rt.cli_version,
      corrections: digest.correction_count || 0
    }
  };

  if (digest.project_context) {
    entry._project_context = digest.project_context;
    var pc = digest.project_context;
    var extraTags = [];
    if (pc.stack) {
      for (var si = 0; si < pc.stack.length; si++) {
        var tool = pc.stack[si].split(/\s*[—–-]\s*/)[0].trim().toLowerCase();
        if (tool) extraTags.push(tool);
      }
    }
    if (pc.people) {
      for (var pName in pc.people) {
        extraTags.push(pName.toLowerCase());
      }
    }
    entry.tags = entry.tags.concat(extraTags).filter(function(v, i, a) { return a.indexOf(v) === i; });
  }

  var isUpdate = !!refs.references[key];
  refs.references[key] = entry;

  // Update meta
  refs._meta.updated = new Date().toISOString().split('T')[0];

  atomicWrite(refsFile, refs);

  return {
    tagged: true,
    key: key,
    reason: check.reason,
    isUpdate: isUpdate
  };
}

module.exports = tagDigest;
// shouldTag() is the single definition of "is this digest substantial enough to
// feed the knowledge base". Nothing outside this file calls it: the caller it was
// exported for, digest.js, does not exist. Keep the export only while a second consumer is
// intended — an export with no caller reads as a contract that is being honoured.
module.exports.shouldTag = shouldTag;

function retagExisting() {
  var files = [];
  try {
    files = fs.readdirSync(digestsDir).filter(function(f) { return f.endsWith('.json'); }).sort();
  } catch (e) {
    return { total: 0, tagged: 0, skipped: 0, failed: 0, failures: [] };
  }

  var result = { total: files.length, tagged: 0, skipped: 0, failed: 0, failures: [] };
  for (var i = 0; i < files.length; i++) {
    var file = path.join(digestsDir, files[i]);
    try {
      var digest = JSON.parse(fs.readFileSync(file, 'utf8'));
      var tagged = tagDigest(digest, file);
      if (tagged.tagged) result.tagged++;
      else result.skipped++;
    } catch (e) {
      result.failed++;
      result.failures.push({ file: files[i], error: e.message });
    }
  }
  return result;
}

if (require.main === module) {
  var args = process.argv.slice(2);
  var digestPath = null;

  if (args[0] === '--retag-existing') {
    var retag = retagExisting();
    console.log(JSON.stringify(retag, null, 2));
    process.exit(retag.failed > 0 ? 1 : 0);
  } else if (args[0] === '--session') {
    var sid = args[1];
    if (!sid) { console.error('Usage: --session <session_id>'); process.exit(1); }
    try {
      var files = fs.readdirSync(digestsDir).filter(function(f) { return f.includes(sid) && f.endsWith('.json'); });
      if (files.length > 0) digestPath = path.join(digestsDir, files[0]);
    } catch (e) {}
    if (!digestPath) { console.error('No digest found for session: ' + sid); process.exit(1); }
  } else if (args[0] === '--auto') {
    try {
      var refs = JSON.parse(fs.readFileSync(refsFile, 'utf8'));
      var tagged = {};
      for (var rk in refs.references) {
        if (rk.startsWith('session_')) tagged[rk.replace('session_', '')] = true;
      }
      var all = fs.readdirSync(digestsDir).filter(function(f) { return f.endsWith('.json'); }).sort().reverse();
      for (var ai = 0; ai < all.length; ai++) {
        var sid2 = all[ai].replace('.json', '').split('_').slice(1).join('_');
        if (!tagged[sid2]) { digestPath = path.join(digestsDir, all[ai]); break; }
      }
    } catch (e) {}
    if (!digestPath) { console.log('No untagged digests found'); process.exit(0); }
  } else if (args[0]) {
    digestPath = path.resolve(args[0]);
  } else {
    console.error('Usage: node tag-digest.js <path> | --session <id> | --auto | --retag-existing');
    process.exit(1);
  }

  try {
    var digest = JSON.parse(fs.readFileSync(digestPath, 'utf8'));
    var result = tagDigest(digest, digestPath);
    if (result.tagged) {
      console.log((result.isUpdate ? 'Updated' : 'Tagged') + ': ' + result.key + ' (' + result.reason + ')');
    } else {
      console.log('Skipped: ' + result.reason);
    }
  } catch (e) {
    console.error('Failed to read digest: ' + e.message);
    process.exit(1);
  }
}
