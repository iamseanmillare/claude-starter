#!/usr/bin/env node
/**
 * client-status.js: the one reader of a client's context/status.md.
 *
 * A folder under CLIENTS_DIR belongs to the client named by its first path segment
 * (~/projects/clients/<client>/...). That client's context/status.md is its task list
 * (~/projects/clients/CLAUDE.md "Client folder"); this file never writes it.
 *
 * status.md is read by its labels: a `## <project>` heading, then bold labels such as
 * `**To do**` with `- ` bullets under them. Bullets under a label in TODO_LABELS are
 * The user's own work; under one starting "Waiting" they are someone else's. Every other
 * label (Parked, Keep in mind) is skipped. A bullet's deadline is `(due YYYY-MM-DD)`;
 * its age is the first `[YYYY-MM-DD](log/...)` link in it.
 *
 * Usage: node client-status.js [cwd]           prints the session-start block for that folder's client
 *                                              (only its project's lines inside a project folder)
 *        node client-status.js --items [cwd]   prints { project, items } for Console's To-Do:
 *                                              every client's lines, each with its project card
 *                                              and `mine` when it belongs in this folder's To-Do
 *        node client-status.js --check <client folder>   prints what a script can count for client-ea:
 *                                              too-long, unlabelled and unexplained-parked bullets, broken log links
 * Module: require('./client-status').clientDir(cwd) / .load(dir, cwd?) / .render(status, today) / .items(status, today) / .check(dir)
 */

var fs = require('fs');
var path = require('path');

var CLIENTS_DIR = path.join(require('os').homedir(), 'projects', 'clients');
var TODO_LABELS = /^(to do|my to do|in progress|next builds)\b/i;
var OTHER_LABELS = /^(waiting|parked|keep in mind)\b/i;
var BULLET_MAX = 250; // a to-do's length without its links (~/projects/clients/CLAUDE.md "status.md format")
var DUE_SOON_DAYS = 7;
var WAITING_STALE_DAYS = 7;
// Shares the first prompt's hook output (10,000-char cap) with the recall block and
// the open-items list, so both the item count and each item's length are bounded.
var ITEM_MAX = 200;
var TODO_SHOWN = 12;

function clientDir(cwd) {
  var rel = path.relative(CLIENTS_DIR, path.resolve(cwd || process.cwd()));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return path.join(CLIENTS_DIR, rel.split(path.sep)[0]);
}

// A project folder answers to the `## <project>` heading that contains its name, both squeezed
// to lowercase letters and digits with `&` read as `and` ("Bread & Butter" ↔
// breadandbutter, "Main Site (web-seo)" ↔ web-seo).
function squeeze(t) { return t.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, ''); }

