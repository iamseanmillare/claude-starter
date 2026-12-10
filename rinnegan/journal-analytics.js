#!/usr/bin/env node
/**
 * journal-analytics.js — Stats + search for rinnegan journal
 *
 * Usage:
 *   node journal-analytics.js                    today's stats
 *   node journal-analytics.js --week             this week's stats
 *   node journal-analytics.js --month            this month's stats
 *   node journal-analytics.js --all              all-time stats
 *   node journal-analytics.js --search <term>    search raw prompts
 *   node journal-analytics.js --sessions         list all sessions
 *   node journal-analytics.js --prompting        prompting quality insights
 *   node journal-analytics.js --shown            memory review: entries recall showed most
 *   node journal-analytics.js --review-done      memory review finished: next one due in REVIEW_INTERVAL_DAYS
 */

const fs = require('fs');
const path = require('path');

const journalDir = path.join(require('os').homedir(), '.claude', 'cache', 'rinnegan', 'journal');
// Days from one finished memory review to the next due date; /digest starts the review once it passes (review.js status).
const REVIEW_INTERVAL_DAYS = 7;

const { SHOWN_TOP } = require('./review.js');
const args = process.argv.slice(2);
const flag = args[0] || '--today';

if (flag === '--help' || flag === '-h') {
  console.log(`journal — rinnegan turn logger analytics

Usage:
  journal                        today's stats
  journal --week                 this week's stats
  journal --month                this month's stats
  journal --all                  all-time stats
  journal --sessions             list all sessions
  journal --search <term>        search raw prompts
  journal --prompting            prompting quality insights
  journal --shown                memory review: entries recall showed most
  journal --review-done          memory review finished: next one due in ${REVIEW_INTERVAL_DAYS} days
  journal --help                 this help`);
  process.exit(0);
}

if (!fs.existsSync(journalDir)) {
  console.log('No journal data yet.');
  process.exit(0);
}

// Load all journal files
function loadEntries(filter) {
  const files = fs.readdirSync(journalDir).filter(f => f.endsWith('.jsonl')).sort();
  const entries = [];

  for (const file of files) {
    const date = file.slice(0, 10);
    if (filter && !filter(date, file)) continue;

    const lines = fs.readFileSync(path.join(journalDir, file), 'utf8').trim().split('\n');
    for (const line of lines) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        entry._file = file;
        entry._session = file.replace('.jsonl', '').slice(11); // after date_
        entries.push(entry);
      } catch (e) {}
    }
  }
  return entries;
}

function dateFilter(range) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);

  if (range === 'today') return (date) => date === today;
  if (range === 'week') {
    const weekAgo = new Date(now - 7 * 86400000).toISOString().slice(0, 10);
    return (date) => date >= weekAgo;
  }
  if (range === 'month') {
    const monthAgo = new Date(now - 30 * 86400000).toISOString().slice(0, 10);
    return (date) => date >= monthAgo;
  }
  return () => true; // all
}

