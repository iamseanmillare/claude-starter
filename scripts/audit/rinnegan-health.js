const fs = require('fs');
const path = require('path');
const dir = path.join(require('os').homedir(), '.claude', 'rinnegan');

const cmd = process.argv[2] || 'all';

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); }
  catch(e) { return null; }
}

const ontology = readJSON('ontology.json');
const patterns = readJSON('patterns.json');
const references = readJSON('references.json');

if (!ontology || !patterns || !references) {
  console.log(JSON.stringify({ error: 'Cannot read rinnegan JSON files' }));
  process.exit(1);
}

const concepts = Object.entries(ontology.concepts || {});
const pats = Object.entries(patterns.patterns || {});
const refs = Object.entries(references.references || {});

const report = {};

// --- 3g: Quality Review Candidates ---
if (cmd === 'all' || cmd === 'quality') {
  const thirtyDaysAgo = new Date(new Date() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const zeroHits = [];

  // Patterns: zero hits + older than 30 days = never recalled, not new
  pats.forEach(([k, e]) => {
    if (e.status === 'archived' || e.status === 'resolved') return;
    if ((!e._hits || e._hits === 0) && e.added && e.added < thirtyDaysAgo) {
      zeroHits.push({ key: k, name: e.name || k, type: 'pattern', added: e.added });
    }
  });

  // Concepts: check hits (skip profile/entity types)
  concepts.forEach(([k, e]) => {
    if (e.type === 'profile' || e.type === 'entity') return;
    if ((!e._hits || e._hits === 0) && e.added && e.added < thirtyDaysAgo) {
      zeroHits.push({ key: k, name: e.name || k, type: 'concept', added: e.added });
    }
  });

  // Muted triggers: reactive.js skips any single-word trigger under 10 chars, so an
  // entry whose triggers are ALL short single words is filed but never auto-recalls.
  // Auto-capture wrote unigram-only triggers until the 2026-08-09 bigram fix; entries
  // created before it stay muted. Still reachable via lookup.js, which has no such rule.
  const isDeadTrigger = (t) => {
    const s = String(t).trim();
    return s.split(/\s+/).length === 1 && s.length < 10;
  };
  const muted = [];
  let partiallyMuted = 0;
  pats.forEach(([k, e]) => {
    if (e.status === 'archived' || e.status === 'resolved') return;
    const trigs = [].concat(e.trigger || []).filter(Boolean);
    if (!trigs.length) return;
    const live = trigs.filter((t) => !isDeadTrigger(t));
    if (live.length === 0) muted.push({ key: k, name: e.name || k, hits: e._hits || 0 });
    else if (live.length < trigs.length) partiallyMuted++;
  });

  report.quality = {
    zero_hits: zeroHits,
    muted_triggers: {
      fully_muted: muted.length,
      partially_muted: partiallyMuted,
      entries: muted.sort((a, b) => b.hits - a.hits).slice(0, 10)
    }
  };
}

// --- 3j: Solutions Freshness ---
// Reads the error->fix solutions DB freshness. Uses the correct _last_hit field
// (underscore): a prior hand-rolled audit query read `last_hit` and mis-reported the
// whole DB as cold. Keep this scripted so the field name can't drift again.
if (cmd === 'all' || cmd === 'solutions') {
  const sols = readJSON('solutions.json');
  if (!sols) {
    report.solutions = { error: 'Cannot read solutions.json' };
  } else {
    const sEntries = Object.entries(sols.solutions || {});
    const now = Date.now();
    const freshWithin = (lh, days) => lh ? (now - new Date(lh).getTime()) < days * 86400000 : false;
    let hits7 = 0, hits30 = 0, never = 0, stale30 = 0;
    sEntries.forEach(([, e]) => {
      const lh = e._last_hit || null;
      if (freshWithin(lh, 7)) hits7++;
      if (freshWithin(lh, 30)) hits30++;
      if (!lh) { never++; stale30++; }
      else if (!freshWithin(lh, 30)) stale30++;
    });
    report.solutions = {
      count: sEntries.length,
      hits_7d: hits7,
      hits_30d: hits30,
      never_hit: never,
      stale_30d: stale30
    };
  }
}

console.log(JSON.stringify(report, null, 2));
