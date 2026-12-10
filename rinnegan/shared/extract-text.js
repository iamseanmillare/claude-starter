/**
 * extract-text.js — single source of truth for turning a rinnegan entry into
 * searchable text, so the embeddings (build-embeddings.js) and the query side
 * (semantic.js) read the same fields. build-index.js uses extractStrings for aliases.
 */

// aliases can be strings, arrays, or nested objects — flatten to a string list
function extractStrings(val) {
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) {
    var result = [];
    for (var i = 0; i < val.length; i++) result = result.concat(extractStrings(val[i]));
    return result;
  }
  if (val && typeof val === 'object') {
    var result = [];
    for (var k of Object.keys(val)) result = result.concat(extractStrings(val[k]));
    return result;
  }
  return [];
}

function extractText(entry) {
  var parts = [];
  if (entry.name) parts.push(entry.name);
  if (entry.definition) parts.push(entry.definition);
  if (entry.description) parts.push(entry.description);
  if (entry.resolution) parts.push(entry.resolution);
  if (entry.anti_pattern) parts.push(entry.anti_pattern);
  if (entry.value) parts.push(entry.value);
  for (const a of extractStrings(entry.aliases || {})) parts.push(a);
  for (const t of [].concat(entry.trigger || [])) parts.push(t);
  for (const s of (entry.steps || [])) parts.push(s);
  for (const t of (entry.tags || [])) parts.push(t);
  for (const t of (entry.takeaways || [])) parts.push(t);
  if (entry.root_cause) parts.push(entry.root_cause);
  if (entry.fix) parts.push(entry.fix);
  for (const t of (entry.tech || [])) parts.push(t);
  if (entry._project_context) {
    var pc = entry._project_context;
    if (pc.stack) parts.push(pc.stack.join(' '));
    if (pc.credentials) parts.push(Object.keys(pc.credentials).join(' ') + ' ' + Object.values(pc.credentials).join(' '));
    if (pc.blockers) parts.push(pc.blockers.join(' '));
    if (pc.decisions) parts.push(pc.decisions.join(' '));
    if (pc.people) parts.push(Object.keys(pc.people).join(' ') + ' ' + Object.values(pc.people).join(' '));
    if (pc.urls) parts.push(Object.keys(pc.urls).join(' ') + ' ' + Object.values(pc.urls).join(' '));
  }
  return parts.join(' ');
}

module.exports = { extractText, extractStrings };
