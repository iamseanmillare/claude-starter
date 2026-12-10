#!/usr/bin/env node
// sync-projects.js — Auto-detect new/renamed folders in ~/projects/ and update projects.json
// Runs on session start via rinnegan-session.sh

const fs = require("fs");
const path = require("path");
const os = require("os");
const atomicWrite = require("./shared/atomic-write");

const PROJECTS_DIR = path.join(os.homedir(), "projects");
const PROJECTS_JSON = path.join(os.homedir(), ".claude", "rinnegan", "projects.json");
const MANIFEST_PATH = path.join(os.homedir(), ".claude", "cache", "rinnegan", "project-folders.json");

function loadJSON(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

function saveJSON(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  // Atomic: projects.json is read on every prompt, and a reader treats a torn file as
  // "no projects" without a word. A copy swapped into place is always whole.
  atomicWrite(p, data);
}

function getFolders() {
  try {
    return fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
      .filter(d => d.isDirectory() && d.name !== "ARCHIVED") // secrets of retired projects, not a project
      .map(d => d.name);
  } catch { return []; }
}

function getTrackedFolders(projects) {
  const tracked = new Set();
  for (const [key, val] of Object.entries(projects)) {
    if (val.patterns) {
      for (const p of val.patterns) {
        const match = p.replace(/^\//, "").replace(/\/$/, "");
        tracked.add(match);
      }
    }
  }
  return tracked;
}

function slugToDescription(name) {
  return name.replace(/[-_.]/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}

function run() {
  const folders = getFolders();
  if (folders.length === 0) return;

  const data = loadJSON(PROJECTS_JSON);
  if (!data || !data.projects) {
    console.error("Cannot read projects.json");
    process.exit(1);
  }

  const manifest = loadJSON(MANIFEST_PATH) || { folders: {} };
  const trackedFolders = getTrackedFolders(data.projects);
  const added = [];
  const removed = [];
  const renamed = [];

  // Detect new folders
  const newFolders = folders.filter(f => !trackedFolders.has(f));

  // Detect removed folders (were in manifest but no longer exist)
  const previousFolders = Object.keys(manifest.folders || {});
  const currentSet = new Set(folders);
  const goneFolders = previousFolders.filter(f => !currentSet.has(f) && trackedFolders.has(f));

  // Rename detection: if exactly one folder disappeared and one new appeared
  if (goneFolders.length === 1 && newFolders.length === 1) {
    const oldName = goneFolders[0];
    const newName = newFolders[0];
    // Find the project entry that matched the old folder
    for (const [key, val] of Object.entries(data.projects)) {
      if (val.patterns && val.patterns.some(p => p.replace(/^\//, "") === oldName)) {
        // Update pattern
        val.patterns = val.patterns.map(p =>
          p.replace(/^\//, "") === oldName ? `/${newName}` : p
        );
        // Rename the key if it matches the old folder name
        if (key === oldName) {
          data.projects[newName] = val;
          delete data.projects[oldName];
        }
        renamed.push({ from: oldName, to: newName });
        break;
      }
    }
    // Clear from new/gone since we handled it
    newFolders.splice(0, 1);
    goneFolders.splice(0, 1);
  } else if (goneFolders.length > 0) {
    // Multiple disappeared — mark stale but don't delete (user might be reorganizing)
    for (const g of goneFolders) {
      removed.push(g);
    }
  }

  // Add genuinely new folders
  for (const folder of newFolders) {
    // Skip if already exists as a key (might be tracked under different pattern)
    if (data.projects[folder]) continue;

    data.projects[folder] = {
      patterns: [`/${folder}`],
      parent: null,
      description: slugToDescription(folder)
    };
    added.push(folder);
  }

  // Update date
  if (added.length > 0 || renamed.length > 0) {
    data._meta.updated = new Date().toISOString().slice(0, 10);
    saveJSON(PROJECTS_JSON, data);
  }

  // Update manifest
  const newManifest = { folders: {} };
  for (const f of folders) {
    newManifest.folders[f] = {
      added: (manifest.folders && manifest.folders[f] && manifest.folders[f].added) || new Date().toISOString().slice(0, 10)
    };
  }
  saveJSON(MANIFEST_PATH, newManifest);

  // Output notifications
  const notifications = [];
  if (added.length > 0) notifications.push(`Added: ${added.join(", ")}`);
  if (renamed.length > 0) notifications.push(`Renamed: ${renamed.map(r => `${r.from} → ${r.to}`).join(", ")}`);
  if (removed.length > 0) notifications.push(`Stale (folder gone): ${removed.join(", ")}`);

  if (notifications.length > 0) {
    console.log(`[sync-projects] ${notifications.join(" | ")}`);
  }
}

run();
