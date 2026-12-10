// Console's Subagents card, in the style of the retired savvy-progress agents panel:
// a pixel crab per tier, the tier word and model, live context/tokens/cost/time and a
// context-fill bar. Each row is one Svg (a desktop wraps
// sibling elements onto new lines), drawn in fixed colours tuned for Console's dark panel.

export type AgentRow = {
  id: string
  type: string // subagent_type, e.g. savvy-flow:savvy-light or Explore
  description: string
  model: string
  effort?: string
  status: 'running' | 'done' | 'failed'
  startedAt: number
  endedAt: number | null
  contextTokens: number | null // the last request's prompt + output; null when never seen live
  contextMax: number
  tokens: number | null // every request summed; null when unknown
  costUsd: number | null // null when the tokens were never split by kind (no live data)
  note: string // why it failed
}

const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"
const xml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c)

// Rough advance of system UI text in em, to fit a title into its slot.
const charEm = (ch: string) => (/[\s.,:;'|!il1()[\]]/.test(ch) ? 0.3 : /[A-Z@%mw]/.test(ch) ? 0.72 : 0.56)
const textWidth = (s: string, size: number) => [...s].reduce((w, ch) => w + charEm(ch) * size, 0)
const fitText = (s: string, size: number, maxW: number) => {
  if (textWidth(s, size) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textWidth(out + ch + '…', size) > maxW) break
    out += ch
  }
  return out + '…'
}

// --- tiers, models, prices

export const TIER_COLOR: Record<string, string> = {
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  other: '#888780',
}
const TIER_WORD: Record<string, string> = { heavy: 'Heavy', careful: 'Careful', medium: 'Medium', light: 'Light' }

// `savvy-careful`, or `savvy-flow:savvy-careful` when the agents ship in a plugin.
export const tierOf = (type: string) => {
  const bare = type.replace(/^[^:]*:/, '')
  const t = bare.replace(/^savvy-/, '').toLowerCase()
  return bare.startsWith('savvy-') && t in TIER_COLOR ? t : 'other'
}
const costumeOf = (type: string) => (type === 'Explore' ? 'explore' : tierOf(type))

export const modelName = (id: string) => {
  const m = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id)
  if (!m) return id.replace(/^claude-/, '') || '—'
  const [, family = '', major = '', minor] = m
  return `${family[0]!.toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

// USD per million tokens: input, output, cache read, cache write. First match wins, so a
// release sits above its family. Cache writes are priced at the 1-hour rate (2x input).
// Rates from the claude-api skill's model table; an estimate, since the engine reports
// tokens, not money.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]
const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]
// Haiku 5.5 is priced by prompt length: a request whose prompt (input + cache reads +
// cache writes) is over HAIKU_LONG_PROMPT tokens pays HAIKU_LONG.
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

export type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
export const promptOf = (u: Usage) => (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0)
export const costOf = (model: string, u: Usage) => {
  const id = model.toLowerCase()
  const [i, o, r, w] = promptOf(u) > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id) ? HAIKU_LONG : PRICES.find(([re]) => re.test(id))?.[1] ?? PRICES[2]![1]
  return ((u.input_tokens || 0) * i + (u.output_tokens || 0) * o + (u.cache_read_input_tokens || 0) * r + (u.cache_creation_input_tokens || 0) * w) / 1e6
}
// Haiku 4.5 and the Claude 3 models have a 200K window; the rest, 1M.
export const windowOf = (model: string) => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

export const fmtTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`)
export const fmtCost = (usd: number) => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`
export const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
export const elapsed = (a: AgentRow, now: number) => (a.endedAt ?? Math.max(now, a.startedAt)) - a.startedAt
export const ctxPct = (a: AgentRow) => (a.contextTokens ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)


// --- Pixel Clawd from DockCrab (Clawdy): a 24x18 crab on a 30x28 grid, one costume per tier.
// The body keeps the brand clay; the tier's colour lives in the costume's accent.
const CLAY = '#D97757'
const INK = '#1F1E1D'
const CRAB_BOX = 30 // the drawing grid's width, props included
const CRAB_TALL = 28 // and its height
const CRAB_SCALE = 2 // the crab's size: the row's text column and height follow it

type Fill = (x: number, y: number, w: number, h: number, c: string, cls?: string) => void
const stamp = (f: Fill, x: number, y: number, rows: string[], map: Record<string, string>, cls?: string) =>
  rows.forEach((row, dy) => [...row].forEach((ch, dx) => map[ch] && f(x + dx, y + dy, 1, 1, map[ch]!, cls)))

const crabBody = (f: Fill, armFront = 0, armCls?: string) => {
  f(7, 10, 16, 12, CLAY)
  f(3, 14, 4, 4, CLAY)
  f(23, 14 + armFront, 4, 4, CLAY, armCls)
  f(9, 12, 2, 2, INK)
  f(19, 12, 2, 2, INK)
  f(7, 22, 2, 4, CLAY, 'la')
  f(17, 22, 2, 4, CLAY, 'la')
  f(11, 22, 2, 4, CLAY, 'lb')
  f(21, 22, 2, 4, CLAY, 'lb')
}

// Pure CSS, run by the compositor: no redraws. Every crab walks while it runs; each
// costume adds its prop's own motion on top.
const CRAB_CSS = `<style>
.run .la{animation:st .5s steps(1) infinite}.run .lb{animation:st .5s steps(1) infinite -.25s}
.run .bd{animation:bob .5s steps(1) infinite -.125s}
.run g{transform-box:fill-box}
@keyframes st{50%{transform:translateY(-1px)}}@keyframes bob{50%{transform:translateY(1px)}}
@keyframes blink{50%{opacity:.15}}
.c-heavy.run .it{animation:scan 1s steps(1) infinite}
.c-heavy.run .gl{animation:blink 1s steps(1) infinite -.5s}
@keyframes scan{25%{transform:translate(-1px,1px)}50%{transform:translate(-2px,2px)}75%{transform:translate(-1px,1px)}}
.c-careful.run .it{transform-origin:100% 100%;animation:twist .5s ease-in-out infinite}
@keyframes twist{50%{transform:rotate(-35deg)}}
.c-medium.run .pan{transform-origin:0 50%;animation:tilt 1s ease-in-out infinite}
.c-medium.run .egg{animation:flip 1s ease-in-out infinite}
@keyframes tilt{20%,40%{transform:rotate(-12deg)}}@keyframes flip{30%{transform:translateY(-5px) scaleY(-1)}60%{transform:translateY(0)}}
.c-light.run .la{animation-duration:.25s}.c-light.run .lb{animation-duration:.25s;animation-delay:-.125s}
.c-light.run .flag{transform-origin:0 50%;animation:wave .25s steps(1) infinite}
@keyframes wave{50%{transform:skewY(-12deg) scaleX(.85)}}
.c-explore.run .it{transform-origin:50% 100%;animation:fence .5s ease-in-out infinite}
@keyframes fence{50%{transform:rotate(25deg)}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.run,.run g,.live{animation:none!important}}
</style>`

const COSTUMES: Record<string, (f: Fill, t: string) => void> = {
  // Heavy: detective with a deerstalker; the magnifier sweeps and glints.
  heavy: (f, t) => {
    crabBody(f, -4, 'it')
    stamp(f, 6, 3, ['......bbbbbb......', '....bbcbbcbbbb....', '...bbbbbbbbbbbb...', '..bcbbcbbcbbcbbb..', '.bbbbbbbbbbbbbbbb.', 'dddddddddddddddddd'], { b: '#7A4A26', c: '#A0703F', d: '#5A3519' })
    f(6, 9, 18, 1, t)
    stamp(f, 23, 1, ['.kkk.', 'k...k', 'k...k', 'k...k', '.kkk.'], { k: '#3A3A3C' }, 'it')
    f(24, 2, 3, 3, 'rgba(169,214,245,.7)', 'it'); f(25, 6, 1, 4, '#7A4A26', 'it'); f(24, 2, 1, 1, '#fff', 'gl')
  },
  // Careful: engineer in a hard hat; the wrench turns a bolt.
  careful: (f, t) => {
    crabBody(f)
    stamp(f, 6, 4, ['.....yyyyyyyy.....', '...yyyyyhhyyyyy...', '..yyyyyyhhyyyyyy..', '..yyyyyyhhyyyyyy..', '.yyyyyyyhhyyyyyyy.', 'dddddddddddddddddd'], { y: '#F5C542', h: '#FBE08A', d: '#C99A1E' })
    f(13, 5, 4, 2, t)
    stamp(f, 0, 10, ['.s.s', 'sss.', '.s..', '.s..'], { s: '#8E929A' }, 'it')
  },
  // Medium: chef; tosses the omelette.
  medium: (f, t) => {
    crabBody(f, -4, 'pan')
    stamp(f, 6, 0, ['........lll.......', '.......lllll......', '.wwwwgwwwwwwgwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwwwwwwwwwwwwww', 'wwwwwgwwwwwggwwwww', '.wwwwgwwwwwggwwwww', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.', '.dddbbbbbbbbbbbbb.'], { w: '#F4F3EE', l: '#F7F6F2', g: '#D2D1C8', b: t, d: '#B45F43' })
    f(22, 8, 7, 2, '#4A4A48', 'pan'); f(26, 10, 1, 1, '#4A4A48', 'pan'); f(24, 7, 3, 1, '#F5B731', 'egg')
  },
  // Light: racer in a helmet; runs at double pace, the checkered flag flutters.
  light: (f, t) => {
    crabBody(f, -4)
    stamp(f, 6, 5, ['....rrrrrrrrrr....', '..rrrrrrwwrrrrrr..', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.rrrrrrrwwrrrrrrr.', '.kkkkkkkkkkkkkkkkr'], { r: t, w: '#F8F6F1', k: INK })
    f(25, 1, 1, 9, '#8E929A')
    stamp(f, 26, 1, ['wkwk', 'kwkw', 'wkwk'], { w: '#F8F6F1', k: INK }, 'flag')
  },
  // Explore: pirate scouting the code; the cutlass fences.
  explore: f => {
    crabBody(f)
    stamp(f, 5, 3, ['.kk..............kk.', '.kkk....kkkk....kkk.', '..kkkkkkkwwkkkkkkk..', '..kkkkkkkkkkkkkkkk..', '.gggggggggggggggggg.'], { k: '#55514C', w: '#F8F6F1', g: '#F5C542' })
    f(7, 11, 11, 1, INK); f(18, 11, 4, 3, INK)
    f(27, 6, 1, 9, '#C9CCD2', 'it'); f(26, 15, 3, 1, '#7A4A26', 'it')
  },
  other: f => crabBody(f),
}

// Body and props nest inside `bd` so a prop rides the bob and adds its own motion;
// legs stay outside it and step on their own.
const crab = (x: number, y: number, costume: string, isWalking: boolean) => {
  const groups = new Map<string, string[]>([['bd', []]])
  const f: Fill = (cx, cy, w, h, c, cls = 'bd') => {
    if (!groups.has(cls)) groups.set(cls, [])
    groups.get(cls)!.push(`<rect x="${cx}" y="${cy}" width="${w}" height="${h}" fill="${c}"/>`)
  }
  ;(COSTUMES[costume] ?? COSTUMES.other!)(f, TIER_COLOR[costume] ?? TIER_COLOR.other!)
  const group = (cls: string) => `<g class="${cls}">${(groups.get(cls) ?? []).join('')}</g>`
  const props = [...groups.keys()].filter(k => k !== 'bd' && k !== 'la' && k !== 'lb')
  const body = `<g class="bd">${groups.get('bd')!.join('')}${props.map(group).join('')}</g>`
  return `<g transform="translate(${x},${y}) scale(${CRAB_SCALE})" shape-rendering="crispEdges"><g class="c-${costume}${isWalking ? ' run' : ''}">${body}${group('la')}${group('lb')}</g></g>`
}

// --- drawings

// Text, secondary text, bar track and row rule, for Console's dark panel.
const PANE_CSS = '<style>.t{fill:#e2e8f0}.s{fill:#94a3b8}.k{fill:#334155}.ln{stroke:#2f3a4f}</style>'
const svg = (W: number, H: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${PANE_CSS}${CRAB_CSS}${body}</svg>`

