# Organise your folders

Claude's memory sorts everything by **the folder you open the Code tab in**. Each project gets its
own "drawer": its own notes, its own to-do list and its own list of recent sessions. Open the right
folder and the right drawer opens with it. Open the wrong one and Claude shows you the wrong notes,
or none.

---

## Starting a session in the right folder

These steps are for Claude Desktop running on your own computer.

1. Open **Claude Desktop** and click the **Code** tab at the top.
2. Look at the row under the message box. Click the first control (where the session runs) and pick
   the top entry under **Local**: that means "on this computer".
3. Click the folder control next to it, choose **Open folder…**, and pick the folder of the work,
   for example `C:\Users\your-name\projects\clients\acme-co`. Do this **before** your first
   message: the folder can't change once the session starts.
4. Next to it is the permission mode: pick **Bypass permissions**, so Claude works without asking
   you to approve every file edit and command. That is safe here because this setup has its own
   safety guards: small scripts that check every command, file change and web request *before* it
   runs, and block the risky ones (deleting folders, touching passwords or the setup itself,
   sending data to strange websites). Bypass skips Claude's approval pop-ups, never these guards.
   The first time, you may need to switch it on in **Settings > Code** (or **Settings > Claude
   Code**): turn on **Allow bypass permissions mode**.
5. Type what you want and press **Enter**.
6. When you're done: `/digest`. For the next piece of work, start a new session (**Ctrl+N**) and
   pick its folder again.

**One client, one sidebar section.** Keep each client's sessions together in the sidebar, the same
way each client has its own folder. In a session in that client's folder, say: *"Make a sidebar
section called Acme Co and put this session in it."* New clients made from the template get their
section automatically.

---

## The map

```text
~/                              your user folder, e.g. C:\Users\your-name
├── .claude/                    the setup itself (hooks, skills, memory). Don't keep work here.
└── projects/
    ├── clients/
    │   ├── CLAUDE.md           how Claude handles client work (made by the installer)
    │   ├── acme-co/            one folder per client
    │   │   ├── profile.md      who they are, contacts, what each project is
    │   │   ├── context/        status.md, decisions.md, log/ (Claude fills these in)
    │   │   └── website/        one subfolder per project or brand for that client
    │   │       └── files/      screenshots, PDFs, exports for that project
    │   └── bright-bakery/
    ├── my-blog/                your own projects sit directly in projects/
    └── ARCHIVED/               finished work you want out of the way
```

## Which drawer each folder opens

| You open the Code tab in | Drawer |
|---|---|
| `~/projects/my-blog` (or any folder inside it) | `my-blog`, made by itself at the next session start |
| `~/projects/clients/acme-co` (or `acme-co/website`) | `acme-co`, made by Claude when it creates the client |
| `~/projects/clients` itself | the shared `clients` drawer (for work across all clients) |
| `~/.claude` | the setup's own drawer (for changing the setup) |
| Documents, Desktop, Downloads | none: Claude can't tell which project it is, so notes aren't sorted |

---

## Good habits

1. **Open the Code tab in the folder of the work.** A client's work: that client's folder. Your blog: `~/projects/my-blog`.
2. **One folder per client or project.** Don't mix two clients in one folder, and don't put one project inside another.
3. **Make clients with Claude:** *"Start a new client folder for Acme Co from the template."* It copies the template and gives the client its own drawer. A client folder made by hand in File Explorer shares the `clients` drawer until you ask: *"Give acme-co its own memory."*
4. **Name folders in lowercase with dashes:** `bright-bakery`, not `Bright Bakery (new)`.
5. **One session per project at a time, and `/digest` in that same folder** before you close it.
6. **Keep attachments in a `files/` folder** inside the project, so Claude can find them when you mention them.

## Good and bad layouts

| ✅ Do | ❌ Avoid | Why |
|---|---|---|
| `projects/clients/acme-co/website/` | `Documents/acme website/` | Outside `projects/`, Claude can't tell which project it is |
| `projects/clients/acme-co/` and `projects/clients/bright-bakery/` | `projects/clients/all-clients/` | One folder for everyone means one to-do list for everyone |
| `projects/my-blog/` | `.claude/my-blog/` | `.claude` is the setup; work there gets mixed with setup notes |
| `projects/clients/acme-co/website/files/logo.png` | `Desktop/logo.png` | Attachments next to the work are easy to find later |

---

## Renaming, finishing and moving

- **Renaming your own project** (`projects/my-blog` to `projects/blog`): rename it between sessions, one folder at a time. The next session start notices the rename and keeps its memory.
- **Renaming a client:** ask Claude: *"Rename the client folder acme-co to acme-corp and update its memory."*
- **A client you no longer work with:** keep the folder and ask Claude to mark it completed in `profile.md`. Its notes stay findable.
- **A project you're done with:** move it into `projects/ARCHIVED/` to keep `projects/` tidy. No new drawer is ever made for `ARCHIVED` itself.
- **Moving to a new computer:** install the starter there first, then copy `~/projects/` and `~/.claude/rinnegan/` across from the old computer (the memory never goes to GitHub, so this copy is the only way it moves).
