import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Alert, Brain, Connector, FileEntry, FileItem, Files, Health, HookCrash, Here, LiveAgent, OpenItem, Other, Preview, Priority, Run, Server, SkillUse, Todo, MeetingDue, NewMail, Usage } from '../types'
import { type AgentRow, agentSvg, agentText, costOf, fmtCost, fmtTokens, promptOf, windowOf } from './agents-view'

const PANE = 'console'
const todo = atom({ plugin: 'console', key: 'todo' } as const, null as Todo | null, { shape: 'todo-1' })
const items = atom({ plugin: 'console', key: 'items' } as const, null as OpenItem[] | null, { shape: 'items-1' }) // null until first read
const gitOpen = atom({ plugin: 'console', key: 'gitOpen' } as const, true) // Git changes expanded
const folded = atom({ plugin: 'console', key: 'folded' } as const, [] as string[]) // groups folded shut
const opened = atom({ plugin: 'console', key: 'opened' } as const, [] as string[]) // shut-by-default groups opened
// Medium, Low, Pending and every Other projects card start folded (user's call); a press opens one.
const shutByDefault = (id: string) => ['prio-medium', 'prio-low', 'prio-pending'].includes(id) || id.startsWith('other-proj-')
const expanded = atom({ plugin: 'console', key: 'expanded' } as const, [] as string[]) // groups showing past SHOWN
const health = atom({ plugin: 'console', key: 'health' } as const, null as Health | null, { shape: 'health-5' })
// Items finished this session (check passed, Health problem cleared, or dropped by /digest),
// kept ticked until the session ends.
const finished = atom({ plugin: 'console', key: 'finished' } as const, [] as OpenItem[], { shape: 'finished-1' })
// Every other project's open items (null until first read), and those finished this session.
const elsewhere = atom({ plugin: 'console', key: 'elsewhere' } as const, null as OpenItem[] | null, { shape: 'elsewhere-1' })
const elsewhereDone = atom({ plugin: 'console', key: 'elsewhereDone' } as const, [] as OpenItem[], { shape: 'elsewhereDone-1' })
const folderTag = atom({ plugin: 'console', key: 'folderTag' } as const, null as string | null) // this folder's project tag (open-items.js)
const promptAt = atom({ plugin: 'console', key: 'promptAt' } as const, null as number | null) // when the last prompt was sent
const runs = atom({ plugin: 'console', key: 'runs' } as const, null as Run[] | null, { shape: 'runs-2' }) // null until first read
const connectors = atom({ plugin: 'console', key: 'connectors' } as const, null as Connector[] | null, { shape: 'connectors-1' })
const skills = atom({ plugin: 'console', key: 'skills' } as const, null as SkillUse[] | null, { shape: 'skills-1' })
const runsUnread = atom({ plugin: 'console', key: 'runsUnread' } as const, false) // the last transcript read failed
const tab = atom({ plugin: 'console', key: 'tab' } as const, 'main' as 'main' | 'runs' | 'files') // the sub-tab shown
// Files tab: the folder shown (null until first opened) and the file previewed under it.
const files = atom({ plugin: 'console', key: 'files' } as const, null as Files | null, { shape: 'files-1' })
const preview = atom({ plugin: 'console', key: 'preview' } as const, null as Preview | null, { shape: 'preview-1' })
const usage = atom({ plugin: 'console', key: 'usage' } as const, null as Usage | null, { shape: 'usage-1' }) // null until first read
const brain = atom({ plugin: 'console', key: 'brain' } as const, null as Brain | null, { shape: 'brain-1' })
// Subagents seen live this session (agent.spawn, each turn.step, turn.complete), for the
// Subagents card's context, tokens and cost; `now` ticks once a second only while one runs.
const live = atom({ plugin: 'console', key: 'live' } as const, [] as LiveAgent[], { shape: 'live-1' })
const now = atom({ plugin: 'console', key: 'now' } as const, 0)
const meetings = atom({ plugin: 'console', key: 'meetings' } as const, [] as MeetingDue[], { shape: 'meetings-1' }) // drafted meetings this folder shows
const newMail = atom({ plugin: 'console', key: 'newMail' } as const, { projects: [], check: null } as NewMail, { shape: 'newMail-1' }) // unfiled mail of this folder's projects
const LIVE_MAX = 200
const TICK_MS = 1000
const SHOWN = 5

// Fixed colors, tuned for the dark theme: Svg icons are images and cannot follow the theme.
const UNTRACKED = '#a78bfa'
const INK: Record<string, string> = { D: '#f87171', O: '#fb923c', M: '#fbbf24', A: '#4ade80', R: '#60a5fa', '?': UNTRACKED, G: '#cbd5e1' }
const CHIP: Record<string, string> = { D: '#3a1518', O: '#3a1f0e', M: '#3a2a0c', A: '#12331f', R: '#172a45', '?': '#1f1b3d', G: '#252e3f' }
const EDGE: Record<string, string> = { D: '#7f1d1d', O: '#9a3412', M: '#8a5a0b', A: '#166534', R: '#1e40af', '?': '#4c3f91', G: '#3a465c' }

// To-Do priority cards, most urgent first; color is a key into INK/CHIP/EDGE.
const PRIORITIES = [
  { id: 'critical', label: 'Critical', color: 'D' },
  { id: 'high', label: 'High', color: 'O' },
  { id: 'medium', label: 'Medium', color: 'M' },
  { id: 'low', label: 'Low', color: 'A' },
  { id: 'pending', label: 'Pending', color: 'G' },
] as const
const asPriority = (p: unknown): Priority => (PRIORITIES.some(x => x.id === p) ? (p as Priority) : 'medium')