const statusMark = (x: number, y: number, status: AgentRow['status'], color: string) =>
  status === 'running'
    ? `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
    : status === 'done'
      ? `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#4ade80" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#f87171" stroke-width="1.8" stroke-linecap="round"/>`

// The text block is TEXT_H tall; the row is as tall as the larger of it and the crab, both centred.
const TEXT_H = 66
const CRAB_W = Math.round(CRAB_BOX * CRAB_SCALE)
const ROW_H = Math.max(TEXT_H, Math.round(CRAB_TALL * CRAB_SCALE) + 12)
const TEXT_X = CRAB_W + 12
const DY = Math.round((ROW_H - TEXT_H) / 2)

// One subagent: crab, title, tier word and model, stats, and the context-fill bar
// (grey while it runs, the tier's colour once done, red when it failed).
export const agentSvg = (W: number, a: AgentRow, now: number) => {
  const tier = tierOf(a.type)
  const color = TIER_COLOR[tier]!
  const textW = W - TEXT_X - 22
  const ctx = ctxPct(a)
  const meta = [a.effort ? `${modelName(a.model)} · ${a.effort}` : modelName(a.model), a.note].filter(Boolean)
  const stats = [
    a.contextTokens !== null ? `ctx ${ctx}%` : '',
    a.tokens !== null ? fmtTokens(a.tokens) : '',
    a.costUsd !== null ? `≈${fmtCost(a.costUsd)}` : '',
    fmtTime(elapsed(a, now)),
  ].filter(Boolean).join(' · ')
  const fill = a.status === 'running' ? ctx / 100 : 1
  const fillW = Math.round(textW * fill)
  const barFill = a.status === 'running' ? '#64748b' : a.status === 'failed' ? '#f87171' : color
  return svg(
    W,
    ROW_H,
    `${crab(0, Math.round((ROW_H - CRAB_TALL * CRAB_SCALE) / 2), costumeOf(a.type), a.status === 'running')}
<text class="t" x="${TEXT_X}" y="${DY + 18}" font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(a.description || a.type, 13, textW))}</text>
<text x="${TEXT_X}" y="${DY + 34}" font-family="${FONT}" font-size="11"><tspan fill="${color}">${xml(tier === 'other' ? a.type : TIER_WORD[tier]!)}</tspan><tspan class="s">  ${xml(meta.join('  ·  '))}</tspan></text>
<text class="s" x="${TEXT_X + textW}" y="${DY + 49}" text-anchor="end" font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(stats)}</text>
<rect class="k" x="${TEXT_X}" y="${DY + 55}" width="${textW}" height="4" rx="2"/><rect x="${TEXT_X}" y="${DY + 55}" width="${fillW}" height="4" rx="2" fill="${barFill}"/>
${statusMark(W - 8, DY + 16, a.status, color)}
<line class="ln" x1="0" y1="${ROW_H - 0.5}" x2="${W}" y2="${ROW_H - 0.5}"/>`,
  )
}

// The terminal's version of a row: glyph, title, tier and model, stats, a ten-cell bar.
export const agentText = (a: AgentRow, now: number) => {
  const tier = tierOf(a.type)
  const glyph = a.status === 'running' ? '●' : a.status === 'done' ? '✓' : '✗'
  const stats = [a.contextTokens !== null ? `ctx ${ctxPct(a)}%` : '', a.tokens !== null ? fmtTokens(a.tokens) : '', a.costUsd !== null ? `≈${fmtCost(a.costUsd)}` : '', fmtTime(elapsed(a, now))].filter(Boolean).join(' · ')
  const cells = Math.round((a.status === 'running' ? ctxPct(a) / 100 : 1) * 10)
  return {
    glyph,
    color: a.status === 'failed' ? '#f87171' : TIER_COLOR[tier]!,
    title: a.description || a.type,
    meta: `${tier === 'other' ? a.type : TIER_WORD[tier]} · ${modelName(a.model)}${a.note ? ' · ' + a.note : ''}`,
    stats,
    bar: '█'.repeat(cells) + '░'.repeat(10 - cells),
  }
}
