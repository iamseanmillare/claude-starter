const fs = require('fs');
const path = require('path');

const rinneganDir = path.join(require('os').homedir(), '.claude', 'rinnegan');

let ontology = { _meta: {}, concepts: {} };
let patterns = { _meta: {}, patterns: {} };
let references = { _meta: {}, references: {} };
let solutions = { _meta: {}, solutions: {} };

try { ontology = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'ontology.json'), 'utf8')); } catch (e) {}
try { patterns = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'patterns.json'), 'utf8')); } catch (e) {}
try { references = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'references.json'), 'utf8')); } catch (e) {}
try { solutions = JSON.parse(fs.readFileSync(path.join(rinneganDir, 'solutions.json'), 'utf8')); } catch (e) {}

const concepts = Object.values(ontology.concepts || {});
const pats = Object.values(patterns.patterns || {});
const refs = Object.values(references.references || {});
const sols = Object.values(solutions.solutions || {});

// Totals
console.log('=== Rinnegan Stats ===');
console.log('Concepts: ' + concepts.length);
console.log('Patterns: ' + pats.length);
console.log('References: ' + refs.length);
console.log('Solutions: ' + sols.length);
console.log('Total: ' + (concepts.length + pats.length + refs.length + sols.length));
console.log('');

// Depth distribution
const depths = {};
for (const c of concepts) {
  const d = c.depth || 'unknown';
  depths[d] = (depths[d] || 0) + 1;
}
console.log('Depth Distribution:');
for (const level of ['mastery', 'fluency', 'understanding', 'awareness']) {
  console.log('  ' + level + ': ' + (depths[level] || 0));
}
console.log('');

// Priority distribution
const conceptPriority = {};
const patternPriority = {};
for (const c of concepts) { const p = 'P' + (c.priority || '?'); conceptPriority[p] = (conceptPriority[p] || 0) + 1; }
for (const p of pats) { const pr = 'P' + (p.priority || '?'); patternPriority[pr] = (patternPriority[pr] || 0) + 1; }
console.log('Priority (concepts): ' + Object.entries(conceptPriority).map(([k,v]) => k + '=' + v).join(', '));
console.log('Priority (patterns): ' + Object.entries(patternPriority).map(([k,v]) => k + '=' + v).join(', '));
console.log('');

// Pattern types
const patTypes = {};
for (const p of pats) { const t = p.type || 'unknown'; patTypes[t] = (patTypes[t] || 0) + 1; }
console.log('Pattern Types: ' + Object.entries(patTypes).map(([k,v]) => k + '=' + v).join(', '));
console.log('');

// Domains covered
const platforms = new Set();
for (const c of concepts) {
  // Only an object keys aliases by platform; a plain list of aliases names none (its keys are 0, 1, 2…)
  if (c.aliases && typeof c.aliases === 'object' && !Array.isArray(c.aliases)) {
    for (const p of Object.keys(c.aliases)) platforms.add(p);
  }
}
console.log('Platforms: ' + Array.from(platforms).join(', '));
console.log('');

// Study next (high priority, low depth)
const studyNext = concepts
  .filter(c => c.priority <= 2 && (c.depth === 'awareness' || c.depth === 'understanding'))
  .sort((a, b) => a.priority - b.priority);
if (studyNext.length > 0) {
  console.log('Study Next:');
  for (const c of studyNext) {
    console.log('  ' + c.name + ' — P' + c.priority + ', depth: ' + c.depth);
  }
  console.log('');
}

// Last updated
const dates = [ontology._meta.updated, patterns._meta.updated, references._meta.updated, solutions._meta.updated].filter(Boolean);
if (dates.length) console.log('Last Updated: ' + dates.sort().reverse()[0]);