function showStats(entries, label) {
  if (!entries.length) {
    console.log(`No journal entries for ${label}.`);
    return;
  }

  const sessions = new Set(entries.map(e => e._file));
  const totalWords = entries.reduce((s, e) => s + (e.meta?.word_count || 0), 0);
  const totalChars = entries.reduce((s, e) => s + (e.meta?.char_count || 0), 0);
  const questions = entries.filter(e => e.meta?.has_question).length;
  const corrections = entries.filter(e => e.meta?.has_correction).length;

  // Topic frequency
  const topicCounts = {};
  for (const e of entries) {
    for (const t of (e.meta?.topics || [])) {
      topicCounts[t] = (topicCounts[t] || 0) + 1;
    }
  }
  const topTopics = Object.entries(topicCounts).sort((a, b) => b[1] - a[1]).slice(0, 10);

  // Word count distribution
  const wordCounts = entries.map(e => e.meta?.word_count || 0);
  const avgWords = Math.round(totalWords / entries.length);
  const minWords = Math.min(...wordCounts);
  const maxWords = Math.max(...wordCounts);

  // Prompts with files
  const withFiles = entries.filter(e => (e.meta?.files_mentioned || []).length > 0).length;

  console.log(`\n📊 Journal Stats — ${label}`);
  console.log('─'.repeat(40));
  console.log(`Sessions:     ${sessions.size}`);
  console.log(`Total turns:  ${entries.length}`);
  console.log(`Questions:    ${questions} (${pct(questions, entries.length)})`);
  console.log(`Corrections:  ${corrections} (${pct(corrections, entries.length)})`);
  console.log(`With files:   ${withFiles} (${pct(withFiles, entries.length)})`);
  console.log();
  console.log(`Avg words/prompt: ${avgWords}`);
  console.log(`Range:            ${minWords} — ${maxWords}`);
  console.log(`Total words:      ${totalWords.toLocaleString()}`);
  console.log(`Total chars:      ${totalChars.toLocaleString()}`);

  if (topTopics.length) {
    console.log();
    console.log('Top topics:');
    for (const [topic, count] of topTopics) {
      console.log(`  ${topic}: ${count}`);
    }
  }

  if (corrections > 0) {
    console.log();
    console.log(`⚠ Correction rate: ${pct(corrections, entries.length)} — lower is better`);
  }
}

function pct(n, total) {
  return total ? Math.round((n / total) * 100) + '%' : '0%';
}

function searchEntries(term) {
  const entries = loadEntries();
  const lower = term.toLowerCase();
  const matches = entries.filter(e => e.raw && e.raw.toLowerCase().includes(lower));

  if (!matches.length) {
    console.log(`No matches for "${term}".`);
    return;
  }

  console.log(`\n🔍 ${matches.length} matches for "${term}":`);
  console.log('─'.repeat(40));
  for (const e of matches) {
    const date = e.ts ? e.ts.slice(0, 10) : 'unknown';
    const preview = e.raw.length > 100 ? e.raw.slice(0, 100) + '...' : e.raw;
    console.log(`  [${date} T${e.turn}] ${preview}`);
  }
}

function listSessions() {
  const files = fs.readdirSync(journalDir).filter(f => f.endsWith('.jsonl')).sort().reverse();

  if (!files.length) {
    console.log('No sessions recorded.');
    return;
  }

  console.log('\n📅 Sessions:');
  console.log('─'.repeat(50));
  for (const file of files) {
    const lines = fs.readFileSync(path.join(journalDir, file), 'utf8').trim().split('\n').filter(l => l);
    const date = file.slice(0, 10);
    const sessionId = file.replace('.jsonl', '').slice(11);
    const turns = lines.length;

    // Get topics from all entries
    const topics = new Set();
    let corrections = 0;
    for (const line of lines) {
      try {
        const e = JSON.parse(line);
        for (const t of (e.meta?.topics || [])) topics.add(t);
        if (e.meta?.has_correction) corrections++;
      } catch (e) {}
    }

    const topicStr = [...topics].slice(0, 5).join(', ') || 'no topics';
    console.log(`  ${date} [${sessionId}] — ${turns} turns, ${corrections} corrections`);
    console.log(`    topics: ${topicStr}`);
  }
}

