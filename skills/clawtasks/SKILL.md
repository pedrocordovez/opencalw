# ClawTasks Skill

CLI-first task system for humans + AI agent fleets. Use when managing tasks, tracking work, assigning to agents, or querying task state.

## Prerequisites

- `clawtasks` binary installed at `~/.local/bin/clawtasks`
- Build: `cd ~/.openclaw/workspace/clawtasks && make install`

## Quick Reference

### Create tasks

```bash
clawtasks add "Task title" --project NAME --priority urgent|high|normal|low --tags t1,t2 --owner agent:NAME --description "details" --due 2026-03-10
```

### List & filter

```bash
clawtasks list                           # open tasks (priority sorted)
clawtasks list --status all              # all statuses
clawtasks list --project api             # by project
clawtasks list --priority urgent         # by priority
clawtasks list --claimed-by builder      # by agent
clawtasks list --json                    # machine-readable
```

### Task operations

```bash
clawtasks show <id>                      # details (short IDs work: t_ab12)
clawtasks update <id> --title "new" --priority high --tags new,tags --due 2026-04-01
clawtasks note <id> "progress update"    # append note
clawtasks done <id>                      # mark complete
clawtasks reopen <id>                    # reopen
clawtasks block <id> "reason"            # block with reason
clawtasks unblock <id>
clawtasks depends <id> <dep-id>          # set dependency
clawtasks undo <id>                      # undo last action
clawtasks delete <id> --force            # permanent delete
```

### Agent workflow

```bash
clawtasks next                           # highest-priority unclaimed task
clawtasks next --claim builder           # pick + claim
clawtasks next --project api             # filter by project
clawtasks claim <id> builder             # claim for agent
clawtasks release <id>                   # release claim
```

### Search & audit

```bash
clawtasks search "auth*"                 # FTS5 search (prefix, phrase, boolean)
clawtasks events <id>                    # event history
clawtasks log                            # recent events across all tasks
clawtasks watch                          # real-time event stream
clawtasks watch --json --interval 10s    # JSON stream with custom interval
```

### Views

```bash
clawtasks board                          # kanban terminal view
clawtasks board --project api            # filtered board
clawtasks projects                       # project summary table
clawtasks stats                          # counts by status
clawtasks summary                        # executive overview (great for agents)
clawtasks summary --project api          # project-specific summary
clawtasks timeline                       # tasks by due date
clawtasks overdue                        # overdue tasks only
```

### Data & batch

```bash
clawtasks export                         # NDJSON to stdout
clawtasks import                         # NDJSON from stdin
clawtasks batch --actor agent:claw       # bulk ops from NDJSON stdin
clawtasks gc 2026-01-01                  # clean up old done tasks
clawtasks gc 2026-01-01 --dry-run        # preview cleanup
```

### Batch format (NDJSON on stdin)

```json
{"action":"create","params":{"title":"New task","project":"api","priority":"high"}}
{"action":"done","task_id":"t_abc123"}
{"action":"claim","task_id":"t_def456","params":{"agent":"builder"}}
{"action":"note","task_id":"t_abc123","params":{"text":"progress update"}}
```

### System

```bash
clawtasks doctor                         # health check
clawtasks config show                    # resolved config
clawtasks version                        # version
```

## Agent identity

Always pass `--actor agent:<name>` when operating as an agent:

```bash
clawtasks add "task" --actor agent:builder
clawtasks done <id> --actor agent:claw
```

## Short IDs

All commands accept ID prefixes (minimum 4 chars):

```bash
clawtasks show t_ab12      # resolves to full ID
clawtasks done t_ab12
```

## Output formats

- `--json` — JSON output for parsing
- `--format '{{.ID}} {{.Title}}'` — Go template
- Default: human-readable table/detail

## Architecture notes

- Event-sourced: all changes are append-only events
- SQLite with WAL mode + FTS5 full-text search
- JSONL event log at `~/.local/share/clawtasks/logs/events.jsonl`
- Config: `~/.config/clawtasks/config.json`
- Database: `~/.local/share/clawtasks/state/clawtasks.db`

## Recurring Tasks

