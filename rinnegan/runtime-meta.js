#!/usr/bin/env node
/**
 * runtime-meta.js - Normalize assistant runtime metadata for Rinnegan sessions.
 *
 * This is intentionally file-based and cheap. It avoids shelling out during
 * prompt journaling, where this can run on every user prompt.
 */

var fs = require('fs');
var path = require('path');
var os = require('os');

var home = os.homedir();
var claudeDir = path.join(home, '.claude');

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

function parseTomlLite(text) {
  var root = {};
  var section = root;
  text.split(/\r?\n/).forEach(function(raw) {
    var line = raw.trim();
    if (!line || line.charAt(0) === '#') return;
    var sec = line.match(/^\[([^\]]+)\]$/);
    if (sec) {
      section = root;
      sec[1].split('.').forEach(function(part) {
        var key = part.replace(/^['"]|['"]$/g, '');
        section[key] = section[key] || {};
        section = section[key];
      });
      return;
    }
    var kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kv) return;
    section[kv[1]] = parseTomlValue(kv[2].trim());
  });
  return root;
}

function parseTomlValue(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.charAt(0) === '[') {
    var out = [];
    var matches = value.matchAll(/"([^"]*)"/g);
    for (var m of matches) out.push(m[1]);
    return out;
  }
  var quoted = value.match(/^"([\s\S]*)"$/);
  return quoted ? quoted[1] : value;
}

function readClaudeSettings() {
  return readJSON(path.join(claudeDir, 'settings.json')) || {};
}

// Live session model, cached by the statusline (captures per-session /model overrides).
// Falls back to settings.json when absent. See hooks/statusline.js.
function readLiveModel() {
  var d = readJSON(path.join(claudeDir, 'cache', 'statusline', 'current-model.json'));
  return d && d.id ? d.id : null;
}

function familyForModel(model) {
  model = String(model || 'unknown');
  var gpt = model.match(/^(gpt-\d+(?:\.\d+)?(?:-[A-Za-z0-9]+)?)/);
  if (gpt) return gpt[1];
  var claudeVersioned = model.match(/^(claude-[a-z]+)-(\d+)-(\d+)/);
  if (claudeVersioned) return claudeVersioned[1] + '-' + claudeVersioned[2] + '.' + claudeVersioned[3];
  var claude = model.match(/^(claude-[a-z]+-\d+)/);
  if (claude) return claude[1];
  var simpleClaude = model.match(/^(claude-[a-z]+)/);
  if (simpleClaude) return simpleClaude[1];
  return model;
}

function ccVersion() {
  try {
    return fs.readFileSync(path.join(claudeDir, 'cache', 'skills', 'session-hook', 'cc-seen-version.txt'), 'utf8').trim() || 'unknown';
  } catch (e) {
    return 'unknown';
  }
}

function current(overrides) {
  overrides = overrides || {};
  var config = readClaudeSettings();
  var model = overrides.model || readLiveModel() || config.model || 'unknown';
  // /effort saves per model under modelSettings[id]; top-level effortLevel is the fallback
  var perModel = config.modelSettings && config.modelSettings[model];
  var reasoning = overrides.reasoning_effort ||
    overrides.effort ||
    config.model_reasoning_effort ||
    (perModel && perModel.effortLevel) ||
    config.effortLevel ||
    'unknown';
  var modelFamily = overrides.model_family || familyForModel(model);

  return {
    agent: 'claude',
    model: model,
    model_provider: overrides.model_provider || overrides.provider || 'anthropic',
    model_family: modelFamily,
    reasoning_effort: reasoning,
    cli: overrides.cli || 'claude-code',
    cli_version: overrides.cli_version || ccVersion()
  };
}

function fromDigest(digest) {
  digest = digest || {};
  return current({
    model: digest.model,
    model_provider: digest.model_provider,
    model_family: digest.model_family,
    reasoning_effort: digest.reasoning_effort,
    cli: digest.cli,
    cli_version: digest.cli_version
  });
}

module.exports = {
  current: current,
  fromDigest: fromDigest,
  familyForModel: familyForModel,
  parseTomlLite: parseTomlLite
};

if (require.main === module) {
  console.log(JSON.stringify(current(), null, 2));
}
