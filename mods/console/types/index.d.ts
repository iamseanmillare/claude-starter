export type FileItem = { code: string; path: string }
export type Here = {
  name: string
  staged: FileItem[]
  changed: FileItem[]
  untracked: FileItem[]
  ahead: number
}
export type Other = { name: string; changed: number; ahead: number }
// One entry of the project's open-items list (rinnegan/open-items/<project>.json).
export type Priority = 'critical' | 'high' | 'medium' | 'low' | 'pending'
// health: a live item made from a current Health problem, not from the saved list.
// project: the other project an Other projects item belongs to; absent for this project's own.
// working: some session marked it as the one it works on now (open-items.js --working).
// client: a line from a client's context/status.md; note: its overdue / due / since chip. A pending
// item's `waiting` text is never drawn (qa/config.md).
export type OpenItem = { id: string; text: string; state: 'todo' | 'doing' | 'done'; priority: Priority; health?: boolean; project?: string; working?: boolean; client?: boolean; note?: string }
// One session-start alert line, sorted by its prefix (security, health, hooks, other).
export type Alert = { kind: string; text: string }
// A PreToolUse hook that crashed or timed out this session, so its tool calls ran unguarded.
export type HookCrash = { hook: string; times: number; detail: string }
// recall: rinnegan's per-prompt marker after the last prompt; unknown before the first one.
// server: statusline.js's computer line (not on a Mac); null when it printed none.
export type Server = { disk: number; diskGB: string; drive: string; memory: number }
export type Health = { alerts: Alert[]; systems: string | null; server: Server | null; saved: string | null; recall: 'ok' | 'failed' | 'unknown'; gate: boolean; crashes: HookCrash[] }
export type Todo = { here: Here | null; others: Other[] }
// A subagent seen live by agent.spawn / turn.step / turn.complete, keyed by its tool-use id.
// contextTokens: the last request's prompt + output; tokens and costUsd: every request summed.
export type LiveAgent = { use: string; agentId?: string; type: string; description: string; model: string; effort?: string; status: 'running' | 'done' | 'failed'; startedAt: number; endedAt?: number; contextTokens: number; contextMax: number; tokens: number; costUsd: number; steps: number }
// The main thread's model requests this session, from the transcript: context is the last
// request's prompt + output against its model's window; costUsd every request summed (estimate).
export type Usage = { context: { tokens: number; max: number } | null; costUsd: number; requests: number }
// rinnegan's four data files: live entries (not archived or resolved), and every entry.
export type Brain = { live: number; total: number; archived: number; resolved: number }
// One project of this folder with untriaged daily-brief mail (`brief.js pending`): its emails, and
// the questions its triage draft asks (0 when the draft failed or is not written yet).
export type Triage = { key: string; name: string; emails: number; questions: number }
// This folder's projects with mail still in the inbox, not yet filed (`brief.js pending`'s `mail`), and
// whether the 5-minute count is fresh: null when the folder has no mail project.
export type NewMail = { projects: { name: string; emails: number }[]; check: 'ok' | 'stale' | 'failed' | null }
// One drafted meeting this folder shows (`brief.js meetings pending`): client null when the
// matcher found none, so it shows in every folder.
export type MeetingDue = { folder: string; client: string | null; project: string | null }
// One MCP server called this session (the app's own ccd_* tools left out): server is its id in
// mcp__<server>__<tool>, name its display name, tools the tools it called, most used first.
export type Connector = { server: string; name: string; tools: string[]; calls: number }
// One skill used this session: typed as a slash command, or called by Claude with its Skill tool.
export type SkillUse = { name: string; typed: number; called: number }
// One run this session, from the transcript: a subagent or a background command.
// detail: subagent type and model. note: why it failed (exit N, killed); end is null while it runs.
// use: its tool-use id. type, model: a subagent's subagent_type and resolved model ('' for a
// command). tokens: a finished subagent's total from its notice, else null.
// Files tab: one folder entry (a link counts as what it leads to); secret: shown, never previewed.
export type FileEntry = { name: string; kind: 'dir' | 'file'; size: number; mtimeMs: number; secret: boolean }
// The folder shown, by its path under HOME ('' is the top); hidden counts the entries left out.
export type Files = { dir: string; entries: FileEntry[]; hidden: number; error: string | null }
// The file previewed: text null when it is not shown (secret, binary, too big, unreadable, an
// image), note says why or gives an image's size; image: the Svg that draws a small image.
export type Preview = { path: string; text: string | null; note: string; image?: string }
export type Run = { use: string; type: string; model: string; tokens: number | null; id: string; kind: 'agent' | 'bash'; name: string; detail: string; state: 'running' | 'done' | 'failed'; start: number; end: number | null; note: string }

declare module 'claude-code' {
  interface PluginState {
    console: { todo: Shaped<Todo | null>; items: Shaped<OpenItem[] | null>; gitOpen: boolean; folded: string[]; opened: string[]; expanded: string[]; health: Shaped<Health | null>; finished: Shaped<OpenItem[]>; elsewhere: Shaped<OpenItem[] | null>; elsewhereDone: Shaped<OpenItem[]>; promptAt: number | null; runs: Shaped<Run[] | null>; connectors: Shaped<Connector[] | null>; skills: Shaped<SkillUse[] | null>; runsUnread: boolean; tab: 'main' | 'runs' | 'files'; files: Shaped<Files | null>; preview: Shaped<Preview | null>; usage: Shaped<Usage | null>; brain: Shaped<Brain | null>; live: Shaped<LiveAgent[]>; now: number; folderTag: string | null; triage: Shaped<Triage[]>; meetings: Shaped<MeetingDue[]>; newMail: Shaped<NewMail> }
  }
}