```bash
clawtasks recurring add "Daily standup" --schedule daily --project team --due-offset 1d
clawtasks recurring add "Weekly review" --schedule weekly --due-offset 7d
clawtasks recurring list [--all] [--json]
clawtasks recurring delete <id>
clawtasks recurring enable <id>
clawtasks recurring disable <id>
clawtasks tick                # Fire all due recurring templates → creates tasks
```

Schedules: `daily`, `weekly`, `monthly`, `weekdays`
Due offsets: `7d`, `2w`, `1m`, `24h` (auto-calculated from fire time)

## Auto-Assign Rules

```bash
clawtasks assign-rule add "API to builder" --project api --assign-to builder
clawtasks assign-rule add "Security to claw" --tags security --assign-to claw
clawtasks assign-rule add "Urgent escalation" --priority urgent --assign-to claw
clawtasks assign-rule list [--json]
clawtasks assign-rule delete <id>
```

Rules are checked on every `clawtasks add` — matching tasks get auto-claimed.
Match criteria: project, tags (any match), priority. First matching rule wins.

## HTTP API

```bash
clawtasks serve [--addr :8374]
```

Endpoints:

- `GET /health` — health check
- `GET /tasks?status=&project=&tags=&priority=&claimed_by=&limit=` — list tasks
- `POST /tasks` — create task (JSON body: CreateParams)
- `GET /tasks/:id` — get task (short IDs work)
- `PATCH /tasks/:id` — update task
- `DELETE /tasks/:id` — delete task
- `POST /tasks/:id/done` — mark done
- `POST /tasks/:id/claim` — `{"agent": "name"}`
- `POST /tasks/:id/release` — release claim
- `POST /tasks/:id/block` — `{"reason": "..."}`
- `POST /tasks/:id/unblock`
- `POST /tasks/:id/note` — `{"text": "..."}`
- `GET /tasks/:id/events` — event history
- `POST /next` — `{"claim_as": "agent", "project": "..."}` pick + claim top task
- `GET /search?q=` — full-text search
- `GET /stats?project=` — status counts
- `GET /recurring` — list recurring templates
- `POST /recurring/tick` — fire due templates
- `GET /assign-rules` — list auto-assign rules

Headers: `X-Actor: agent:name` for actor identity (defaults to "api")

## Purge (Bulk Cleanup)

```bash
clawtasks purge 2026-01-01 --dry-run   # Preview what would be deleted
clawtasks purge 2026-01-01 --force     # Delete done tasks before date
```

## Template Variables in Recurring Titles

```bash
clawtasks recurring add "Standup {{date}} ({{day}})" --schedule daily
# Expands to: "Standup 2026-03-04 (Wednesday)"
```

Available: `{{date}}`, `{{day}}`, `{{month}}`, `{{year}}`, `{{week}}`

## API Authentication

```bash
# Via flag
clawtasks serve --token mysecret

# Via config.json
{"api": {"addr": ":8374", "token": "mysecret", "cors_origins": ["http://localhost:3000"]}}

# Via env
export CLAWTASKS_API_TOKEN=mysecret
```

All endpoints except `/health` require `Authorization: Bearer <token>` when token is set.

## M3 Workflow Additions

### Subtasks

```bash
clawtasks subtask <parent-id> add "Implement JWT" --priority high
clawtasks subtask <parent-id> list [--json]
clawtasks subtask <task-id> set <parent-id>
clawtasks subtask <task-id> unset
```

### Comments

```bash
clawtasks comment <task-id> "Started implementation" --actor agent:builder
clawtasks comment <task-id>    # list comments
```

### Priority Escalation + Maintenance

```bash
clawtasks escalate [--today YYYY-MM-DD] [--dry-run] [--json]
clawtasks maintain [--today YYYY-MM-DD] [--dry-run] [--json]
```

### New API routes

- `POST /tasks/:id/subtasks`, `GET /tasks/:id/subtasks`
- `POST /tasks/:id/comments`, `GET /tasks/:id/comments`
- `POST /maintain`

### New hooks

- `on-comment/`, `on-subtask/`, `on-escalate/`, `on-maintain/`