// Session-start alert lines (hooks/session-notify.sh writes them to session-alerts.json),
// grouped by prefix: preflight (smoke test, hook syntax, guard coverage), security, a setup update
// waiting (scripts/update-check.js), reminders (scripts/watch.js), and the rest
// (the memory review reminder) as Other. Uncommitted is left out: Git changes shows it.
const KINDS: { kind: string; label: string; color: string; test: (a: string) => boolean }[] = [
  { kind: 'preflight', label: 'Preflight', color: 'M', test: a => a.startsWith('HEALTH:') || /^(Hook syntax|Unguarded hooks|Stale SELF_MOD)/.test(a) },
  { kind: 'security', label: 'Security', color: 'D', test: a => a.startsWith('SECURITY:') },
  { kind: 'update', label: 'Update', color: 'A', test: a => a.startsWith('UPDATE:') },
  { kind: 'reminder', label: 'Reminders', color: 'A', test: a => a.startsWith('REMIND:') },
  { kind: 'other', label: 'Other', color: 'G', test: () => true },
]
const ANSI = /\x1b\[[0-9;]*m/g
const SERVER = /^([\d.]+)% of ([\d.]+)GB(?: on ([A-Z]:))? │ Memory: (\d+)%$/
// statusline.js's colorForPct levels as INK colors: green, orange 50+, yellow 70+, red 90+.
const pctInk = (pct: number) => INK[pct >= 90 ? 'D' : pct >= 70 ? 'M' : pct >= 50 ? 'O' : 'A']
// rinnegan-prompt.sh may touch its marker a moment before prompt.submit reaches us.
const SLACK_MS = 30_000
// Recall whose Haiku check did not answer on this many prompts in a row is a Health problem:
// reactive.js then falls back to the closeness gate, which picks worse, and says nothing.
const GATE_RUN = 3
// An open item's check that runs longer than this counts as not passed: the item stays.
const CHECK_TIMEOUT_MS = 10_000
// The after-turn security rebuild queries osv.dev and npm for every installed package.
const SECURITY_REFRESH_TIMEOUT_MS = 300_000

// Pure CSS inside an Svg image, run by the compositor (no redraws, like agents-view's crabs);
// off for viewers who ask for reduced motion.
const motion = (css: string, cls: string) =>
  `<style>${css}@media (prefers-reduced-motion: reduce){.${cls}{animation:none!important}}</style>`
// Runs' activity dot: green and pulsing while anything runs, red when nothing does.
const RUN_DOT = {
  on: `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">${motion('.pl{animation:pl 1.6s ease-in-out infinite}@keyframes pl{50%{opacity:.35}}', 'pl')}<circle class="pl" cx="6" cy="6" r="5" fill="#4ade80"/></svg>`,
  off: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#f87171"/></svg>',
}
// The band's triage line: an amber diamond, still, so it never reads as the green running dot.
const TRIAGE_MARK = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><path d="M6 1 11 6 6 11 1 6Z" fill="#fbbf24"/></svg>'

// A group's label as an outlined rounded pill, in that group's color (key into INK/CHIP/EDGE).
function groupPill(text: string, color: string) {
  const w = Math.round(22 + 7.5 * text.length)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="24" viewBox="0 0 ${w} 24">` +
    `<rect x="0.5" y="0.5" width="${w - 1}" height="23" rx="8" fill="${CHIP[color]}" stroke="${EDGE[color]}"/>` +
    `<text x="${w / 2}" y="16.5" text-anchor="middle" font-family="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" font-weight="600" fill="${INK[color]}">${text}</text></svg>`
}
// A word as an inline-code chip: monospace on a dark rounded rect, the word in its color.
function codeChip(text: string, color: string) {
  const w = Math.round(12 + 7.8 * text.length)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" viewBox="0 0 ${w} 20">` +
    `<rect x="0.5" y="0.5" width="${w - 1}" height="19" rx="4" fill="#141a26" stroke="${OUTLINE}"/>` +
    `<text x="${w / 2}" y="14" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="12" fill="${INK[color]}">${text}</text></svg>`
}
const BG = '#1a2030' // slate-blue panel fill
const CARD = '#222a3a'

// Lucide icon paths (ISC license), drawn as one SVG image each.
const PATHS = {
  branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  disk: '<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>',
  memory: '<path d="M6 19v-3"/><path d="M10 19v-3"/><path d="M14 19v-3"/><path d="M18 19v-3"/><path d="M8 11V9"/><path d="M16 11V9"/><path d="M12 11V9"/><path d="M2 15h20"/><path d="M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v1.1a2 2 0 0 0 0 3.837V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5.1a2 2 0 0 0 0-3.837Z"/>',
  activity: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M17 12h-2l-2 5-2-10-2 5H7"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/>',
  dollar: '<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/>',
  briefcase: '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
}
const icon = (paths: string, color: string, size: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
// An open item's status circle: empty (todo), orange ring with a dot (doing), green tick (done).
const ORANGE = '#f97316'
const ring = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">${inner}</svg>`
const CIRCLE = {
  todo: ring('<circle cx="9" cy="9" r="7.25" fill="none" stroke="#64748b" stroke-width="1.5"/>'),
  doing: ring(`<circle cx="9" cy="9" r="7.25" fill="none" stroke="${ORANGE}" stroke-width="1.5"/><circle cx="9" cy="9" r="3.25" fill="${ORANGE}"/>`),
  done: ring('<circle cx="9" cy="9" r="7.25" fill="#166534" stroke="#4ade80" stroke-width="1.5"/><path d="m5.5 9.25 2.25 2.25 4.75-4.75" fill="none" stroke="#4ade80" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>'),
} as const
// Working now: an orange arc spinning round a dim track. A running background command, and an
// open item some session marked as the one it works on (open-items.js --working).
const SPIN = ring(`${motion('.sp{transform-origin:9px 9px;animation:sp .9s linear infinite}@keyframes sp{to{transform:rotate(360deg)}}', 'sp')}<circle cx="9" cy="9" r="7.25" fill="none" stroke="#3a465c" stroke-width="1.5"/><path class="sp" d="M9 1.75A7.25 7.25 0 0 1 16.25 9" fill="none" stroke="${ORANGE}" stroke-width="1.75" stroke-linecap="round"/>`)
// Wider than any panel: an Svg with no width prop is drawn at most as wide as its slot.
const RULE = '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="1"><rect width="4000" height="1" fill="#2f3a4f"/></svg>'
// A usage bar: a track and a pct-wide fill, stretched to its slot (preserveAspectRatio none).
const meter = (pct: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="6" viewBox="0 0 100 6" preserveAspectRatio="none"><rect width="100" height="6" rx="1" ry="3" fill="#334155"/><rect width="${Math.min(100, Math.max(0, pct))}" height="6" rx="1" ry="3" fill="${pctInk(pct)}"/></svg>`
// Connector marks: simplified brand marks on a 28px rounded tile, matched on the display name
// with spaces dropped. Any other connector gets a letter badge in a color from its name.
const tile28 = (fill: string, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><rect width="28" height="28" rx="7" fill="${fill}"/>${inner}</svg>`
const glyph = (text: string, color: string, size = 13, weight = 700, family = 'ui-sans-serif, system-ui, sans-serif') =>
  `<text x="14" y="${14 + size * 0.36}" text-anchor="middle" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${color}">${text}</text>`
const LOGOS: [RegExp, string][] = [
  [/^gmail/, tile28('#ffffff', '<path d="M6 9v11h3v-7l5 4 5-4v7h3V9l-8 6z" fill="#ea4335"/><path d="M6 9l8 6 8-6" fill="none" stroke="#c5221f" stroke-width="0.8"/>')],
  [/^googlecalendar/, tile28('#ffffff', '<rect x="5" y="5" width="18" height="18" rx="3" fill="none" stroke="#4285f4" stroke-width="2"/><rect x="5" y="5" width="18" height="5" rx="2" fill="#4285f4"/><text x="14" y="20.5" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="9" font-weight="700" fill="#1a73e8">31</text>')],
  [/^googledrive/, tile28('#ffffff', '<path d="M11 6h6l6 10.5h-6z" fill="#fbbc04"/><path d="M11 6l-6 10.5 3 5.2 6-10.5z" fill="#0f9d58"/><path d="M8 21.7h12l3-5.2H11z" fill="#4285f4"/>')],
  [/^slack/, tile28('#4a154b', '<g stroke-width="3.2" stroke-linecap="round"><path d="M11 7v6" stroke="#36c5f0"/><path d="M15 11h6" stroke="#2eb67d"/><path d="M17 15v6" stroke="#ecb22e"/><path d="M7 17h6" stroke="#e01e5a"/></g>')],
  [/^github/, tile28('#0d1117', '<circle cx="14" cy="14" r="9" fill="#ffffff"/><path d="M10 12.5l.6-3.3 2.2 1.6h2.4l2.2-1.6.6 3.3v2a4 4 0 0 1-8 0z" fill="#0d1117"/><path d="M12.6 18.4v3.6h2.8v-3.6z" fill="#0d1117"/>')],
  [/^notion/, tile28('#ffffff', glyph('N', '#111111', 17, 700, 'Georgia, serif'))],
  [/^linear/, tile28('#5e6ad2', '<circle cx="14" cy="14" r="8" fill="#ffffff"/><g stroke="#5e6ad2" stroke-width="1.6"><path d="M7 15l6 6"/><path d="M7.5 11.5l9 9"/><path d="M9.5 8.5l10 10"/></g>')],
  [/^vercel/, tile28('#000000', '<path d="M14 7l8 14H6z" fill="#ffffff"/>')],
  [/chrome$/, tile28('#ffffff', '<circle cx="14" cy="14" r="9" fill="#db4437"/><path d="M14 14L21.79 9.5A9 9 0 0 1 14 23z" fill="#f4b400"/><path d="M14 14L14 23A9 9 0 0 1 6.21 9.5z" fill="#0f9d58"/><circle cx="14" cy="14" r="4.2" fill="#ffffff"/><circle cx="14" cy="14" r="3.2" fill="#4285f4"/>')],
  [/^attio/, tile28('#ffffff', glyph('attio', '#111111', 8.5, 700))],
  [/^fireflies/, tile28('#e8317a', '<path d="M8 7h12v4h-8v3h6v4h-6v4H8z" fill="#ffffff"/>')],
]
const BADGE_INKS = ['R', 'M', 'A', '?', 'O', 'D'] as const
function connectorLogo(name: string) {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '')
  const hit = LOGOS.find(([re]) => re.test(key))
  if (hit) return hit[1]
  const c = BADGE_INKS[[...key].reduce((n, ch) => n + ch.charCodeAt(0), 0) % BADGE_INKS.length]!
  return tile28(CHIP[c]!, glyph((name[0] ?? '?').toUpperCase(), INK[c]!, 14))
}
const SECTION = '#1e2636' // fill of the To-Do, Git changes and Health boxes
const OUTLINE = '#2f3a4f' // their rounded edge


async function git($: EngineInterface, dir: string, args: string[]) {
  const r = await $.process.run(['git', '-C', dir, ...args], { timeoutMs: 10_000 }).catch(() => null)
  return r?.exitCode === 0 ? r.stdout : null
}

// Commits not on the upstream yet; 0 when the branch tracks nothing.
async function ahead($: EngineInterface, dir: string) {
  return Number((await git($, dir, ['rev-list', '--count', '@{u}..HEAD']))?.trim()) || 0
}

const lines = (out: string) => out.split('\n').filter(l => l.length > 3)

// Porcelain v1 rows are `XY path`: X is the staged side, Y the working tree.
function sort(out: string) {
  const staged: FileItem[] = []
  const changed: FileItem[] = []
  const untracked: FileItem[] = []
  for (const l of lines(out)) {
    const x = l[0] ?? ' ', y = l[1] ?? ' ', path = l.slice(3).replace(/^"|"$/g, '')
    if (x === '?') { untracked.push({ code: '?', path }); continue }
    if (x !== ' ') staged.push({ code: x, path })
    if (y !== ' ') changed.push({ code: y, path })
  }
  return { staged, changed, untracked }
}

const base = (p: string) => p.split('/').filter(Boolean).pop() ?? p

// Same folders as hooks/session-notify.sh: ~/.claude plus each repo directly in ~/projects.
async function projects($: EngineInterface, home: string) {
  const entries = await $.fs.list(`${home}/projects`).catch(() => [])
  const dirs = [`${home}/.claude`, ...entries.filter(e => e.kind === 'dir').map(e => `${home}/projects/${e.name}`)]
  const repos = await Promise.all(dirs.map(async d => ((await $.fs.exists(`${d}/.git`)) ? d : null)))
  return repos.filter((d): d is string => d !== null)
}

async function scan($: EngineInterface): Promise<Todo> {
  const cwd = await $.session.cwd()
  const home = (await $.env.get('HOME')) ?? ''
  const root = (await git($, cwd, ['rev-parse', '--show-toplevel']))?.trim() ?? null

  let here: Here | null = null
  if (root) {
    const [status, up] = await Promise.all([git($, root, ['status', '--porcelain']), ahead($, root)])
    here = { name: base(root), ...sort(status ?? ''), ahead: up }
  }

  const others: Other[] = await Promise.all(
    (await projects($, home))
      .filter(d => d !== root)
      .map(async d => {
        const [status, up] = await Promise.all([git($, d, ['status', '--porcelain']), ahead($, d)])
        return { name: base(d), changed: lines(status ?? '').length, ahead: up }
      }),
  )
  return { here, others }
}

// Health: the session-start alerts, the status line's Systems row, and whether
// rinnegan's recall ran clean on the last prompt.
async function checkHealth($: EngineInterface): Promise<Health> {
  const home = (await $.env.get('HOME')) ?? ''
  const cwd = await $.session.cwd()

  let lines: string[] = []
  try {
    const raw = await $.fs.read(`${home}/.claude/cache/skills/session-hook/session-alerts.json`)
    const list = JSON.parse(String(raw)).alerts
    if (Array.isArray(list)) lines = list.map(String)
  } catch { /* no file yet: no alerts */ }
  // Security lines are read live: the session-start copy keeps an alert fixed mid-session.
  // If the live check fails, the session-start copy stays, so a broken check hides nothing.
  const sec = await $.process.run(['node', `${home}/.claude/hooks/security-check.js`, '--alerts'], { timeoutMs: 10_000 }).catch(() => null)
  // CHECKED ends every completed run; an emptied or half-run check has none.
  if (sec?.exitCode === 0 && /^CHECKED$/m.test(sec.stdout)) {
    lines = [...lines.filter(a => !a.startsWith('SECURITY:')), ...sec.stdout.split('\n').filter(a => a.startsWith('SECURITY:'))]
  }
  // The update line is read live too, so it clears as soon as the user merges the update.
  const upd = await $.process.run(['node', `${home}/.claude/scripts/update-check.js`, '--alerts'], { timeoutMs: 10_000 }).catch(() => null)
  if (upd?.exitCode === 0) {
    lines = [...lines.filter(a => !a.startsWith('UPDATE:')), ...upd.stdout.split('\n').filter(a => a.startsWith('UPDATE:'))]
  }
  // Reminders are read live; the new-model one is in the session-start file too, so drop that copy.
  const rem = await $.process.run(['node', `${home}/.claude/scripts/watch.js`, '--reminders'], { timeoutMs: 10_000 }).catch(() => null)
  if (rem?.exitCode === 0) lines = [...lines.filter(a => !a.startsWith('REMIND:')), ...rem.stdout.split('\n').filter(a => a.startsWith('REMIND:'))]
  const alerts: Alert[] = lines
    .filter(a => !a.startsWith('Uncommitted:'))
    .map(text => ({ kind: KINDS.find(k => k.test(text))!.kind, text }))

  // The Systems row is statusline.js's own check, read from its output, not a copy.
  const r = await $.process.run(['bash', '-c', 'node ~/.claude/hooks/statusline.js'], {
    stdin: JSON.stringify({ context_window: {}, cwd }),
    timeoutMs: 15_000,
  }).catch(() => null)
  const out = r?.stdout.split('\n').map(l => l.replace(ANSI, '').trim()) ?? []
  const systems = out.find(l => l.startsWith('Systems'))?.replace(' > ', ' ') ?? null
  // Its computer line too (not on a Mac): `17.3% of 475.82GB on C: │ Memory: 21%`.
  const m = out.map(l => SERVER.exec(l)).find(Boolean)
  const server = m ? { disk: Number(m[1]), diskGB: m[2]!, drive: m[3] ?? '', memory: Number(m[4]) } : null

  // prompt-dispatch.js touches this session's own reactive.stamp when recall ran (or had nothing
  // to do) and deletes it when it could not run, so after a prompt the marker must exist and be at
  // least as new as that prompt. The shared sentinels/ stamp is every window's, so another window
  // could decide it.
  const asked = await read($, promptAt)
  let recall: Health['recall'] = 'unknown'
  const sid = String((await $.session.id().catch(() => null)) ?? '').replace(/[^A-Za-z0-9_-]/g, '')
  if (asked !== null && sid) {
    const stamp = await $.fs.stat(`${home}/.claude/cache/rinnegan/sessions/${sid}/reactive.stamp`).catch(() => null)
    recall = stamp && stamp.mtimeMs >= asked - SLACK_MS ? 'ok' : 'failed'
  }
  return { alerts, systems, server, saved: await lastSaved($, cwd), recall, gate: await gateRun($, home, sid), crashes: await hookCrashes($, home) }
}

// This session's recall journal (prompt-journal.js, <date>_<sid>.jsonl): true when each of the
// last GATE_RUN prompts on which the Haiku check was called fell back to the closeness gate.
async function gateRun($: EngineInterface, home: string, sid: string): Promise<boolean> {
  if (!sid) return false
  const dir = `${home}/.claude/cache/rinnegan/journal`
  const files = ((await $.fs.list(dir).catch(() => [])) as { name: string }[]).map(f => f.name).filter(n => n.endsWith(`_${sid}.jsonl`)).sort()
  const by: string[] = []
  for (const name of files) {
    const raw = String(await $.fs.read(`${dir}/${name}`).catch(() => ''))
    for (const l of raw.split('\n')) {
      // a gate with no haiku_ms: the check was never called (switched off, or no candidates), not a miss
      try { const r = JSON.parse(l)?.recall; if (r?.by === 'haiku' || (r?.by === 'gate' && r.haiku_ms)) by.push(r.by) } catch { /* partial line */ }
    }
  }
  const last = by.slice(-GATE_RUN)
  return last.length === GATE_RUN && last.every(b => b === 'gate')
}

// A guard that crashes (any exit but 2) or times out lets the tool call run unguarded; a SessionStart
// hook that does leaves that session's checks or indexes undone.
// Claude Code records each such run in the session transcript, so read them from there.
// The transcript is found by session id, not by cwd: the working directory can move mid-session.
let transcript: { id: string; path: string } | null = null
async function transcriptPath($: EngineInterface, home: string): Promise<string | null> {
  const id = await $.session.id().catch(() => null)
  if (!id) return null
  if (transcript?.id !== id) {
    const root = `${home}/.claude/projects`
    const dirs = (await $.fs.list(root).catch(() => [])).filter(e => e.kind === 'dir')
    const hits = await Promise.all(dirs.map(async d => ((await $.fs.exists(`${root}/${d.name}/${id}.jsonl`)) ? `${root}/${d.name}/${id}.jsonl` : null)))
    const path = hits.find(p => p !== null)
    if (!path) return null
    transcript = { id, path }
  }
  return transcript.path
}
async function hookCrashes($: EngineInterface, home: string): Promise<HookCrash[]> {
  const path = await transcriptPath($, home)
  if (!path) return []
  // grep keeps a long transcript out of memory; exit 1 means no match.
  const r = await $.process.run(['grep', '-hF', '-e', '"hook_non_blocking_error"', '-e', '"hook_cancelled"', path], { timeoutMs: 10_000 }).catch(() => null)
  const found = new Map<string, HookCrash>()
  for (const l of (r?.stdout ?? '').split('\n')) {
    let a
    try { a = JSON.parse(l).attachment } catch { continue }
    if (a?.hookEvent !== 'PreToolUse' && a?.hookEvent !== 'SessionStart') continue
    const timedOut = a.type === 'hook_cancelled'
    if (!timedOut && (a.type !== 'hook_non_blocking_error' || !a.exitCode)) continue // exit 0: a warning, not a crash
    const hook = script(a.command)
    const err = String(a.stderr ?? '').split('\n').map(s => s.trim())
    const detail = timedOut ? 'timed out' : err.find(s => /^\w*Error\b/.test(s)) ?? err.find(Boolean)?.replace(/^Failed with non-blocking status code:\s*/, '') ?? `exit ${a.exitCode}`
    found.set(hook, { hook, times: (found.get(hook)?.times ?? 0) + 1, detail, atStart: a.hookEvent === 'SessionStart' }) // the latest detail wins
  }
  return [...found.values()]
}

// Runs: this session's subagents, background commands, connector calls and skills, read from the
// transcript. A subagent or background command starts at its tool call and ends at the
// <task-notification> carrying its id. A typed skill is a prompt's <command-name> followed by
// the skill's own text (a meta record starting `Base directory for this skill:` with no
// sourceToolUseID); a built-in or mod command (/reload-plugins, /console) has no such record.
// The request-log lines (api-request*) repeat whole conversations, so the shell drops them, and
// SLIM keeps only the fields read below: a subagent's report can be large, and
// $.process.run cuts its output at 4 MiB, which would drop the newest runs.
const SLIM = `require('readline').createInterface({ input: process.stdin }).on('line', l => {
  let j; try { j = JSON.parse(l) } catch { return }
  const t = j.toolUseResult || {}
  const blocks = (Array.isArray(j.message && j.message.content) ? j.message.content : []).map(b =>
    b && b.type === 'tool_use' ? { type: b.type, id: b.id, name: b.name, input: { description: b.input && b.input.description, subagent_type: b.input && b.input.subagent_type, run_in_background: b.input && b.input.run_in_background, skill: b.input && b.input.skill } }
    : b && b.type === 'tool_result' ? { type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error } : null).filter(Boolean)
  const notices = (l.match(/<task-notification>[\\s\\S]*?<\\/task-notification>/g) || []).map(n => n.replace(/<result>[\\s\\S]*?<\\/result>/, ''))
  const c = j.message && j.message.content
  const text = j.type !== 'user' ? '' : typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => b && b.type === 'text' ? b.text : '').join('') : ''
  const command = !j.isMeta ? (text.match(/<command-name>\\/?([^<]+)<\\/command-name>/) || [])[1] : undefined
  const skillText = j.isMeta && !j.sourceToolUseID && text.startsWith('Base directory for this skill:') || undefined
  console.log(JSON.stringify({ timestamp: j.timestamp, uuid: j.uuid, message: { content: blocks }, notices, command, skillText,
    toolUseResult: { status: t.status, agentId: t.agentId, backgroundTaskId: t.backgroundTaskId, resolvedModel: t.resolvedModel } }))
})`
// Exit 3 when the transcript cannot be read, so a failed read is never mistaken for a session
// with no runs; otherwise the exit is node's, since grep exits 1 on a transcript with no match.
const RUN_GREP = `[ -r "$1" ] || exit 3; grep -hF -e '"name":"Agent"' -e '"name":"mcp__' -e '"run_in_background":true' -e '"agentId"' -e '"backgroundTaskId"' -e '<task-notification>' -e '"name":"Skill"' -e '<command-name>' -e 'Base directory for this skill:' "$1" | grep -v '^{"type":"api-request' | node -e "$2"`
// The Claude app's own MCP servers, left out of Connectors: ccd_* (task list, sessions, panes),
// visualize (inline charts and mockups) and terminal (the Terminal panel).
const APP_TOOLS = /^(ccd_|visualize$|terminal$)/
// Each <task-notification> in a text: its task id, status, summary, and a subagent's token total.
const notices = (text: string) => text.split('<task-notification>').slice(1).flatMap(b => {
  const tag = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(b)?.[1]
  const id = tag('task-id'), status = tag('status')
  return id && status ? [{ id, status, summary: tag('summary') ?? '', tokens: Number(tag('subagent_tokens')) || null }] : []
})
const script = (command: unknown) => String(command ?? '').match(/[\w.-]+\.(js|sh|py)\b/)?.[0] ?? (String(command ?? '') || 'hook')

// A connector's display name from its server id: `claude_ai_Google_Calendar` is Google Calendar,
// `plugin_vercel_vercel` Vercel, `claude-in-chrome` Chrome; a bare id (a claude.ai connector
// named only by its uuid) reads `Connector <first 6>`.
function connectorName(server: string) {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(server)) return `Connector ${server.slice(0, 6)}`
  if (server === 'claude-in-chrome') return 'Chrome'
  if (/^github$/i.test(server)) return 'GitHub'
  const s = server.replace(/^claude_ai_/, '').replace(/^plugin_(?:[^_]+_)*?([^_]+)$/, '$1')
  return s.split(/[-_]+/).filter(Boolean).map(w => w[0]!.toUpperCase() + w.slice(1)).join(' ')
}

// null when the transcript exists but could not be read, so refresh keeps the last runs and says
// so. A session with no transcript yet (nothing written) has no runs, which is not a failure.
async function sessionRuns($: EngineInterface, home: string): Promise<{ runs: Run[]; connectors: Connector[]; skills: SkillUse[] } | null> {
  const path = await transcriptPath($, home)
  if (!path) return { runs: [], connectors: [], skills: [] }
  const r = await $.process.run(['bash', '-c', RUN_GREP, '_', path, SLIM], { timeoutMs: 10_000 }).catch(() => null)
  if (r?.exitCode !== 0) return null
  const calls = new Map<string, { kind: 'agent' | 'bash'; name: string; type: string; model: string; start: number }>() // by tool-use id
  const tasks = new Map<string, string>() // task id -> tool-use id
  const sync = new Map<string, { end: number; failed: boolean }>() // a subagent that ran in the foreground
  const ends = new Map<string, { at: number; status: string; summary: string; tokens: number | null }>() // by task id, earliest copy of the latest notice
  const mcp = new Map<string, Map<string, number>>() // server -> tool -> calls
  const counted = new Set<string>() // tool-use ids and record uuids, so a call copied into two records counts once
  const skillUses = new Map<string, SkillUse>() // skill name -> uses
  const skill = (name: string) => skillUses.get(name) ?? skillUses.set(name, { name, typed: 0, called: 0 }).get(name)!
  let typing: string | null = null // the last prompt's <command-name>, a skill if its text follows
  for (const l of (r?.stdout ?? '').split('\n')) {
    let j
    try { j = JSON.parse(l) } catch { continue }
    const at = Date.parse(j.timestamp)
    if (!Number.isFinite(at)) continue
    if (j.command) typing = String(j.command)
    else if (j.skillText && typing && !counted.has(j.uuid)) {
      counted.add(j.uuid)
      skill(typing).typed++
      typing = null
    }
    for (const b of Array.isArray(j.message?.content) ? j.message.content : []) {
      if (b?.type === 'tool_use' && b.name === 'Skill' && b.input?.skill && !counted.has(b.id)) {
        counted.add(b.id)
        skill(String(b.input.skill)).called++
      }
      const m = b?.type === 'tool_use' ? /^mcp__(.+?)__(.+)$/.exec(String(b.name)) : null
      if (m && !APP_TOOLS.test(m[1]!) && !counted.has(b.id)) {
        counted.add(b.id)
        const tools = mcp.get(m[1]!) ?? new Map<string, number>()
        tools.set(m[2]!, (tools.get(m[2]!) ?? 0) + 1)
        mcp.set(m[1]!, tools)
      }
      if (b?.type === 'tool_use' && b.name === 'Agent') calls.set(b.id, { kind: 'agent', name: String(b.input?.description ?? 'Subagent'), type: String(b.input?.subagent_type ?? 'general-purpose'), model: '', start: at })
      else if (b?.type === 'tool_use' && b.name === 'Bash' && b.input?.run_in_background) calls.set(b.id, { kind: 'bash', name: String(b.input.description ?? b.input.command ?? 'Command'), type: '', model: '', start: at })
      else if (b?.type === 'tool_result' && calls.has(b.tool_use_id)) {
        const t = j.toolUseResult ?? {}
        const id = t.agentId ?? t.backgroundTaskId
        if (t.status === 'async_launched' || t.backgroundTaskId) tasks.set(String(id), b.tool_use_id)
        else if (calls.get(b.tool_use_id)!.kind === 'agent') sync.set(b.tool_use_id, { end: at, failed: b.is_error === true })
        if (t.resolvedModel) calls.get(b.tool_use_id)!.model = String(t.resolvedModel)
      }
    }
    for (const n of notices(Array.isArray(j.notices) ? j.notices.join('\n') : l)) {
      const seen = ends.get(n.id)
      // The same notice is copied into several records: keep its first time. A later, different
      // notice (a subagent resumed and stopped again) replaces it.
      if (!seen || (seen.status !== n.status || seen.summary !== n.summary) && at > seen.at) ends.set(n.id, { at, status: n.status, summary: n.summary, tokens: n.tokens })
    }
  }
  const runs: Run[] = []
  const launched = new Map([...tasks].map(([task, use]) => [use, task]))
  for (const [use, c] of calls) {
    const task = launched.get(use)
    const end = task ? ends.get(task) : undefined
    const fg = sync.get(use)
    if (!task && !fg) continue // still waiting for its tool result (or it was refused)
    const failed = end ? end.status !== 'completed' || /exit code [1-9]/.test(end.summary) : !!fg?.failed
    const code = end?.summary.match(/exit code (\d+)/)?.[1]
    runs.push({
      id: `${c.kind}-${use}`, use, kind: c.kind, name: c.name, type: c.type, model: c.model, tokens: end?.tokens ?? null,
      detail: [c.type, c.model].filter(Boolean).join(' · '),
      state: end || fg ? (failed ? 'failed' : 'done') : 'running',
      start: c.start, end: end?.at ?? fg?.end ?? null,
      note: failed ? (code ? `exit ${code}` : end?.status ?? 'failed') : '',
    })
  }
  const used: Connector[] = [...mcp].map(([server, tools]) => ({
    server,
    name: connectorName(server),
    tools: [...tools].sort((x, y) => y[1] - x[1]).map(([t]) => t),
    calls: [...tools.values()].reduce((n, c) => n + c, 0),
  }))
  return {
    runs: runs.sort((x, y) => y.start - x.start),
    connectors: used.sort((x, y) => y.calls - x.calls),
    skills: [...skillUses.values()].sort((x, y) => y.typed + y.called - x.typed - x.called || x.name.localeCompare(y.name)),
  }
}

// The main thread's usage, from the transcript (it survives a mod reload, live turn.step totals
// would not). A request is written in several records as it streams, so each message id keeps its
// last usage. Subagents write their own transcripts, so none is counted here.
const USAGE_SLIM = `const ids = new Map(); require('readline').createInterface({ input: process.stdin }).on('line', l => {
  let j; try { j = JSON.parse(l) } catch { return }
  const m = j.message
  if (j.type === 'assistant' && !j.isSidechain && m && m.id && m.usage) ids.set(m.id, { model: m.model, usage: m.usage })
}).on('close', () => console.log(JSON.stringify([...ids.values()])))`
async function sessionUsage($: EngineInterface, home: string): Promise<Usage | null> {
  const path = await transcriptPath($, home)
  if (!path) return { context: null, costUsd: 0, requests: 0 }
  const r = await $.process.run(['bash', '-c', `[ -r "$1" ] || exit 3; grep -hF '"type":"assistant"' "$1" | node -e "$2"`, '_', path, USAGE_SLIM], { timeoutMs: 10_000 }).catch(() => null)
  if (r?.exitCode !== 0) return null
  try {
    const list: { model: string; usage: Parameters<typeof costOf>[1] }[] = JSON.parse(r.stdout)
    const last = list[list.length - 1]
    return {
      context: last ? { tokens: promptOf(last.usage) + (last.usage.output_tokens || 0), max: windowOf(String(last.model)) } : null,
      costUsd: list.reduce((n, x) => n + costOf(String(x.model), x.usage), 0),
      requests: list.length,
    }
  } catch { return null }
}

// rinnegan's entry counts, read from the four data files; null when a read fails.
const BRAIN_COUNT = `const f = { ontology: 'concepts', patterns: 'patterns', references: 'references', solutions: 'solutions' }, c = { live: 0, total: 0, archived: 0, resolved: 0 }
for (const k in f) for (const e of Object.values(require(process.argv[1] + '/' + k + '.json')[f[k]] || {})) {
  c.total++; if (e.status === 'archived') c.archived++; else if (e.status === 'resolved') c.resolved++; else c.live++
}
console.log(JSON.stringify(c))`
async function brainCount($: EngineInterface, home: string): Promise<Brain | null> {
  const r = await $.process.run(['node', '-e', BRAIN_COUNT, `${home}/.claude/rinnegan`], { timeoutMs: 10_000 }).catch(() => null)
  try { return r?.exitCode === 0 ? JSON.parse(r.stdout) : null } catch { return null }
}

// When this folder's project was last saved by /digest: 'Today', 'Yesterday', 'N days ago' or
// 'Not yet'. null in a folder with no memory project, or when the read
// fails, so the tile hides instead of guessing.
const LAST_SAVED = [
  "const dir = require('os').homedir() + '/.claude/rinnegan/'",
  "const tag = require(dir + 'shared/detect-project.js')(process.argv[1]); if (!tag) process.exit(1)",
  "const last = require(dir + 'handoff.js').pickSessions(tag)[0]",
  "const n = new Date(), today = Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())",
  "const days = last ? Math.max(0, Math.round((today - Date.parse(last.date)) / 864e5)) : null",
  "console.log(days === null ? 'Not yet' : days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days + ' days ago')",
].join(';')
async function lastSaved($: EngineInterface, cwd: string): Promise<string | null> {
  const r = await $.process.run(['node', '-e', LAST_SAVED, cwd], { timeoutMs: 10_000 }).catch(() => null)
  const out = r?.exitCode === 0 ? r.stdout.trim() : ''
  return /^(Today|Yesterday|Not yet|\d+ days ago)$/.test(out) ? out : null
}

const systemsOk = (s: string | null) => s === null || s.startsWith('Systems OK') || s.includes('starting')
const problems = (h: Health | null) =>
  h ? h.alerts.length + (systemsOk(h.systems) ? 0 : 1) + (h.recall === 'failed' ? 1 : 0) + (h.gate ? 1 : 0) + h.crashes.length : 0
const crashText = (c: HookCrash) => c.atStart ? `${c.hook} did not finish at session start, so its checks may not have run: ${c.detail}` : `${c.hook} crashed${c.times > 1 ? ` ${c.times}×` : ''}, its tool calls ran unguarded: ${c.detail}`

// The project's open items, from rinnegan/open-items.js (the one reader; /digest keeps the
// list). Read-only here: nothing in Console writes it. An item whose `check` passes is
// finished, so it reads as done at once; /digest deletes it from the file later. null when the
// read fails, so refresh keeps the last list instead of reading every item as gone, and so finished.
async function openItems($: EngineInterface): Promise<OpenItem[] | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const r = await $.process.run(['node', `${home}/.claude/rinnegan/open-items.js`, await $.session.cwd()], { timeoutMs: 10_000 }).catch(() => null)
  try {
    const list = JSON.parse(r?.stdout ?? '').items
    return Array.isArray(list) ? await checked($, list) : null
  } catch { return null }
}

