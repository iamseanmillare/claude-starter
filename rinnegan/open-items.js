#!/usr/bin/env node
/**
 * open-items.js: the one reader of a project's open-items list.
 *
 * Each company keeps ONE living list at rinnegan/open-items/<project tag>.json. A project
 * whose projects.json entry names a `company` shares that company's list (listOf), so a
 * company's to-dos stay together however its folders are tagged for memory:
 *   { "project": "<tag>", "items": [{ "id", "text", "state": "todo"|"doing",
 *     "priority": "critical"|"high"|"medium"|"low"|"pending", "waiting"?, "check"?, "added" }] }
 * `pending` is an item blocked on someone or a date; `waiting` names what it waits on.
 * /digest reconciles it in place (verifies, deletes finished items, adds new ones); nothing
 * appends a per-session batch. `--add` and `--done` are the other writes, for noting or closing
 * an item the user asks for between digests. handoff.js and the Console mod both read it through this file.
 *
 * A session marks the item it is working on now in its own file under
 * cache/console/working/<session id>.json, never in the list, so a mark never rewrites it.
 * load() tags a marked item `working: true`, so every session's Console spins it.
 *
 * Usage: node open-items.js [cwd]              prints { project, items } as JSON for that folder
 *        node open-items.js --others [cwd]     prints { project, others: [{ project, items }] }:
 *                                              every other project's list that holds items
 *        node open-items.js --working <id>     marks item <id> of this folder's project as the
 *                                              one this session ($CLAUDE_CODE_SESSION_ID) works on
 *        node open-items.js --working          clears this session's mark
 *        node open-items.js --clear <session>  clears that session's mark (Console, at session end)
 *        node open-items.js --add <id> <priority> "<goal>" ["<check>"] [--waiting "<what>"]
 *                                              adds one todo item to this folder's list
 *        node open-items.js --done <id>        deletes a finished item from this folder's list,
 *                                              refused while the item's check fails
 * Module: require('./open-items').load(listOf(tag))
 */

var fs = require('fs');
var path = require('path');
var os = require('os');

var dir = path.join(__dirname, 'open-items');
var workingDir = path.join(os.homedir(), '.claude', 'cache', 'console', 'working');
// A mark older than this is left from a session that ended without clearing it (a crash).
var WORKING_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// Live marks as "<project>:<id>" -> session id; stale marks are deleted on the way.
function working() {
  var marks = {};
  var names = [];
  try { names = fs.readdirSync(workingDir); } catch (e) {}
  names.forEach(function(f) {
    var fp = path.join(workingDir, f);
    try {
      var m = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (Date.now() - m.at > WORKING_MAX_AGE_MS) return fs.unlinkSync(fp);
      marks[m.project + ':' + m.item] = m.session;
    } catch (e) {}
  });
  return marks;
}

// The list a project's to-dos go in: its entry's `company`, else its own tag.
function listOf(tag) {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'projects.json'), 'utf8')).projects[tag].company || tag; }
  catch (e) { return tag; }
}

function load(tag, marks) {
  if (!tag) return [];
  marks = marks || working();
  try {
    var items = JSON.parse(fs.readFileSync(path.join(dir, tag + '.json'), 'utf8')).items;
    return Array.isArray(items) ? items.filter(function(i) { return i && i.text; }).map(function(i) {
      return marks[tag + ':' + i.id] ? Object.assign({}, i, { working: true }) : i;
    }) : [];
  } catch (e) { return []; }
}

module.exports = { load: load, listOf: listOf, others: others, working: working, dir: dir };

// Every project's list but `tag`'s, keeping only lists that hold items.
function others(tag) {
  var names = [];
  var marks = working();
  try { names = fs.readdirSync(dir); } catch (e) {}
  return names
    .filter(function(f) { return f.endsWith('.json') && f !== tag + '.json'; })
    .map(function(f) { var p = f.slice(0, -5); return { project: p, items: load(p, marks) }; })
    .filter(function(o) { return o.items.length > 0; });
}

// Sets (id given) or clears (no id) a session's mark. An id not in the project's list is
// refused, so a typo never marks nothing and reads as done.
function mark(session, id) {
  if (!session) { process.stderr.write('open-items: no session id ($CLAUDE_CODE_SESSION_ID is empty)\n'); process.exit(1); }
  var fp = path.join(workingDir, path.basename(session) + '.json');
  if (!id) { try { fs.unlinkSync(fp); } catch (e) {} return 'cleared'; }
  var tag = listOf(require('./shared/detect-project')());
  if (!load(tag, {}).some(function(i) { return i.id === id; })) {
    process.stderr.write('open-items: no item "' + id + '" in ' + (tag || 'this folder') + '\'s list\n');
    process.exit(1);
  }
  fs.mkdirSync(workingDir, { recursive: true });
  require('./shared/atomic-write')(fp, JSON.stringify({ session: session, project: tag, item: id, at: Date.now() }) + '\n');
  return 'working on ' + tag + ':' + id;
}

