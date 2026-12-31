---
name: gridwatch-claude
description: Read the Claude desktop app's sessions, claude.ai projects and recent project messages from the terminal with the read-only gridwatch-claude command (installed by GridWatch on macOS). Use when the person refers to work done in the Claude desktop app or a claude.ai project ("what did I last say in my Ideation project", "pick up the desktop session about X", "what's the latest in project Y"), or asks to bridge Claude desktop and Claude Code.
---

# gridwatch-claude

`gridwatch-claude` gives you read-only access to the Claude desktop app's data on this Mac. It never
writes to the desktop app, so it is safe to run without asking.

## Commands

| Need | Command |
|---|---|
| Recent desktop Code-tab sessions, with transcript paths | `gridwatch-claude sessions --limit 10 --json` |
| claude.ai project names and ids | `gridwatch-claude projects --json` |
| Latest messages in one project | `gridwatch-claude messages --project "<name or chan_ id>" --limit 5 --json` |
| Latest messages across all projects | `gridwatch-claude messages --limit 20 --json` |

Use `--json` when you will parse the output, and the plain form when quoting it to the person.
`--project` matches a project's exact name or id first, then part of a name (case ignored). If it
matches none or several, the command exits 1 and lists the projects. Pick one, or ask.

## Reading the output

- **sessions:** each has `title`, `kind` (`project`: spawned from a claude.ai project thread;
  `chat`: started directly in the Code tab), `cwd`, `lastActivityAt` and `transcript`. The transcript
  is a Claude Code JSONL file: read it for the full conversation, newest lines last.
- **messages:** oldest first. Each has `createdAt` (UTC), `project`, `from` (`person` or `claude`)
  and `body` (Markdown).

## Limits to tell the person about

- Messages come from the desktop app's cache, plus whatever GridWatch recorded while it was running.
  The cache only holds what the app loaded recently, so the latest message shown may not be the
  latest one sent. Say "latest I can see", not "latest".
- Project names come from the app's recents list. A project missing from it appears by its
  `chan_…` id.
- The data format belongs to the desktop app and can change with its updates. If results look
  empty or wrong, say so rather than guessing.

## If it isn't available

- `command not found`: GridWatch isn't installed, or its command line tool isn't linked. Ask the
  person to use GridWatch → Settings → Claude Code → Install command line tool, and to make sure
  `~/.local/bin` is on their `PATH`.
- `No Claude desktop app data found`: the desktop app isn't installed on this Mac. There is nothing
  to read, so carry on without it.
- Never read or modify the desktop app's files (`~/Library/Application Support/Claude`) directly.