// Every other project's open items (`open-items.js --others`), each id prefixed with its
// project so two projects' ids never collide. null when the read fails, so refresh keeps the
// last list instead of reading every item as gone, and so finished. `here` is the session's own
// project, which the list leaves out.
async function otherItems($: EngineInterface): Promise<{ here: string | null; items: OpenItem[] } | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const r = await $.process.run(['node', `${home}/.claude/rinnegan/open-items.js`, '--others', await $.session.cwd()], { timeoutMs: 10_000 }).catch(() => null)
  try {
    const out = JSON.parse(r?.stdout ?? '')
    if (!Array.isArray(out.others)) return null
    const items = await checked($, out.others.flatMap((o: { project: string; items: OpenItem[] }) =>
      o.items.map(i => ({ ...i, id: `${o.project}:${i.id}`, project: String(o.project) }))))
    return { here: typeof out.project === 'string' ? out.project : null, items }
  } catch { return null }
}

// Every client's context/status.md lines (`client-status.js --items`), as to-dos marked
// `client`, each under its project card (a company's own open-items list, else the client):
// the ones `mine` go to To-Do, the rest to Other projects. No check: a line leaves when
// status.md loses it. null when the read fails, so refresh keeps the last lines instead of
// reading every one as gone, and so finished.
async function clientItems($: EngineInterface): Promise<{ here: string | null; items: OpenItem[]; mine: Set<string> } | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const r = await $.process.run(['node', `${home}/.claude/rinnegan/client-status.js`, '--items', await $.session.cwd()], { timeoutMs: 10_000 }).catch(() => null)
  try {
    const out = JSON.parse(r?.stdout ?? '')
    if (!Array.isArray(out.items)) return null
    const list = out.items as (OpenItem & { note?: unknown; mine?: unknown })[]
    const items = list.map(i => ({
      id: String(i.id), text: String(i.text), state: 'todo' as const, priority: asPriority(i.priority),
      project: String(i.project), client: true, ...(typeof i.note === 'string' ? { note: i.note } : {}),
    }))
    return { here: typeof out.project === 'string' ? out.project : null, items, mine: new Set(list.filter(i => i.mine === true).map(i => String(i.id))) }
  } catch { return null }
}