// Adds one item to this folder's list, and nothing else: rewording stays /digest's, and closing
// is /digest's or done()'s, which refuses while the item's check fails. Refuses a
// bad id or priority, an id already in the list, and a list file it cannot parse (writing would
// drop the items it could not read).
var PRIORITIES = ['critical', 'high', 'medium', 'low', 'pending'];
function add(id, priority, text, check, waiting) {
  var fail = function(why) { process.stderr.write('open-items: ' + why + '; nothing written\n'); process.exit(1); };
  var tag = listOf(require('./shared/detect-project')());
  if (!tag) fail('this folder belongs to no project in projects.json');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id || '')) fail('id must be kebab-case, got "' + (id || '') + '"');
  if (PRIORITIES.indexOf(priority) === -1) fail('priority must be one of ' + PRIORITIES.join(', '));
  if (!text || !String(text).trim()) fail('the item needs its goal as text');
  var fp = path.join(dir, tag + '.json');
  var list = { project: tag, items: [] };
  if (fs.existsSync(fp)) {
    try { list = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { fail(fp + ' does not parse'); }
    if (!Array.isArray(list.items)) fail(fp + ' has no items array');
  }
  if (list.items.some(function(i) { return i && i.id === id; })) fail('"' + id + '" is already in ' + tag + '\'s list');
  var now = new Date();
  var pad = function(n) { return String(n).padStart(2, '0'); };
  var item = { id: id, text: String(text).trim(), state: 'todo', priority: priority };
  if (waiting && String(waiting).trim()) item.waiting = String(waiting).trim();
  if (check && String(check).trim()) item.check = String(check).trim();
  item.added = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
  list.items.push(item);
  fs.mkdirSync(dir, { recursive: true });
  require('./shared/atomic-write')(fp, list);
  return 'added ' + tag + ':' + id;
}

// Deletes one finished item from this folder's list, as /digest does (git keeps its history).
// An item with a `check` is deleted only when the check passes, so "done" is still verified;
// rewording stays /digest's.
var CHECK_TIMEOUT_MS = 10000;
function done(id) {
  var fail = function(why) { process.stderr.write('open-items: ' + why + '; nothing written\n'); process.exit(1); };
  var tag = listOf(require('./shared/detect-project')());
  if (!tag) fail('this folder belongs to no project in projects.json');
  var fp = path.join(dir, tag + '.json');
  var list;
  try { list = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { fail(fp + ' is missing or does not parse'); }
  if (!Array.isArray(list.items)) fail(fp + ' has no items array');
  var item = list.items.filter(function(i) { return i && i.id === id; })[0];
  if (!item) fail('no item "' + (id || '') + '" in ' + tag + '\'s list');
  if (item.check) {
    var r = require('child_process').spawnSync('bash', ['-c', item.check], { stdio: 'ignore', timeout: CHECK_TIMEOUT_MS });
    if (r.status !== 0) fail('its check does not pass yet (' + item.check + ')');
  }
  list.items = list.items.filter(function(i) { return i !== item; });
  require('./shared/atomic-write')(fp, list);
  return 'done ' + tag + ':' + id;
}

if (require.main === module) {
  var args = process.argv.slice(2);
  if (args[0] === '--add') {
    var w = args.indexOf('--waiting');
    var waiting = w > 0 ? args.splice(w, 2)[1] : undefined;
    process.stdout.write(add(args[1], args[2], args[3], args[4], waiting) + '\n');
  }
  else if (args[0] === '--done') process.stdout.write(done(args[1]) + '\n');
  else if (args[0] === '--working') process.stdout.write(mark(process.env.CLAUDE_CODE_SESSION_ID, args[1]) + '\n');
  else if (args[0] === '--clear') process.stdout.write(mark(args[1], null) + '\n');
  else {
    var all = args[0] === '--others';
    var tag = listOf(require('./shared/detect-project')(all ? args[1] : args[0]));
    var out = all ? { project: tag, others: others(tag) } : { project: tag, items: load(tag) };
    process.stdout.write(JSON.stringify(out) + '\n');
  }
}
