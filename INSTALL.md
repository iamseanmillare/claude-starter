# INSTALL.md — steps for Claude

The person running this is new to the command line. Explain each step in one plain sentence
before running it, and ask before doing anything this file does not list. Run commands in
Git Bash (on Windows, Claude Code's Bash tool already is Git Bash).

## 1. Check the three prerequisites

```bash
node --version   # needs v18 or newer
git --version
bash --version
```

If one is missing, stop. Tell the user which installer from the README's Part 1 to run, and
to restart the computer afterwards.

## 2. Check GitHub access

Clone the user's repo into a temporary folder:

```bash
git clone <their repo URL> ~/claude-starter-tmp
```

If git asks them to sign in, a browser window opens (Git Credential Manager): tell them to sign
in to GitHub there. If the clone fails with "not found", the URL is wrong or the repo is private
to another account. Ask them to copy the address from the browser bar again.

## 3. Find the upstream address

Ask the user for the "generated from <owner>/<repo>" line under their repo's name on GitHub. The
upstream address is `https://github.com/<owner>/<repo>.git`. If there is no such line, install
without `--upstream`; updates can be linked later.

## 4. Run the installer

```bash
node ~/claude-starter-tmp/install.js --repo <their repo URL> --upstream <upstream address>
```

It prints eight numbered steps and stops at the first problem with a plain-words reason. Read
that reason to the user and fix only that. Step 7 downloads the search packages and takes a few
minutes.

## 5. Clean up and check

The safety guard blocks `rm -rf`, so don't delete `~/claude-starter-tmp` from the shell: tell the
user they can delete that folder in File Explorer. Then check:

```bash
node ~/.claude/rinnegan/lint.js
node ~/.claude/rinnegan/lookup.js test
```

`lint.js` should report no errors. `lookup.js` finding nothing is expected: the memory is empty.

## 6. Tell the user

- The install worked, and where the backup folder is (step 3 of the installer printed it).
- Close this session and open a new one so the hooks and the Console panel load. The first new
  session takes longer while the search model downloads.
- Their first step: "Start a new client folder for <client> from the template."