function promptingInsights() {
  const entries = loadEntries();
  if (entries.length < 10) {
    console.log('Need at least 10 turns for prompting insights.');
    return;
  }

  const withQ = entries.filter(e => e.meta?.has_question);
  const withoutQ = entries.filter(e => !e.meta?.has_question);
  const withFiles = entries.filter(e => (e.meta?.files_mentioned || []).length > 0);
  const withoutFiles = entries.filter(e => !(e.meta?.files_mentioned || []).length);
  const corrections = entries.filter(e => e.meta?.has_correction);

  // Short vs long prompts
  const wordCounts = entries.map(e => e.meta?.word_count || 0);
  const median = wordCounts.sort((a, b) => a - b)[Math.floor(wordCounts.length / 2)];
  const short = entries.filter(e => (e.meta?.word_count || 0) < median);
  const long = entries.filter(e => (e.meta?.word_count || 0) >= median);

  const shortCorrections = short.filter(e => e.meta?.has_correction).length;
  const longCorrections = long.filter(e => e.meta?.has_correction).length;

  console.log('\n💡 Prompting Insights');
  console.log('─'.repeat(40));
  console.log(`Total prompts analyzed: ${entries.length}`);
  console.log(`Median prompt length: ${median} words`);
  console.log();
  console.log('Correction rate by prompt length:');
  console.log(`  Short (<${median} words): ${pct(shortCorrections, short.length)} corrections (${short.length} prompts)`);
  console.log(`  Long  (>=${median} words): ${pct(longCorrections, long.length)} corrections (${long.length} prompts)`);
  console.log();
  console.log('Prompt style breakdown:');
  console.log(`  Questions:    ${withQ.length} (${pct(withQ.length, entries.length)})`);
  console.log(`  Instructions: ${withoutQ.length} (${pct(withoutQ.length, entries.length)})`);
  console.log(`  With files:   ${withFiles.length} (${pct(withFiles.length, entries.length)})`);
  console.log();

  if (corrections.length > 0) {
    console.log('Recent corrections:');
    for (const c of corrections.slice(-5)) {
      const preview = c.raw.length > 80 ? c.raw.slice(0, 80) + '...' : c.raw;
      console.log(`  [${c.ts?.slice(0, 10)}] ${preview}`);
    }
  }
}

// The memory review: which entries recall showed most across the journal, and who picked them.
// Frequent entries are where to look for ones that keep showing up without helping; the count says
// shown, never helped, so each is still read before it is archived.
const reviewDueFile = path.join(journalDir, '..', 'memory-review-due.txt');
function shownReport() {
  const entries = loadEntries().filter(e => e.recall);
  if (!entries.length) { console.log('No recall logged yet.'); return; }
  let names = {};
  try { names = JSON.parse(fs.readFileSync(path.join(journalDir, '..', 'graph-index.json'), 'utf8')); } catch (e) {}
  const counts = {}, by = {};
  for (const e of entries) {
    by[e.recall.by] = (by[e.recall.by] || 0) + 1;
    for (const k of e.recall.shown || []) counts[k] = (counts[k] || 0) + 1;
  }
  console.log(`\n🧠 Recall shown — ${entries.length} prompts since ${entries[0].ts.slice(0, 10)}`);
  console.log('─'.repeat(40));
  console.log('Picked by: ' + Object.entries(by).map(([k, n]) => `${k} ${n}`).join(', '));
  console.log('Most shown:');
  for (const [k, n] of Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, SHOWN_TOP)) {
    console.log(`  ${String(n).padStart(3)}  ${k}  ${(names[k] && names[k].name || '').slice(0, 70)}`);
  }
}

// Route
if (flag === '--shown') {
  shownReport();
} else if (flag === '--review-done') {
  const next = new Date(Date.now() + REVIEW_INTERVAL_DAYS * 86400000).toISOString().slice(0, 10);
  fs.writeFileSync(reviewDueFile, next + '\n');
  console.log('Next memory review due ' + next);
} else if (flag === '--search' && args[1]) {
  searchEntries(args.slice(1).join(' '));
} else if (flag === '--sessions') {
  listSessions();
} else if (flag === '--prompting') {
  promptingInsights();
} else {
  const range = flag === '--week' ? 'week' : flag === '--month' ? 'month' : flag === '--all' ? 'all' : 'today';
  const label = range === 'today' ? 'Today' : range === 'week' ? 'This Week' : range === 'month' ? 'This Month' : 'All Time';
  showStats(loadEntries(dateFilter(range)), label);
}