// null when the client has no status.md (no communication filed yet). Given a cwd inside a
// project folder that a heading names, only that project's lines are kept; the client's top
// folder, or a folder no heading names, keeps every project's.
function load(dir, cwd) {
  var file = path.join(dir, 'context', 'status.md');
  var text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
  var out = { client: path.basename(dir), file: file, todo: [], waiting: [] };
  var project = '', label = '', kind = null, headings = [];
  text.split('\n').forEach(function(line) {
    var h = line.match(/^##\s+(.+)/);
    if (h) { project = h[1].trim(); headings.push(project); label = ''; kind = null; return; }
    var l = line.match(/^\*\*(.+?)\*\*\s*$/);
    if (l) {
      label = l[1].trim();
      kind = TODO_LABELS.test(label) ? 'todo' : /^waiting/i.test(label) ? 'waiting' : null;
      return;
    }
    var b = line.match(/^-\s+(.+)/);
    if (!b || !kind) return;
    var due = b[1].match(/\(due (\d{4}-\d{2}-\d{2})\)/);
    var since = b[1].match(/\[(\d{4}-\d{2}-\d{2})\]\(log\//);
    out[kind].push({ project: project, label: label, text: b[1].trim(), due: due ? due[1] : null, since: since ? since[1] : null });
  });
  var sub = cwd ? path.relative(dir, path.resolve(cwd)).split(path.sep)[0] : '';
  if (sub && !sub.startsWith('..')) {
    var mine = function(it) { return squeeze(it.project).indexOf(squeeze(sub)) !== -1; };
    if (headings.some(function(h) { return mine({ project: h }); })) { out.todo = out.todo.filter(mine); out.waiting = out.waiting.filter(mine); }
  }
  return out;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
}

function line(it) {
  var t = it.text.length > ITEM_MAX ? it.text.slice(0, ITEM_MAX - 3) + '...' : it.text;
  return '  - ' + (it.project ? it.project + ' / ' : '') + it.label + ': ' + t;
}

// today is YYYY-MM-DD in local time.
function render(s, today) {
  if (!s) return '';
  // Same estimate and cap as a qa/ spec: past it, a read of the file is cut off unseen. Checked
  // before the no-tasks return, since a client with nothing open can still have a long file.
  var qa = require('./qa-update'), bytes = 0;
  try { bytes = fs.statSync(path.join(path.dirname(s.file), 'decisions.md')).size; } catch (e) {}
  var big = qa.oversized([{ module: 'decisions.md', bytes: bytes }], qa.readCap()).map(function(o) {
    return '  decisions.md is too big to read whole (~' + o.tokens + ' tokens, read cap ' + qa.readCap() + '): tell the user, and offer a client-ea records review to archive finished lines.';
  });
  if (!s.todo.length && !s.waiting.length && !big.length) return '';
  var all = s.todo.concat(s.waiting);
  var overdue = all.filter(function(it) { return it.due && it.due < today; });
  var soon = all.filter(function(it) { return it.due && it.due >= today && daysBetween(today, it.due) <= DUE_SOON_DAYS; });
  var stale = s.waiting.filter(function(it) { return !it.due && it.since && daysBetween(it.since, today) > WAITING_STALE_DAYS; });
  var lines = ['[clients] ' + s.client + ' status: ' + s.file + '. Before starting one of these, or after filing a new email/chat/meeting, run the client-ea agent (~/projects/clients/CLAUDE.md "Executive assistant").'];
  if (overdue.length) lines.push('  OVERDUE (' + overdue.length + '):', overdue.map(line).join('\n'));
  if (soon.length) lines.push('  Due within ' + DUE_SOON_DAYS + ' days (' + soon.length + '):', soon.map(line).join('\n'));
  if (s.todo.length) {
    lines.push('  To do (' + s.todo.length + '):', s.todo.slice(0, TODO_SHOWN).map(line).join('\n'));
    if (s.todo.length > TODO_SHOWN) lines.push('  ... ' + (s.todo.length - TODO_SHOWN) + ' more in status.md');
  }
  if (stale.length) lines.push('  Waiting over ' + WAITING_STALE_DAYS + ' days, worth a chase (' + stale.length + '):', stale.map(line).join('\n'));
  return lines.concat(big).join('\n') + '\n';
}

var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function short(d) { return MONTHS[+d.slice(5, 7) - 1] + ' ' + +d.slice(8, 10); }

// Console's To-Do rows. status.md has no priorities, so: past its deadline critical, due within
// DUE_SOON_DAYS high, Next builds low, other tasks medium. Every wait shows, as pending unless
// its deadline makes it critical or high. The note is `overdue`, `due Nov 5`
// or, for a wait, `since Oct 24`. The id is the line itself, so an edited line reads as a new one.
function items(s, today) {
  if (!s) return [];
  var crypto = require('crypto');
  function row(it, waiting) {
    var overdue = it.due && it.due < today;
    var soon = it.due && !overdue && daysBetween(today, it.due) <= DUE_SOON_DAYS;
    var text = it.text
      .replace(/\[(\d{4}-\d{2}-\d{2})\]\(log\/[^)]*\)(,\s*)?/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\s*\(due \d{4}-\d{2}-\d{2}\)/g, '')
      .replace(/[`*]/g, '')
      .replace(/\s*—\s*(?=[.,]|$)/g, '')
      .replace(/\s+([.,])/g, '$1').replace(/[\s—.,]+$/, '').replace(/\s+/g, ' ').trim();
    if (text.length > ITEM_MAX) text = text.slice(0, ITEM_MAX - 3) + '...';
    return {
      id: 'status-' + s.client + '-' + crypto.createHash('sha1').update(it.project + '\n' + it.label + '\n' + it.text).digest('hex').slice(0, 10),
      text: (waiting ? 'Waiting: ' : '') + text,
      priority: overdue ? 'critical' : soon ? 'high' : waiting ? 'pending' : /^next builds/i.test(it.label) ? 'low' : 'medium',
      note: overdue ? 'overdue' : it.due ? 'due ' + short(it.due) : waiting && it.since ? 'since ' + short(it.since) : null,
      heading: it.project,
    };
  }
  return s.todo.map(function(it) { return row(it, false); }).concat(s.waiting.map(function(it) { return row(it, true); }));
}

// Every client folder's items, each with `project`: the open-items list its `## <project>`
// heading names (its projects.json entry's `company`, else its tag), else the client's own
// folder name, so projects that name the same company share one card.
function allItems(today) {
  var listOf = require('./open-items').listOf;
  var tags = {};
  try { tags = JSON.parse(fs.readFileSync(path.join(__dirname, 'projects.json'), 'utf8')).projects || {}; } catch (e) {}
  var names = [];
  try { names = fs.readdirSync(CLIENTS_DIR, { withFileTypes: true }).filter(function(d) { return d.isDirectory(); }).map(function(d) { return d.name; }); } catch (e) {}
  return names.sort().reduce(function(out, name) {
    var s = load(path.join(CLIENTS_DIR, name));
    var heading = {};
    if (s) s.todo.concat(s.waiting).forEach(function(it) { heading[it.project] = true; });
    var group = {};
    Object.keys(heading).forEach(function(h) {
      var slug = h.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      group[h] = tags[slug] ? listOf(slug) : name;
    });
    return out.concat(items(s, today).map(function(it) { return Object.assign(it, { project: group[it.heading] || name, client: name }); }));
  }, []);
}

// One line per problem that needs no judgement; meaning (duplicates, conflicts) is client-ea's.
function check(dir) {
  var out = [];
  ['status.md', 'decisions.md'].forEach(function(name) {
    var text, label = '';
    try { text = fs.readFileSync(path.join(dir, 'context', name), 'utf8'); } catch (e) { return; }
    text.split('\n').forEach(function(l, i) {
      function flag(kind) { out.push(name + ':' + (i + 1) + ' ' + kind); }
      if (/^##\s/.test(l)) { label = ''; return; }
      var b = l.match(/^\*\*(.+?)\*\*\s*$/);
      if (b) { label = b[1].trim(); return; }
      if (!/^-\s/.test(l)) return;
      (l.match(/\]\(log\/[^)#]+/g) || []).forEach(function(m) {
        if (!fs.existsSync(path.join(dir, 'context', m.slice(2)))) flag('BROKEN LINK (' + m.slice(2) + ')');
      });
      if (name !== 'status.md') return;
      var words = l.slice(2).replace(/\[[^\]]*\]\([^)]*\)/g, '').replace(/[\s—,]+$/, '');
      if (words.length > BULLET_MAX && !/^keep in mind\b/i.test(label)) flag('TOO LONG (' + words.length + ' characters, limit ' + BULLET_MAX + ')');
      if (!TODO_LABELS.test(label) && !OTHER_LABELS.test(label)) flag('UNKNOWN LABEL (' + (label || 'none') + ')');
      if (/^parked\b/i.test(label) && !/\(after:/i.test(l)) flag('PARKED, NO UNBLOCKER');
    });
  });
  return out;
}

function localToday() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

module.exports = { clientDir: clientDir, load: load, render: render, items: items, check: check, localToday: localToday };

if (require.main === module) {
  if (process.argv[2] === '--items') {
    // A line is the session's own (`mine`, To-Do) when its project is the folder's open-items
    // list, or, in a client's top folder, when it is that client's.
    var project = require('./open-items').listOf(require('./shared/detect-project')(process.argv[3]));
    var here = clientDir(process.argv[3]);
    var top = here && path.resolve(process.argv[3] || process.cwd()) === here ? path.basename(here) : null;
    var all = allItems(localToday()).map(function(it) { return Object.assign(it, { mine: it.project === project || it.client === top }); });
    process.stdout.write(JSON.stringify({ project: project, items: all }) + '\n');
  } else if (process.argv[2] === '--check') {
    var target = process.argv[3] && clientDir(process.argv[3]);
    if (!target || !fs.existsSync(path.join(target, 'context', 'status.md'))) {
      process.stderr.write('no context/status.md for: ' + (process.argv[3] || '(no folder given)') + '\n');
      process.exit(1);
    }
    process.stdout.write((check(target).join('\n') || 'clean') + '\n');
  } else {
    var dir = clientDir(process.argv[2]);
    if (dir) process.stdout.write(render(load(dir, process.argv[2] || process.cwd()), localToday()));
  }
}