// This folder's mail sources with mail not yet filed (`triage.js pending <cwd>`): a client's one
// source shows in its top folder and every project folder. Read-only. null when the read fails, so
// refresh keeps the last line instead of hiding it.
async function newMailItems($: EngineInterface): Promise<NewMail | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const r = await $.process.run(['node', `${home}/.claude/triage/triage.js`, 'pending', await $.session.cwd()], { timeoutMs: 10_000 }).catch(() => null)
  try {
    const out = JSON.parse(r?.stdout ?? '')
    if (!Array.isArray(out.mail)) return null
    return {
      projects: (out.mail as { name?: unknown; emails?: unknown }[]).map(m => ({ name: String(m.name), emails: Number(m.emails) || 0 })),
      check: ['ok', 'stale', 'failed'].includes(out.mailCheck) ? out.mailCheck : null,
    }
  } catch { return null }
}

// The band's mail-check warning: a count that is not fresh is never shown as "no new mail".
function mailWarning(m: NewMail): string | null {
  return m.check === 'stale' || m.check === 'failed' ? 'Mail check not answering — see ~/.claude/mailbrief/README.md' : null
}

// The band's one triage line: the mail not yet filed, per mail source (one per client). One source
// reads `<name> · N new`; several name each one's count. A count from a mail check that is not fresh is
// left out (mailWarning says so instead).
function triageLine(m: NewMail): string | null {
  if (mailWarning(m)) return null
  const due = m.projects.filter(p => p.emails > 0)
  if (!due.length) return null
  const what = due.length === 1 ? `${due[0]!.name} · ${due[0]!.emails} new` : due.map(p => `${p.name} ${p.emails}`).join(' · ')
  return `Triage · ${what} — run /triage`
}

// Drafted meetings this folder shows (`triage.js meetings pending <cwd>`): its client's, and
// every one with no client, plus the calls still waiting for their video. Read-only. null when the read fails, so refresh keeps the last lines.
async function meetingItems($: EngineInterface): Promise<MeetingDue[] | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const r = await $.process.run(['node', `${home}/.claude/triage/triage.js`, 'meetings', 'pending', await $.session.cwd()], { timeoutMs: 10_000 }).catch(() => null)
  try {
    const out = JSON.parse(r?.stdout ?? '')
    if (!Array.isArray(out.meetings)) return null
    const waiting = (Array.isArray(out.waiting) ? out.waiting : []) as { folder?: unknown; name?: unknown }[]
    return [...(out.meetings as { folder?: unknown; client?: unknown; project?: unknown }[]).map(m => ({
      folder: String(m.folder),
      client: typeof m.client === 'string' ? m.client : null,
      project: typeof m.project === 'string' ? m.project : null,
    })), ...waiting.map(m => ({ folder: String(m.folder), client: null, project: null, waiting: String(m.name) }))]
  } catch { return null }
}

// The band's meeting words: matched meetings by their project (else client), and a second line
// for the ones with no client, which /triage asks about. A third names the calls whose video is missing.
function meetingLines(m: MeetingDue[]): string[] {
  const counts = new Map<string, number>()
  for (const x of m) if (x.client) counts.set(x.project ?? x.client, (counts.get(x.project ?? x.client) ?? 0) + 1)
  const n = (k: number) => `${k} meeting${k === 1 ? '' : 's'}`
  const ready = [...counts].map(([name, k]) => (counts.size === 1 ? `${name} · ${n(k)}` : `${name} ${k}`)).join(' · ')
  const loose = m.filter(x => !x.client && !x.waiting).length
  const waiting = m.flatMap(x => (x.waiting ? [x.waiting] : []))
  return [
    ...(ready ? [`Meeting ready · ${ready} — run /triage`] : []),
    ...(loose ? [`${loose === 1 ? 'Meeting needs' : `${loose} meetings need`} a client — run /triage`] : []),
    ...(waiting.length ? [`${waiting.length === 1 ? 'Meeting waiting for its video' : `${waiting.length} meetings waiting for their video`} · ${waiting.join(' · ')} — is the laptop on?`] : []),
  ]
}

// How many subagents and background commands run now: the transcript's runs (read at each
// refresh), a subagent's state taken from what was seen live where that is newer, plus a live
// subagent the transcript has not shown yet. The same join the Subagents card draws.
async function active($: EngineInterface): Promise<{ agents: number; commands: number }> {
  const rs = (await read($, runs)) ?? []
  const seen = new Map((await read($, live)).map(a => [a.use, a]))
  let agents = 0
  for (const r of rs) {
    if (r.kind !== 'agent') continue
    const l = seen.get(r.use)
    seen.delete(r.use)
    if ((r.state !== 'running' ? r.state : l?.status ?? 'running') === 'running') agents++
  }
  for (const l of seen.values()) if (l.status === 'running') agents++
  return { agents, commands: rs.filter(r => r.kind === 'bash' && r.state === 'running').length }
}

// Runs each item's `check` (in parallel, capped by CHECK_TIMEOUT_MS); exit 0 reads as done.
async function checked($: EngineInterface, list: (OpenItem & { check?: unknown })[]): Promise<OpenItem[]> {
  const done = await Promise.all(list.map(async i =>
    typeof i.check === 'string' && i.check.trim() !== '' &&
    (await $.process.run(['bash', '-c', i.check], { timeoutMs: CHECK_TIMEOUT_MS }).catch(() => null))?.exitCode === 0))
  return list.map((i, n) => ({
    id: String(i.id),
    text: String(i.text),
    state: done[n] ? 'done' : i.state === 'doing' ? 'doing' : 'todo',
    priority: asPriority(i.priority),
    ...(i.project ? { project: i.project } : {}),
    ...(i.working === true ? { working: true } : {}),
  }))
}

// Each current Health problem as a live to-do: never saved; once it clears, refresh moves it to finished.
// A guard crash, security and a failed recall are critical; Systems and preflight high.
const ALERT_PRIORITY: Record<string, Priority> = { security: 'critical', preflight: 'high', update: 'low', other: 'medium' }
function healthItems(h: Health | null): OpenItem[] {
  if (!h) return []
  const item = (id: string, text: string, priority: Priority, verb = 'Investigate'): OpenItem => ({ id: `health-${id}`, text: `${verb}: ${text}`, state: 'todo', priority, health: true })
  const out: OpenItem[] = []
  h.crashes.forEach(c => out.push(item(`crash-${c.hook}`, crashText(c), c.atStart ? 'high' : 'critical')))
  if (h.recall === 'failed') out.push(item('recall', 'rinnegan recall failed on the last prompt', 'critical'))
  if (h.gate) out.push(item('recall-gate', `rinnegan recall fell back to the closeness gate on the last ${GATE_RUN} prompts (Haiku check not answering)`, 'high'))
  if (!systemsOk(h.systems)) out.push(item('systems', h.systems!.replace(' | ', ' · '), 'high'))
  // A reminder's text counts days; its id leaves the count out, so a new day is not a finished item.
  h.alerts.forEach(a => out.push(a.kind === 'reminder'
    ? item(`reminder-${a.text.slice(8).replace(/\d+ days?/, '')}`, a.text.slice(8), 'low', 'Reminder')
    : a.kind === 'update'
    ? item('update', a.text.replace(/^UPDATE: /, ''), 'low', 'Setup update')
    : item(`${a.kind}-${a.text}`, a.text.replace(/^(SECURITY|HEALTH): /, ''), ALERT_PRIORITY[a.kind] ?? 'medium')))
  return out
}

// Files tab: one folder of the home folder at a time, by its path under HOME ('' is the top).
// Build and cache folders are left out, and so are dot files; dotfolders (.claude) stay.
const NOISE = new Set(['node_modules', '.git', '.next', '.cache', '.npm', '.turbo', '__pycache__', '.venv', '.pytest_cache', '.vscode-server'])
// Shown by name, never previewed: env files, keys, credentials, anything under .ssh.
const SECRET = /^\.env\b|\.env$|\.(pem|key|p12|pfx|kdbx)$|^id_(rsa|ed25519|ecdsa|dsa)|credential|secret|token|^\.(npmrc|netrc|pgpass)$/i
const isSecret = (dir: string, name: string) => SECRET.test(name) || dir.split('/').includes('.ssh')
const READ_MAX = 4 * 1024 * 1024 // $.fs.read rejects a file past 4 MiB
const PREVIEW_CHARS = 100_000 // what one Code element draws at most
const under = (home: string, dir: string) => (dir ? `${home}/${dir}` : home)
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`)
// An image is drawn as a data URL inside an Svg, whose source holds at most SVG_MAX characters:
// base64 takes 4 characters per 3 bytes, less room for the wrapper.
const SVG_MAX = 131_072
const IMAGE_MAX = Math.floor((SVG_MAX - 512) * 3 / 4)
// A larger image is shrunk by scripts/thumb/thumb.js (sharp) to fit IMAGE_MAX; it decodes the
// whole image, and tries smaller sizes and qualities until one fits, so a dense one takes longest.
const THUMB_TIMEOUT_MS = 30_000
const svgImage = (w: number, h: number, mime: string, base64: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image width="${w}" height="${h}" href="data:${mime};base64,${base64}"/></svg>`
const IMAGE_TYPES: Record<string, string> ={ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }

// An image's pixel size from its header; null when the header is not one we read.
function imageSize(b: Uint8Array, ext: string): { w: number; h: number } | null {
  const be16 = (i: number) => (b[i] << 8) | b[i + 1]
  const le16 = (i: number) => b[i] | (b[i + 1] << 8)
  const be32 = (i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)
  if (ext === 'png' && b.length >= 24) return { w: be32(16), h: be32(20) }
  if (ext === 'gif' && b.length >= 10) return { w: le16(6), h: le16(8) }
  if (ext === 'jpg' || ext === 'jpeg') {
    // Walk the markers to the first start-of-frame (C0-CF, less C4, C8 and CC).
    for (let i = 2; i + 9 < b.length; i += 2 + be16(i + 2)) {
      if (b[i] !== 0xff) return null
      const m = b[i + 1]
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: be16(i + 7), h: be16(i + 5) }
    }
    return null
  }
  if (ext === 'webp' && b.length >= 30) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15])
    if (kind === 'VP8X') return { w: 1 + le24(24), h: 1 + le24(27) }
    if (kind === 'VP8 ') return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff }
    if (kind === 'VP8L') { const n = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0; return { w: (n & 0x3fff) + 1, h: ((n >>> 14) & 0x3fff) + 1 } }
  }
  if (ext === 'svg') {
    const tag = String.fromCharCode(...b.slice(0, 4096)).match(/<svg\b[^>]*>/i)?.[0] ?? ''
    const vb = tag.match(/viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
    const w = parseFloat(tag.match(/\bwidth\s*=\s*["']([\d.]+)(px)?["']/i)?.[1] ?? vb?.[1] ?? '')
    const h = parseFloat(tag.match(/\bheight\s*=\s*["']([\d.]+)(px)?["']/i)?.[1] ?? vb?.[2] ?? '')
    if (w > 0 && h > 0) return { w, h }
  }
  return null
}

async function listFolder($: EngineInterface, dir: string): Promise<Files> {
  const home = (await $.env.get('HOME')) ?? ''
  const abs = under(home, dir)
  try {
    const entries: FileEntry[] = []
    let hidden = 0
    for (const r of await $.fs.list(abs)) {
      // A link is listed as `other`: show what it leads to, and leave out one that leads nowhere.
      const s = r.kind === 'other' ? await $.fs.stat(`${abs}/${r.name}`).catch(() => null) : r
      const kind = s?.kind
      if (!s || NOISE.has(r.name) || (kind !== 'dir' && kind !== 'file') || (kind === 'file' && r.name.startsWith('.'))) { hidden++; continue }
      entries.push({ name: r.name, kind, size: s.size, mtimeMs: s.mtimeMs, secret: kind === 'file' && isSecret(dir, r.name) })
    }
    // Plain folders, then dotfolders, then files, each by name.
    const rank = (e: FileEntry) => (e.kind === 'file' ? 2 : e.name.startsWith('.') ? 1 : 0)
    entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    return { dir, entries, hidden, error: null }
  } catch (err) {
    return { dir, entries: [], hidden: 0, error: err instanceof Error ? err.message : String(err) }
  }
}

async function readPreview($: EngineInterface, dir: string, e: FileEntry): Promise<Preview> {
  const path = dir ? `${dir}/${e.name}` : e.name
  const says = (note: string): Preview => ({ path, text: null, note })
  if (isSecret(dir, e.name)) return says('Secret file: preview is off for env files, keys and credentials.')
  const home = (await $.env.get('HOME')) ?? ''
  const abs = under(home, path)
  const ext = e.name.toLowerCase().split('.').pop() ?? ''
  const mime = IMAGE_TYPES[ext]
  if (mime) {
    if (e.size > IMAGE_MAX) {
      const r = await $.process.run(['node', `${home}/.claude/scripts/thumb/thumb.js`, abs, String(IMAGE_MAX)], { timeoutMs: THUMB_TIMEOUT_MS }).catch(() => null)
      let t: { mime: string; w: number; h: number; srcW: number; srcH: number; base64: string } | null = null
      try { t = r?.exitCode === 0 ? JSON.parse(r.stdout) : null } catch {}
      if (!t) return says(`Could not shrink this image to preview it (${fmtBytes(e.size)}): ${r ? r.stderr.trim().split('\n')[0] || `exit ${r.exitCode}` : 'it did not finish'}`)
      return { path, text: null, note: `${t.srcW} × ${t.srcH} px · ${fmtBytes(e.size)} · shown at ${t.w} × ${t.h}`, image: svgImage(t.w, t.h, t.mime, t.base64) }
    }
    try {
      const { base64 } = await $.fs.read(abs, { as: 'bytes' })
      const size = imageSize(Uint8Array.fromBase64(base64), ext)
      const { w, h } = size ?? { w: 400, h: 300 } // unread header: a 4:3 box, the picture fitted inside
      return { path, text: null, note: size ? `${w} × ${h} px · ${fmtBytes(e.size)}` : fmtBytes(e.size), image: svgImage(w, h, mime, base64) }
    } catch (err) {
      return says(`Could not read it: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (e.size > READ_MAX) return says('Too big to preview (over 4 MiB).')
  try {
    const text = await $.fs.read(abs)
    if (text.slice(0, 8000).includes('\u0000')) return says('Binary file: no preview.')
    if (!text) return says('Empty file.')
    // Code draws tab and newline as its only control characters.
    const clean = text.slice(0, PREVIEW_CHARS).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    return { path, text: clean, note: text.length > PREVIEW_CHARS ? `Showing the first ${PREVIEW_CHARS.toLocaleString('en-US')} characters.` : '' }
  } catch (err) {
    return says(`Could not read it: ${err instanceof Error ? err.message : String(err)}`)
  }
}

// Opening a folder clears the preview; a refresh relists the shown one and keeps it.
async function openFolder($: EngineInterface, dir: string) {
  const f = await listFolder($, dir)
  await update($, files, () => f)
  await update($, preview, () => null)
}

// One refresh at a time: a call mid-refresh (a turn ending during /console) shares the running one.
// An item shown last time that is gone now (a Health problem cleared, or /digest dropped it)
// joins finished as done; one that comes back leaves finished. A client line that is gone is
// dropped, never ticked: its id is its text, so a reworded line and a finished one look the same.
let running: Promise<void> | null = null
function refresh($: EngineInterface) {
  running ??= (async () => {
    const home = (await $.env.get('HOME')) ?? ''
    const [, h, l, o, c] = await Promise.all([
      scan($).then(t => update($, todo, () => t)),
      checkHealth($),
      openItems($),
      otherItems($),
      clientItems($),
      sessionRuns($, home).then(r => r
        ? Promise.all([update($, runs, () => r.runs), update($, connectors, () => r.connectors), update($, skills, () => r.skills), update($, runsUnread, () => false)])
        : update($, runsUnread, () => true)),
      sessionUsage($, home).then(u => u && update($, usage, () => u)), // a failed read keeps the last
      brainCount($, home).then(b => b && update($, brain, () => b)),
      newMailItems($).then(m => m && update($, newMail, () => m)), // a failed read keeps the last
      meetingItems($).then(m => m && update($, meetings, () => m)),
      read($, tab).then(async v => {
        if (v !== 'files') return
        const f = await listFolder($, (await read($, files))?.dir ?? '')
        await update($, files, () => f)
      }),
    ])
    // Client lines join both lists: the session's own client's To-Do, the rest Other projects.
    // Each source that failed to read keeps its last rows.
    const tagged = o?.here ?? c?.here
    if (tagged) await update($, folderTag, () => tagged) // a failed read keeps the last
    const prevItems = (await read($, items)) ?? []
    const shown = (await read($, elsewhere)) ?? []
    const here = c ? c.items.filter(i => c.mine.has(i.id)) : prevItems.filter(i => i.client)
    const away = c ? c.items.filter(i => !c.mine.has(i.id)) : shown.filter(i => i.client)
    // An item that left the list is finished, unless it left because the session moved into
    // its project: then To-Do shows it, and it is dropped here rather than ticked.
    if (o || c) {
      const own = new Set([o?.here, c?.here].filter(Boolean))
      const next = [...(o ? o.items : shown.filter(i => !i.client)), ...away]
      const current = new Set([...next, ...here].map(i => i.id)) // a line moved into To-Do is not finished
      const left = shown.filter(i => !current.has(i.id) && !own.has(i.project) && !i.client).map(i => ({ ...i, state: 'done' as const }))
      const leftIds = new Set(left.map(i => i.id))
      await update($, elsewhereDone, f => [...f.filter(i => !current.has(i.id) && !leftIds.has(i.id) && !own.has(i.project)), ...left])
      await update($, elsewhere, () => next)
    }
    const kept = [...(l ?? prevItems.filter(i => !i.client)), ...here] // a failed read keeps the last list
    const before = [...healthItems(await read($, health)), ...((await read($, items)) ?? [])]
    const ids = new Set([...healthItems(h), ...kept].map(i => i.id))
    const gone = before.filter(i => !ids.has(i.id) && !i.client).map(i => ({ ...i, state: 'done' as const }))
    const goneIds = new Set(gone.map(i => i.id))
    await update($, finished, f => [...f.filter(i => !ids.has(i.id) && !goneIds.has(i.id)), ...gone])
    await update($, health, () => h)
    await update($, items, () => kept)
  })().finally(() => { running = null })
  return running
}

// While a security alert is open, a main turn's end rebuilds the security results (network:
// osv.dev, npm), so a fix made in that turn clears its to-do now, not at the daily refresh.
// It takes security-check.js's own lock (set -C creates it only if absent), and --refresh
// removes it when done; a held lock means a refresh is already running, so this one skips.
let rechecking: Promise<void> | null = null
function recheckSecurity($: EngineInterface) {
  rechecking ??= (async () => {
    if (!(await read($, health))?.alerts.some(a => a.kind === 'security')) return
    const home = (await $.env.get('HOME')) ?? ''
    const r = await $.process.run(
      ['bash', '-c', 'set -C; { : > "$1"; } 2>/dev/null || exit 3; exec node "$2" --refresh', '_', `${home}/.claude/cache/security/refresh.lock`, `${home}/.claude/hooks/security-check.js`],
      { timeoutMs: SECURITY_REFRESH_TIMEOUT_MS },
    ).catch(() => null)
    if (r?.exitCode === 0) await refresh($)
  })().finally(() => { rechecking = null })
  return rechecking
}

const open = ($: EngineInterface) => $.ui.open({ id: PANE, title: 'Console' })

export const register: Register = on => {
  // The session is ending: clear the to-do it marked as being worked on, so no other
  // session's Console keeps spinning it.
  on('session.end', async ($, e, next) => {
    const home = (await $.env.get('HOME')) ?? ''
    await $.process.run(['node', `${home}/.claude/rinnegan/open-items.js`, '--clear', await $.session.id()], { timeoutMs: 10_000 }).catch(() => null)
    return next(e)
  })

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    void open($) // first, so Console is the first tab
    await $.command.register({ name: 'console', description: 'Open the Console panel' })
    // Moves the running subagents' clocks; does nothing while none runs.
    $.clock.every(TICK_MS, () => {
      void (async () => {
        if (!(await read($, live)).some(a => a.status === 'running')) return
        const at = await $.clock.now()
        await update($, now, () => at)
      })()
    })
    void refresh($)
    return result
  })

  on('command.run', { command: 'console' }, async $ => {
    await refresh($)
    await open($)
    return { text: 'Console panel opened.' }
  })

  // Remember when each prompt went out, so the recall check knows which run to expect.
  on('prompt.submit', async ($, e, next) => {
    await update($, promptAt, () => Date.now())
    return next(e)
  })

  // A subagent starts: one live row, keyed by its tool-use id (the transcript's key too).
  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.deny !== undefined) return started
    const at = await $.clock.now()
    const row: LiveAgent = {
      use: e.tool_use_id, agentId: started.agentId, type: e.subagentType, description: e.description, model: started.model,
      status: 'running', startedAt: at, contextTokens: 0, contextMax: windowOf(started.model), tokens: 0, costUsd: 0, steps: 0,
    }
    await update($, live, l => [...l.filter(a => a.use !== row.use), row].slice(-LIVE_MAX))
    await update($, now, () => at)
    return started
  })

  // Each model request a subagent makes: its context, tokens and cost so far.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    const u = result.usage
    if (!e.agentId || !u) return result
    const model = u.model || e.model
    await update($, live, l => l.map((a): LiveAgent => a.agentId !== e.agentId ? a : {
      ...a, model, effort: typeof e.effort === 'string' ? e.effort : a.effort, status: 'running', endedAt: undefined,
      contextTokens: promptOf(u) + (u.output_tokens || 0), contextMax: windowOf(model),
      tokens: a.tokens + promptOf(u) + (u.output_tokens || 0), costUsd: a.costUsd + costOf(model, u), steps: a.steps + 1,
    }))
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) {
      // A subagent's turn ended: done on an answer, failed otherwise. Its tokens stay as summed.
      const at = await $.clock.now()
      await update($, live, l => l.map((a): LiveAgent => a.agentId !== e.agentId ? a : { ...a, status: e.reason === 'answer' ? 'done' : 'failed', endedAt: at }))
      await update($, now, () => at)
    }
    void refresh($).then(() => (e.agentId ? undefined : recheckSecurity($)))
    return result
  })

  // The band above the prompt: while anything runs, a pulsing green dot and what runs; while this
  // folder's project has mail not yet filed, an amber diamond and one "Triage" line. The
  // desktop app draws no hint line under the prompt, so the band is the place they show. A
  // survey owns the band; with neither line the band is left to the plugins beneath.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { agents, commands } = await active($)
    const mailNow = await read($, newMail)
    const due = triageLine(mailNow)
    const meet = meetingLines(await read($, meetings))
    const warn = mailWarning(mailNow)
    if (agents + commands === 0 && !due && meet.length === 0 && !warn) return next(e)
    const below = await next(e) // another plugin's band, drawn under these lines
    const els = $.ui.resolve(e)
    const { Box, Text } = els
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : null // the terminal draws no images
    const what = [agents && `${agents} ${agents === 1 ? 'subagent' : 'subagents'}`, commands && `${commands} ${commands === 1 ? 'command' : 'commands'}`].filter(Boolean).join(' · ')
    return (
      <Box flexDirection="column">
        {agents + commands > 0 && (
          <Box flexDirection="row" alignItems="center" gap={1}>
            {Svg ? <Svg source={RUN_DOT.on} alt="Running" /> : <Text color={INK.A}>●</Text>}
            <Text dimColor>{`${what} running`}</Text>
          </Box>
        )}
        {due && (
          <Box flexDirection="row" alignItems="center" gap={1}>
            {Svg ? <Svg source={TRIAGE_MARK} alt="Triage" /> : <Text color={INK.M}>◆</Text>}
            <Text color={INK.M}>{due}</Text>
          </Box>
        )}
        {meet.map(line => (
          <Box key={line} flexDirection="row" alignItems="center" gap={1}>
            {Svg ? <Svg source={TRIAGE_MARK} alt={line.includes(' waiting for ') ? 'Meeting waiting' : 'Meeting ready'} /> : <Text color={INK.M}>◆</Text>}
            <Text color={INK.M}>{line}</Text>
          </Box>
        ))}
        {warn && (
          <Box flexDirection="row" alignItems="center" gap={1}>
            {Svg ? <Svg source={TRIAGE_MARK} alt="Mail check" /> : <Text color={INK.M}>◆</Text>}
            <Text color={INK.M}>{warn}</Text>
          </Box>
        )}
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    // Decide by surface: resolve() can hand over an element its surface draws as nothing.
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : null // the terminal draws no images
    const hp = await read($, health)
    const issues = problems(hp)
    const shut = await read($, folded)
    const openedIds = await read($, opened)
    const isFolded = (id: string) => (shutByDefault(id) ? !openedIds.includes(id) : shut.includes(id))
    const toggle = (id: string) => () => void (shutByDefault(id) ? update($, opened, l => flip(l, id)) : update($, folded, l => flip(l, id)))

    const img = (source: string, alt: string) => Svg && <Svg source={source} alt={alt} />
    // A header count as an outlined rounded pill; colored text on the terminal.
    const pill = (text: string, color: string) =>
      Svg ? <Svg source={groupPill(text, color)} alt={text} /> : <Text size="footnote" weight="semibold" color={INK[color]}>{text}</Text>
    // Rounded fill: a round border drawn in the fill's own color (no corner-radius prop exists).
    const roundFill = (color: string) => (e.surface === 'terminal' ? {} : ({ backgroundColor: color, borderStyle: 'round', borderColor: color } as const))
    // A rounded outlined box; filled on graphical surfaces, a dim outline on the terminal.
    // lg/md inner spacing keeps content off the box edges.
    const framed = (fill?: string) => ({ borderStyle: 'round', paddingX: 'lg', paddingY: 'md', ...(e.surface === 'terminal' ? { borderDimColor: true } : { borderColor: OUTLINE, ...(fill ? { backgroundColor: fill } : {}) }) } as const)

    // The pane frame is the app's; this fills Console's own area (not the terminal's cells).
    const page = (...body: RenderChildren[]) => (
      <Box flexDirection="column" gap="md" {...roundFill(BG)} {...(e.surface === 'terminal' ? {} : { height: '100%', paddingX: 'xl', paddingY: 'lg' } as const)}>
        {body}
      </Box>
    )
    const flip = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])

    // Health, under Git changes: Server first, always shown (display only, never a problem),
    // then one card per category, each shown only when it holds a problem: System (Systems row not OK), Hooks (a guard crashed this
    // session, or recall failed on the last prompt), then Preflight, Security and Other.
    const recall = hp?.recall ?? 'unknown'
    const dot = (color: string | undefined) => <Text color={color} dimColor={!color}>●</Text>
    const status = (hook: string, value: string, color: string | undefined) => (
      <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
        <Box flexDirection="row" gap={1} flexShrink={1}>
          <Text mono dimColor>{hook}</Text>
          <Text>{value}</Text>
        </Box>
        {dot(color)}
      </Box>
    )
    const line = (text: string, color: string | undefined) => (
      <Box flexDirection="row" alignItems="center" gap={1}>
        {dot(color)}
        <Text wrap="wrap">{text.replace(/^(SECURITY|HEALTH|UPDATE): /, '')}</Text>
      </Box>
    )
    const card = (id: string, label: string, color: string, rows: RenderChildren[]) => {
      const isShut = shut.includes(`health-${id}`)
      const title = `${label} (${rows.length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, color)} alt={title} /> : <Text weight="semibold" color={INK[color]}>{title}</Text>}
            <Button key={`health-${id}`} plain dimColor onPress={() => void update($, folded, l => flip(l, `health-${id}`))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && rows}
        </Box>
      )
    }
    // This computer: one rounded card like the other categories, its pill folding Disk and Memory
    // tiles side by side and a Last saved tile, each outlined inside it. A bar is one Svg stretched to its slot at a fixed pixel height;
    // the terminal gets the status line's ten-dot bar instead.
    const bar = (pct: number) => Svg
      ? <Svg source={meter(pct)} alt={`${pct}%`} height={6} />
      : <Text color={pctInk(pct)}>{'●'.repeat(Math.round(pct / 10))}<Text dimColor>{'○'.repeat(10 - Math.round(pct / 10))}</Text></Text>
    // pct null: no bar (a count, not a fill).
    const tile = (label: string, glyph: string, pct: number | null, value: string, note: string, width = '50%') => (
      <Box flexDirection="column" gap="xs" flexGrow={1} width={width} {...framed()}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Text size="footnote" dimColor>{label}</Text>
          {img(icon(glyph, INK.R!, 18), label)}
        </Box>
        <Text size="title" weight="bold">{value}</Text>
        {pct !== null && bar(pct)}
        <Text size="footnote" dimColor>{note}</Text>
      </Box>
    )
    const serverTiles = (s: Server | null, saved: string | null) => {
      const isShut = shut.includes('health-server')
      return (
        <Box flexDirection="column" gap="sm" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill('This computer', 'R')} alt="This computer" /> : <Text weight="semibold" color={INK.R}>This computer</Text>}
            <Button key="health-server" plain dimColor onPress={() => void update($, folded, l => flip(l, 'health-server'))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && s && (
            <Box flexDirection="row" gap="sm">
              {tile('DISK USAGE', PATHS.disk, s.disk, `${s.disk.toFixed(1)}%`, `${(s.disk * Number(s.diskGB) / 100).toFixed(1)} / ${s.diskGB} GB${s.drive && ` on ${s.drive}`}`)}
              {tile('MEMORY', PATHS.memory, s.memory, `${s.memory}%`, 'RAM utilization')}
            </Box>
          )}
          {!isShut && saved && (
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" {...framed()}>
              <Box flexDirection="column" gap="xs">
                <Box flexDirection="row" alignItems="center" gap={1}>
                  {img(icon(PATHS.brain, INK.G!, 18), 'Last saved')}
                  <Text size="heading" weight="semibold">Last Saved to Memory</Text>
                </Box>
                <Text size="footnote" dimColor>Type /digest to save this session</Text>
              </Box>
              <Text size="title" weight="bold">{saved}</Text>
            </Box>
          )}
        </Box>
      )
    }
    const alertsOf = (kind: string) => (hp ? hp.alerts.filter(a => a.kind === kind) : [])
    const healthBox = (
      <Box flexDirection="column" gap="sm" {...framed(SECTION)}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap={1}>
            {img(icon(PATHS.shield, issues > 0 ? INK.D! : INK.A!, 18), 'Health')}
            <Text size="heading" weight="bold">Health</Text>
          </Box>
          {hp && pill(issues > 0 ? `${issues} ${issues === 1 ? 'problem' : 'problems'}` : 'All clear', issues > 0 ? 'D' : 'A')}
        </Box>
        {!hp && <Text dimColor>Checking…</Text>}
        {hp && (hp.server || hp.saved) && serverTiles(hp.server, hp.saved)}
        {/* System and Hooks show only when they hold a problem; healthy reads as "All clear". */}
        {hp && !systemsOk(hp.systems) && card('system', 'System', 'R', [
          status('rinnegan-session.sh', hp.systems!.replace(/^Systems /, '').replace(' | ', ' · '), INK.D),
        ])}
        {hp && (recall === 'failed' || hp.gate || hp.crashes.length > 0) && card('hooks', 'Hooks', '?', [
          ...hp.crashes.map(c => line(crashText(c), INK.D)),
          ...(recall === 'failed' ? [status('rinnegan-prompt.sh', 'Failed on last prompt', INK.D)] : []),
          ...(hp.gate ? [status('reactive.js', `Haiku check missed the last ${GATE_RUN} prompts; recall fell back to the closeness gate`, INK.D)] : []),
        ])}
        {KINDS.filter(k => alertsOf(k.kind).length > 0).map(k =>
          card(k.kind, k.label, k.color, alertsOf(k.kind).map(a => line(a.text.replace(/^REMIND: /, ''), INK[k.color]))))}
      </Box>
    )

    const t = await read($, todo)
    // Where you are working: the project tag open-items.js gives this folder (a client folder
    // inside the clients repo is its company, not "clients"), else the repo's name, else the
    // folder's own name. It stands in for the retired filesystem status entry's directory.
    const project = (await read($, folderTag)) ?? t?.here?.name ?? base(await $.session.cwd())

    // To-Do: this project's open items, read-only (/digest keeps the list), plus each current
    // Health problem as a live item (healthItems). A header with the project's name and the
    // open count, a divider, then one card per priority that holds items (Critical, High,
    // Medium, Low, Pending: pill and fold arrow like the git groups, `prio-<id>` in console.folded).
    // A row is a status circle, an icon (a red shield for a Health item, a grey clipboard for a
    // saved one) and the goal. A finished item is
    // ticked, struck through and last in its card; the counts leave it out.
    const list = await read($, items)
    const all = list ? [...healthItems(hp), ...list, ...(await read($, finished))] : null
    const open = all ? all.filter(i => i.state !== 'done').length : 0
    const GLYPH = { todo: '○', doing: '◉', done: '✔' } as const
    const prioCard = (p: (typeof PRIORITIES)[number], rows: OpenItem[]) => {
      const isShut = isFolded(`prio-${p.id}`)
      const title = `${p.label} (${rows.filter(i => i.state !== 'done').length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, p.color)} alt={title} /> : <Text weight="semibold" color={INK[p.color]}>{title}</Text>}
            <Button key={`prio-${p.id}`} plain dimColor onPress={toggle(`prio-${p.id}`)}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && [...rows.filter(i => i.state !== 'done'), ...rows.filter(i => i.state === 'done')].map(i => itemRow(i))}
        </Box>
      )
    }
    // chip: end the row with its priority as a code chip (Other projects, where cards are projects).
    const itemRow = (item: OpenItem, chip = false) => {
      const p = PRIORITIES.find(x => x.id === item.priority)!
      // A note: overdue red, a deadline yellow, a wait's start grey.
      const noteColor = item.note === 'overdue' ? 'D' : item.note?.startsWith('due') ? 'M' : 'G'
      return (
        <Box key={`item-${item.id}`} flexDirection="row" alignItems="center" gap={1}>
          {item.working && item.state !== 'done'
            ? (Svg ? <Svg source={SPIN} alt="working" /> : <Text color={ORANGE}>◌</Text>)
            : Svg ? <Svg source={CIRCLE[item.state]} alt={item.state} /> : <Text color={item.state === 'doing' ? ORANGE : item.state === 'done' ? INK.A : undefined} dimColor={item.state === 'todo'}>{GLYPH[item.state]}</Text>}
          {item.health
            ? (Svg ? <Svg source={icon(PATHS.shield, INK.D!, 16)} alt="From Health" /> : <Text color={INK.D}>⚑</Text>)
            : item.client
              ? (Svg ? <Svg source={icon(PATHS.briefcase, INK.R!, 16)} alt="Client task" /> : <Text color={INK.R}>▪</Text>)
              : (Svg ? <Svg source={icon(PATHS.clipboard, '#9ca3af', 16)} alt="Saved item" /> : <Text dimColor>≡</Text>)}
          <Box flexShrink={1} flexGrow={1}>
            {item.state === 'done'
              ? <Text wrap="wrap" strikethrough dimColor>{item.text}</Text>
              : <Text wrap="wrap" weight="semibold">{item.text}</Text>}
          </Box>
          {item.note && item.state !== 'done' && (Svg ? <Svg source={codeChip(item.note, noteColor)} alt={item.note} /> : <Text mono color={INK[noteColor]}>{item.note}</Text>)}
          {chip && (Svg ? <Svg source={codeChip(p.id, p.color)} alt={p.id} /> : <Text mono color={INK[p.color]}>{p.id}</Text>)}
        </Box>
      )
    }
    const todoBox = (
      <Box flexDirection="column" gap="sm" {...framed(SECTION)}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
            {img(icon(PATHS.folder, '#cbd5e1', 18), 'Folder')}
            <Text size="heading" weight="bold" wrap="truncate-end">{project}</Text>
          </Box>
          {open > 0 && pill(`${open} open`, 'M')}
        </Box>
        {Svg ? <Svg source={RULE} alt="" /> : <Text dimColor>{'─'.repeat(Math.max(8, e.props.bodyColumns - 6))}</Text>}
        {!all && <Text dimColor>Checking…</Text>}
        {all && all.length === 0 && <Text dimColor>No open items</Text>}
        {all && all.length > 0 && (
          <Box flexDirection="column" gap="xs">
            {PRIORITIES.map(p => {
              const rows = all.filter(i => i.priority === p.id)
              return rows.length > 0 ? prioCard(p, rows) : null
            })}
          </Box>
        )}
      </Box>
    )

    // Other projects: every other project's open items, read-only, one card per project (blue
    // pill `name (n)`, fold key `other-proj-<name>`), the project holding the most urgent open
    // item first, ties by name. Rows go most urgent first, finished last, each ending in its
    // priority chip. A finished one stays ticked for the session (elsewhereDone). Hidden while no
    // other project holds an item.
    const otherList = await read($, elsewhere)
    const otherAll = otherList ? [...otherList, ...(await read($, elsewhereDone))] : []
    const otherOpen = otherAll.filter(i => i.state !== 'done').length
    const rank = (i: OpenItem) => PRIORITIES.findIndex(p => p.id === i.priority) + (i.state === 'done' ? PRIORITIES.length : 0)
    const projects = [...new Set(otherAll.map(i => i.project ?? ''))]
      .map(name => ({ name, rows: otherAll.filter(i => (i.project ?? '') === name).sort((a, b) => rank(a) - rank(b)) }))
      .sort((a, b) => rank(a.rows[0]!) - rank(b.rows[0]!) || a.name.localeCompare(b.name))
    const projCard = ({ name, rows }: { name: string; rows: OpenItem[] }) => {
      const isShut = isFolded(`other-proj-${name}`)
      const title = `${name} (${rows.filter(i => i.state !== 'done').length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, 'R')} alt={title} /> : <Text weight="semibold" color={INK.R}>{title}</Text>}
            <Button key={`other-proj-${name}`} plain dimColor onPress={toggle(`other-proj-${name}`)}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && rows.map(i => itemRow(i, true))}
        </Box>
      )
    }
    const othersBox = otherAll.length > 0 && (
      <Box flexDirection="column" gap="sm" {...framed(SECTION)}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
            {img(icon(PATHS.folder, INK.R!, 18), 'Folders')}
            <Text size="heading" weight="bold">Other projects</Text>
          </Box>
          {otherOpen > 0 && pill(`${otherOpen} open`, 'M')}
        </Box>
        {Svg ? <Svg source={RULE} alt="" /> : <Text dimColor>{'─'.repeat(Math.max(8, e.props.bodyColumns - 6))}</Text>}
        <Box flexDirection="column" gap="xs">{projects.map(projCard)}</Box>
      </Box>
    )

    const isOpen = await read($, gitOpen)
    const wide = await read($, expanded)
    const cur = t?.here ?? null
    const pending = cur ? cur.staged.length + cur.changed.length + cur.untracked.length + cur.ahead : 0 // only whether anything is pending
    const others = t ? t.others.filter(o => o.changed + o.ahead > 0) : []

    // One group per git area, in its own framed box: a fold header, then one row per file.
    // color: Staged red (D), Changed yellow (M), Untracked violet (?). A Button holds only
    // text, so the rounded pill is an image and the fold arrow after it is the button.
    const group = (id: string, label: string, color: string, items: FileItem[]) => {
      if (items.length === 0) return null
      const isShut = shut.includes(id)
      const isWide = wide.includes(id)
      const title = `${label} (${items.length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, color)} alt={title} /> : <Text weight="semibold" color={INK[color]}>{title}</Text>}
            <Button key={`group-${id}`} plain dimColor onPress={() => void update($, folded, l => flip(l, id))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && (isWide ? items : items.slice(0, SHOWN)).map(f => (
            <Box flexDirection="row" alignItems="center" gap={1}>
              {img(icon(f.path.endsWith('/') ? PATHS.folder : PATHS.file, '#9ca3af', 16), f.path.endsWith('/') ? 'Folder' : 'File')}
              <Text mono wrap="truncate-middle">{f.path}</Text>
            </Box>
          ))}
          {!isShut && items.length > SHOWN && (
            <Button key={`more-${id}`} plain dimColor onPress={() => void update($, expanded, l => flip(l, id))}>
              {isWide ? 'Show fewer' : `+ ${items.length - SHOWN} more`}
            </Button>
          )}
        </Box>
      )
    }

    const gitChanges = (
      <Box flexDirection="column" gap="sm" {...framed(SECTION)}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap={1}>
            {img(icon(PATHS.branch, UNTRACKED, 18), 'Git')}
            <Text size="heading" weight="bold">Git changes</Text>
          </Box>
          <Box flexDirection="row" alignItems="center" gap={1}>
            <Button key="git-toggle" plain dimColor onPress={() => void update($, gitOpen, o => !o)}>{isOpen ? '▾' : '▸'}</Button>
          </Box>
        </Box>
        {isOpen && !t && <Text dimColor>Checking git…</Text>}
        {isOpen && t && !cur && <Text dimColor>No git repo here</Text>}
        {isOpen && cur && pending === 0 && <Text dimColor>Everything is committed and pushed.</Text>}
        {isOpen && cur && pending > 0 && (
          <Box flexDirection="column" gap="xs">
            {group('staged', 'Staged', 'D', cur.staged)}
            {group('changed', 'Changed', 'M', cur.changed)}
            {group('untracked', 'Untracked', '?', cur.untracked)}
            {cur.ahead > 0 && (
              <Text size="footnote" color={INK.M}>↑ {cur.ahead} {cur.ahead === 1 ? 'commit' : 'commits'} not pushed</Text>
            )}
          </Box>
        )}
        {isOpen && others.length > 0 && (() => {
          // Others: the other repos with pending work, a card like the groups above (blue pill).
          const title = `Others (${others.length})`
          const isShut = shut.includes('others')
          return (
            <Box flexDirection="column" gap="xs" {...framed(CARD)}>
              <Box flexDirection="row" alignItems="center" gap="xs">
                {Svg ? <Svg source={groupPill(title, 'R')} alt={title} /> : <Text weight="semibold" color={INK.R}>{title}</Text>}
                <Button key="group-others" plain dimColor onPress={() => void update($, folded, l => flip(l, 'others'))}>{isShut ? '▸' : '▾'}</Button>
              </Box>
              {!isShut && others.map(o => (
                <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                  <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
                    {img(icon(PATHS.folder, '#9ca3af', 16), 'Folder')}
                    <Text wrap="truncate-end">{o.name}</Text>
                  </Box>
                  <Text size="footnote" dimColor>
                    {[o.changed > 0 && `${o.changed} changed`, o.ahead > 0 && `${o.ahead} not pushed`].filter(Boolean).join(' · ')}
                  </Text>
                </Box>
              ))}
            </Box>
          )
        })()}
      </Box>
    )

    // Main / Runs / Files: three buttons above the boxes, the shown one primary, plain labels with
    // no count. The panel API has no tabs element, so the choice is the console.tab value.
    const view = await read($, tab)
    const rs = await read($, runs)
    const unread = await read($, runsUnread)
    // Subagent rows: the transcript's runs (which survive a reload), joined by tool-use id with
    // what was seen live (context, tokens, cost); a live one the transcript has not shown yet is added.
    const seen = new Map((await read($, live)).map(a => [a.use, a]))
    const agentRows: AgentRow[] = [
      ...(rs ?? []).filter(r => r.kind === 'agent').map((r): AgentRow => {
        const l = seen.get(r.use)
        seen.delete(r.use)
        const status = r.state !== 'running' ? r.state : l?.status ?? 'running'
        return {
          id: r.id, type: r.type, description: r.name, model: l?.model || r.model, effort: l?.effort, status,
          startedAt: r.start, endedAt: r.end ?? (status === 'running' ? null : l?.endedAt ?? null),
          contextTokens: l ? l.contextTokens : null, contextMax: l?.contextMax ?? 1_000_000,
          tokens: l ? l.tokens : r.tokens, costUsd: l ? l.costUsd : null, note: r.note,
        }
      }),
      ...[...seen.values()].map((l): AgentRow => ({
        id: `agent-${l.use}`, type: l.type, description: l.description, model: l.model, effort: l.effort, status: l.status,
        startedAt: l.startedAt, endedAt: l.endedAt ?? null, contextTokens: l.contextTokens, contextMax: l.contextMax,
        tokens: l.tokens, costUsd: l.costUsd, note: '',
      })),
    ].sort((x, y) => y.startedAt - x.startedAt)
    const inFlight = agentRows.filter(a => a.status === 'running').length + (rs ?? []).filter(r => r.kind === 'bash' && r.state === 'running').length
    const tabs = (
      <Box flexDirection="row" gap="sm">
        <Button key="tab-main" variant={view === 'main' ? 'primary' : 'secondary'} onPress={() => void update($, tab, () => 'main')}>Main</Button>
        <Button key="tab-runs" variant={view === 'runs' ? 'primary' : 'secondary'} onPress={() => void update($, tab, () => 'runs')}>Runs</Button>
        <Button key="tab-files" variant={view === 'files' ? 'primary' : 'secondary'} onPress={async () => {
          await update($, tab, () => 'files')
          if (!(await read($, files))) await openFolder($, '')
        }}>Files</Button>
      </Box>
    )
    if (view === 'main') return page(tabs, todoBox, othersBox || null, gitChanges, healthBox)

    // Files: one folder of the home folder at a time, headed home (user's call), then
    // the path below it as pressable pieces, a `..` row, folders, then files. A file pressed is
    // previewed in a box under the list, read-only.
    if (view === 'files') {
      const f = await read($, files)
      const pv = await read($, preview)
      const parts = f?.dir ? f.dir.split('/') : []
      const go = (dir: string) => () => void openFolder($, dir)
      const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      const when = (ms: number) => { const d = new Date(ms); return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === new Date().getFullYear() ? '' : ` ${d.getFullYear()}`}` }
      const mark = (paths: string, color: string, alt: string, glyph: string) => (Svg ? img(icon(paths, color, 16), alt) : <Text dimColor>{glyph}</Text>)
      const dirs = f ? f.entries.filter(x => x.kind === 'dir').length : 0
      const row = (x: FileEntry) => {
        const isDir = x.kind === 'dir'
        const id = `file-${f!.dir}/${x.name}`
        const press = isDir
          ? go(f!.dir ? `${f!.dir}/${x.name}` : x.name)
          : async () => {
            // Shown at once while it reads (a large image takes seconds to shrink); a slower
            // result lands only if this file is still the one previewed.
            const path = f!.dir ? `${f!.dir}/${x.name}` : x.name
            await update($, preview, () => ({ path, text: null, note: 'Loading…' }))
            const p = await readPreview($, f!.dir, x)
            await update($, preview, cur => (cur?.path === path ? p : cur))
          }
        return (
          <Box key={id} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
              {isDir ? mark(PATHS.folder, INK.R, 'Folder', '▸') : x.secret ? mark(PATHS.lock, INK.M, 'Secret file', '■') : mark(PATHS.file, '#9ca3af', 'File', '·')}
              <Button key={id} plain onPress={press}>{x.name}</Button>
            </Box>
            {!isDir && <Text size="footnote" dimColor>{fmtBytes(x.size)} · {when(x.mtimeMs)}</Text>}
          </Box>
        )
      }
      const listBox = (
        <Box flexDirection="column" gap="xs" {...framed(SECTION)}>
          <Box flexDirection="row" alignItems="center" gap={1}>
            {img(icon(PATHS.folder, INK.R, 18), 'Folder')}
            <Text size="heading" weight="bold">home</Text>
            {f && !f.error && pill(`${dirs} folders · ${f.entries.length - dirs} files`, 'G')}
          </Box>
          {parts.length > 0 && (
            <Box flexDirection="row" alignItems="center" gap="xs">
              {parts.flatMap((p, i) => i === parts.length - 1
                ? [<Text key={`crumb-${i}`} mono>{p}</Text>]
                : [<Button key={`crumb-${i}`} plain onPress={go(parts.slice(0, i + 1).join('/'))}>{p}</Button>, <Text key={`sep-${i}`} dimColor>/</Text>])}
            </Box>
          )}
          {!f && <Text dimColor>Loading…</Text>}
          {f?.error && <Text color={INK.D} wrap="wrap">Could not open this folder: {f.error}</Text>}
          {parts.length > 0 && (
            <Box flexDirection="row" alignItems="center" gap={1}>
              {mark(PATHS.up, '#9ca3af', 'Up', '↑')}
              <Button key="files-up" plain dimColor onPress={go(parts.slice(0, -1).join('/'))}>..</Button>
            </Box>
          )}
          {f && !f.error && f.entries.length === 0 && <Text dimColor>Empty folder</Text>}
          {f?.entries.map(row)}
          {f && f.hidden > 0 && <Text size="footnote" dimColor>{f.hidden} hidden (dot files, node_modules, .git, caches)</Text>}
        </Box>
      )
      const Code = 'Code' in els ? els.Code : null
      const previewBox = pv && (
        <Box flexDirection="column" gap="xs" {...framed(SECTION)}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
              {mark(PATHS.file, '#cbd5e1', 'File', '·')}
              <Text mono wrap="truncate-middle">{pv.path}</Text>
            </Box>
            <Button key="preview-close" plain dimColor onPress={() => void update($, preview, () => null)}>✕</Button>
          </Box>
          {pv.note && <Text size="footnote" dimColor wrap="wrap">{pv.note}</Text>}
          {pv.image && (Svg ? <Svg source={pv.image} alt={pv.path} /> : <Text dimColor>Images show on the desktop panel.</Text>)}
          {pv.text !== null && (Code ? <Code source={pv.text} path={pv.path} startLine={1} /> : <Text mono wrap="wrap">{pv.text}</Text>)}
        </Box>
      )
      return page(tabs, listBox, previewBox || null)
    }

    // Runs: Subagents and Background cards, newest first, each folding (`runs-<kind>`
    // in console.folded) and showing SHOWN rows before `+ N more` (console.expanded). A row is
    // a status circle (orange ring running, green tick done, red cross failed), the name, then
    // its detail and duration dimmed on the right.
    const clock = Math.max(await read($, now), Date.now())
    const took = (ms: number) => {
      const s = Math.max(0, Math.round(ms / 1000))
      return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`
    }
    const FAIL = ring('<circle cx="9" cy="9" r="7.25" fill="#3a1518" stroke="#f87171" stroke-width="1.5"/><path d="m6.5 6.5 5 5m0-5-5 5" stroke="#f87171" stroke-width="1.75" stroke-linecap="round"/>')
    const runCircle = (r: Run) => Svg
      ? <Svg source={r.state === 'failed' ? FAIL : r.state === 'running' ? SPIN : CIRCLE.done} alt={r.state} />
      : <Text color={r.state === 'failed' ? INK.D : r.state === 'running' ? ORANGE : INK.A}>{r.state === 'failed' ? '✘' : r.state === 'running' ? '◉' : '✔'}</Text>
    const runRow = (r: Run) => {
      const time = r.end === null ? `running ${took(clock - r.start)}` : took(r.end - r.start)
      return (
        <Box key={r.id} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
            {runCircle(r)}
            <Box flexDirection="column" flexShrink={1}>
              <Text wrap="wrap" weight={r.state === 'running' ? 'semibold' : undefined}>{r.name}</Text>
              {(r.detail || r.note) && <Text size="footnote" dimColor wrap="wrap">{[r.detail, r.note].filter(Boolean).join(' · ')}</Text>}
            </Box>
          </Box>
          <Text size="footnote" color={r.state === 'running' ? ORANGE : r.state === 'failed' ? INK.D : undefined} dimColor={r.state === 'done'}>{time}</Text>
        </Box>
      )
    }
    // Every category card shows, empty or not (user's call); an empty one says so.
    const none = <Text size="footnote" dimColor>None this session</Text>
    const runCard = (kind: Run['kind'], label: string, color: string) => {
      const rows = (rs ?? []).filter(r => r.kind === kind)
      const id = `runs-${kind}`
      const isShut = shut.includes(id)
      const isWide = wide.includes(id)
      const title = `${label} (${rows.length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, color)} alt={title} /> : <Text weight="semibold" color={INK[color]}>{title}</Text>}
            <Button key={id} plain dimColor onPress={() => void update($, folded, l => flip(l, id))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && rows.length === 0 && none}
          {!isShut && (isWide ? rows : rows.slice(0, SHOWN)).map(runRow)}
          {!isShut && rows.length > SHOWN && (
            <Button key={`more-${id}`} plain dimColor onPress={() => void update($, expanded, l => flip(l, id))}>
              {isWide ? 'Show fewer' : `+ ${rows.length - SHOWN} more`}
            </Button>
          )}
        </Box>
      )
    }
    // Connectors: each MCP server this session called (the app's own ccd_* tools left out),
    // most calls first. A row is its mark, its name over the tools it called (most used first,
    // mono) and `N calls` on the right, the number in orange. Folds as `runs-connectors`.
    const cs = await read($, connectors)
    const connectorCard = () => {
      const list = cs ?? []
      const isShut = shut.includes('runs-connectors')
      const title = `Connectors (${list.length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, 'A')} alt={title} /> : <Text weight="semibold" color={INK.A}>{title}</Text>}
            <Button key="runs-connectors" plain dimColor onPress={() => void update($, folded, l => flip(l, 'runs-connectors'))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && list.length === 0 && none}
          {!isShut && list.map(c => (
            <Box key={`conn-${c.server}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
              <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1}>
                {img(connectorLogo(c.name), c.name)}
                <Box flexDirection="column" flexShrink={1}>
                  <Text weight="semibold" wrap="truncate-end">{c.name}</Text>
                  <Text size="footnote" mono dimColor wrap="truncate-end">{c.tools.join(', ')}</Text>
                </Box>
              </Box>
              <Text size="footnote" dimColor><Text color={ORANGE} weight="bold">{String(c.calls)}</Text>{c.calls === 1 ? ' call' : ' calls'}</Text>
            </Box>
          ))}
        </Box>
      )
    }
    // Skills: each skill used this session, typed or called by Claude, most uses first. A row is
    // its name over who started it and `N calls` on the right, the number in orange. Folds as `runs-skills`.
    const ss = await read($, skills)
    const skillCard = () => {
      const list = ss ?? []
      const isShut = shut.includes('runs-skills')
      const title = `Skills (${list.length})`
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, 'M')} alt={title} /> : <Text weight="semibold" color={INK.M}>{title}</Text>}
            <Button key="runs-skills" plain dimColor onPress={() => void update($, folded, l => flip(l, 'runs-skills'))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && list.length === 0 && none}
          {!isShut && list.map(s => {
            const calls = s.typed + s.called
            const by = [s.typed && `${s.typed} typed by you`, s.called && `${s.called} by Claude`].filter(Boolean).join(' · ')
            return (
              <Box key={`skill-${s.name}`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Box flexDirection="column" flexShrink={1}>
                  <Text weight="semibold" mono wrap="truncate-end">{s.name}</Text>
                  <Text size="footnote" dimColor wrap="truncate-end">{by}</Text>
                </Box>
                <Text size="footnote" dimColor><Text color={ORANGE} weight="bold">{String(calls)}</Text>{calls === 1 ? ' call' : ' calls'}</Text>
              </Box>
            )
          })}
        </Box>
      )
    }
    // Subagents, in the retired savvy-progress agents panel's style: one drawing per subagent (pixel crab, a pirate for Explore, walking while it runs; agent type and model;
    // ctx %, tokens, ≈cost and time; a context-fill bar). The terminal gets the same as text.
    const agentsCard = () => {
      const id = 'runs-agent'
      const isShut = shut.includes(id)
      const isWide = wide.includes(id)
      const title = `Subagents (${agentRows.length})`
      const shown = isWide ? agentRows : agentRows.slice(0, SHOWN)
      // Rows are drawn this wide, then fit to their slot (an Svg with no width prop never overflows it).
      const W = Math.max(240, Math.min(900, e.props.bodyColumns * 8 - 8))
      return (
        <Box flexDirection="column" gap="xs" {...framed(CARD)}>
          <Box flexDirection="row" alignItems="center" gap="xs">
            {Svg ? <Svg source={groupPill(title, 'R')} alt={title} /> : <Text weight="semibold" color={INK.R}>{title}</Text>}
            <Button key={id} plain dimColor onPress={() => void update($, folded, l => flip(l, id))}>{isShut ? '▸' : '▾'}</Button>
          </Box>
          {!isShut && agentRows.length === 0 && none}
          {!isShut && shown.map(a => {
            const x = agentText(a, clock)
            if (Svg) return <Svg key={a.id} source={agentSvg(W, a, clock)} alt={`${x.title}, ${a.status}: ${x.meta} · ${x.stats}`} />
            return (
              <Box key={a.id} flexDirection="column">
                <Text><Text color={x.color}>{x.glyph}</Text> <Text weight="semibold">{x.title}</Text></Text>
                <Text size="footnote" dimColor>  {x.meta} · {x.stats}</Text>
                <Text size="footnote" color={x.color}>  {x.bar}</Text>
              </Box>
            )
          })}
          {!isShut && agentRows.length > SHOWN && (
            <Button key={`more-${id}`} plain dimColor onPress={() => void update($, expanded, l => flip(l, id))}>
              {isWide ? 'Show fewer' : `+ ${agentRows.length - SHOWN} more`}
            </Button>
          )}
        </Box>
      )
    }
    const failedRuns = agentRows.filter(a => a.status === 'failed').length + (rs ?? []).filter(r => r.kind === 'bash' && r.state === 'failed').length
    const runsBox = (
      <Box flexDirection="column" gap="sm" {...framed(SECTION)}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" alignItems="center" gap={1}>
            {img(icon(PATHS.activity, ORANGE, 18), 'Runs')}
            <Text size="heading" weight="bold">This session's runs</Text>
          </Box>
          <Box flexDirection="row" gap="xs">
            {Svg ? <Svg source={RUN_DOT[inFlight > 0 ? 'on' : 'off']} alt={inFlight > 0 ? 'Running' : 'Idle'} /> : <Text color={inFlight > 0 ? INK.A : INK.D}>●</Text>}
            {failedRuns > 0 && pill(`${failedRuns} failed`, 'D')}
          </Box>
        </Box>
        {unread && <Text color={INK.D}>Could not read this session's transcript; showing the last read</Text>}
        {!rs && !unread && <Text dimColor>Checking…</Text>}
        {(rs || unread) && agentsCard()}
        {(rs || unread) && runCard('bash', 'Background', '?')}
        {(rs || unread) && skillCard()}
        {(rs || unread) && connectorCard()}
      </Box>
    )
    // Context, Brain and Session cost, side by side above the runs (user's call).
    const us = await read($, usage)
    const br = await read($, brain)
    const ctxPct = us?.context ? Math.min(100, Math.round((us.context.tokens / us.context.max) * 100)) : 0
    const glance = (
      <Box flexDirection="row" gap="sm">
        {tile('CONTEXT', PATHS.gauge, us?.context ? ctxPct : null, us?.context ? `${ctxPct}%` : '—', us?.context ? `${fmtTokens(us.context.tokens)} / ${fmtTokens(us.context.max)}` : 'No requests yet', '33%')}
        {tile('BRAIN', PATHS.brain, null, br ? br.live.toLocaleString('en-US') : '—', br ? `${br.total.toLocaleString('en-US')} total · ${br.archived.toLocaleString('en-US')} archived${br.resolved ? ` · ${br.resolved} resolved` : ''}` : 'Checking…', '33%')}
        {tile('SESSION COST', PATHS.dollar, null, us ? `≈${fmtCost(us.costUsd)}` : '—', us ? `main thread · ${us.requests} requests, est.` : 'Checking…', '33%')}
      </Box>
    )
    return page(tabs, glance, runsBox)
  })
}
