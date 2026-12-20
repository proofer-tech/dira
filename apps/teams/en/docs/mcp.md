---
title: "Engine MCP: the ticket queue in Claude Code"
description: "Manage the dira ticket queue from an MCP client such as Claude Code, Claude Desktop or Cursor. Connect with dira mcp or the MCP section in settings."
---
# Engine MCP

> The `dira mcp` command, the HTTP server, and the `MCP` section in settings ship
> in v1.2.19 and later. If `dira mcp` fails with a command-not-found error or settings has no `MCP`
> section, your app is older than that. Update the app to v1.2.19 or later. If you can't update
> right now, point your client at the server with `python3` as in
> [Connecting without the app](#connecting-without-the-app).

Any client that speaks MCP (Claude Code, Claude Desktop, Cursor, and so on) can work a dira queue.
You create tickets, read them, append sections, run workers, and interject in running sessions from
inside that client's conversation. Every engine operation you do from the app or a shell can also
be done over MCP.

## What you can do

Common operations are named tools.

| Tool | What it does |
|---|---|
| `projects` | Returns the projects registered in the app and their queue roots (`~/.config/dira/gui-projects.json`) |
| `queue_list` | Open tickets. Same as `<w>.sh list` |
| `dispatch` | Runs a worker once. Pass the worker name in `worker` |
| `dryrun` | Shows what would be picked, without running anything |
| `reap` | Reclaims tickets whose session died |
| `unassign` | Releases a ticket. Arguments `hash` and `force` |
| `ticket_find` | Finds a ticket's path by hash (`tickets.py find`) |
| `ticket_read` | Reads a ticket's full body |
| `ticket_create` | Creates a new `<8-char hash>.md` from frontmatter and body. `title` and `kind` are required in `fm`. A missing `kind`, or one outside `request`, `work`, and `feedback`, is refused. A `request` without `persona` gets `pm`, and the response reports it in `defaulted`. When `kind` is not `request`, `persona` is required. To build on a remote commit, put its SHA in `requires`. Fails if the hash exists. See [Handing work over](#handing-work-over-ticket-create) |
| `ticket_append` | Looks up the hash's current filename again and appends a section. Fails on zero or two-plus files |
| `ticket_done` | Renames `.wip` to `.done`. No other rename |
| `interject` | Sends one interjection line to a running session, by the same path as the screen's interject |
| `awaiting_list` | Collects tickets awaiting an answer, with their questions. Without `root` it scans every registered project. See [Handing answers to another agent](#handing-answers-to-another-agent) |
| `ticket_answer` | Answers a ticket that is awaiting an answer. Creates the same file as the screen's `Write an answer` form |
| `ticket_status` | Returns a ticket's current state. Takes `hash` or `uri`, and `hashes` fetches several tickets at once. See [Following a ticket's status](#following-a-tickets-status) |
| `ticket_wait` | Waits until the ticket's state differs from `since`, then returns it. See [Following a ticket's status](#following-a-tickets-status) |
| `graph_query` | Asks the ontology (`graph.py query`) |
| `ontology_objects` `ontology_object` `ontology_search` | Read ontology objects as a list, one at a time, or by search. See [Reading the ontology](#reading-the-ontology) |
| `ontology_versions` `ontology_version` `ontology_schema` | Read an object's past versions and the ontology schema. See [Reading the ontology](#reading-the-ontology) |
| `env_list` `env_create` `env_replace` `env_delete` | Manage project environment variables. Values never appear in a response |
| `project_register` | Registers a queue you already made in the app's project list. Arguments `path` `name` `id`; it runs the same checks as registering on the screen. See [Handing project registration and settings to another agent](#handing-project-registration-and-settings-to-another-agent) |
| `project_rename` | Renames a registered project. Arguments `id` `name` |
| `project_reorder` | Reorders the project list. Argument `ids` |
| `project_unregister` | Removes a project from the list only. Queue files are not deleted |
| `settings_get` | Reads this computer's settings (language, autonomy, autopilot, multi-account, session limit) |
| `settings_set` | Changes only the settings of this computer you pass as arguments |
| `project_settings_get` | Reads one queue's integration branch, `Empty the working tree while idle` state, and worker list |
| `project_slim` | Turns one queue's `Empty the working tree while idle` on or off |
| `ops_status` | Tells you whether the executor tools are attached. See [Creating and configuring a project without the screen](#creating-and-configuring-a-project-without-the-screen) |

Work that used to be screen-only, such as creating a project, adding a worker, or editing a persona,
attaches separately as executor tools. There are too many names for the table above, from
`project_create` to `ticket_save`, so they are grouped in [Executor tool list](#executor-tool-list).

Anything not in that table goes through `engine_exec`. Give `program` one entry from the allowlist
below and `args` an array of arguments. It runs without a shell and returns `{rc, stdout, stderr}`.
The `timeout` limit defaults to 600 seconds.

- `tickets.py` `graph.py` `learn.py` `dira_env.py`
- `workers/<w>.sh` - only worker files that actually exist inside the queue root
- `push.sh` `token-rotate.sh` - `push.sh` takes `cwd`, which must be an existing directory under the queue root's `worktrees/`

For example, to claim a ticket by hand with `handclaim`, set `program` to `tickets.py` and `args` to
`["handclaim", "<ticket path>"]`. When the engine gains a subcommand, it is reachable this way too.

### Handing work over - `ticket_create`

An outside agent hands work to this queue with `ticket_create`. The three keys in `fm` are handled like
this.

| Key | Required | When left out |
|---|---|---|
| `title` | Yes | The ticket is refused and not created. An empty string is refused too |
| `kind` | Yes | The ticket is refused and not created. An empty string, or any value other than the three below, is refused too |
| `persona` | Only when `kind` is not `request` | Filled with `pm` if `kind` is `request`; refused otherwise |

Pick `kind` by how you are handing the work over.

- `request` - something a person is asking for. pm splits it into work tickets, and qa judges the
  result when the work is done. If you don't know who should take it, pick this.
- `work` - a job for a persona you already know. It goes straight to that persona.
- `feedback` - a report or critique. The persona that receives it opens follow-ups or closes it.

Leave out `kind` and no ticket is created; you get the error "`kind`가 필요합니다. 사람이 맡기는 요구는
`request`(pm이 쪼갭니다), 페르소나에게 바로 시키는 일은 `work`, 보고와 비평은 `feedback`입니다" ("`kind` is
required. A request a person hands over is `request` (pm splits it), a job you give a persona directly
is `work`, and a report or critique is `feedback`"). Other values such as `answer` or `tc` are refused
as well, and the error shows the value you sent and the allowed list. Leading and trailing spaces are
ignored, but case is not, so `Request` is refused.

A `request` without `persona` gets `pm`, and the response says so with `"defaulted": {"persona": "pm"}`.
If nothing was filled in, there is no `defaulted`. A ticket whose `kind` is `request` is dispatched
right after it is created, and the result is in the response's `dispatch`. If every worker is busy, it
is assigned on cron's next tick.

A `work` or `feedback` ticket needs the persona that should take it in `persona`. Without it, no ticket
is created and the error says `persona` is required.

#### Building on a commit just merged on the remote

The engine does not fetch origin. Sessions start from the project's local integration branch, and
merging origin into that branch is the project owner's job. So if the work builds on a PR that was
just merged on GitHub, put that merge commit's SHA in the `requires` array. `requires` is not inside
`fm`; it is an argument next to `fm`.

```json
{"fm": {"title": "Rework the settings screen to match the mockup board"}, "body": "...", "requires": ["3f2a9c1"]}
```

`ticket_create` checks that each SHA is on the local integration branch. It does not fetch. If all
of them are there, it writes `requires:` into the frontmatter and creates the ticket. If any is
missing, no ticket is created and the call is refused like this.

```text
로컬 통합 브랜치 main에 3f2a9c1가 아직 없습니다. 프로젝트 주인이 origin을 로컬 main에 병합한 뒤 다시 부르세요
```

That reads "Local integration branch main doesn't have 3f2a9c1 yet. Call again after the project
owner merges origin into local main." The agent cannot clear this refusal itself. Ask the project
owner to merge origin into the local integration branch, then call again with the same arguments
once the merge is done. If you create the ticket without `requires`, the session starts from code
that doesn't have that commit.

### Reading the ontology

The six tools starting with `ontology_` read the `.md` files under the ontology location's
`objects/` `versions/` `_ontology/` directly and return JSON. They arrive in a version later than
v1.2.19, so if no tool name starting with `ontology_` appears in the tool list, update the app. They
go through the same code the web uses to view the ontology in the
[remote queue](/docs/remote#viewing-the-ontology-on-the-web), so both give the same answers. Every
call reads the files fresh.

| Tool | Arguments | Returns |
|---|---|---|
| `ontology_objects` | `types` `cursor` `limit` | The objects under `objects/`, in path order, without bodies. `limit` defaults to 200, at most 1,000. If more remain, a `cursor` is attached; call again with that value as `cursor` for the next page |
| `ontology_object` | `name` `backlinks` | One object plus its body (`body`) and the raw file (`content`). If there is none, `object` is `null`. With `backlinks` set to `true` it also returns the links that point at this object |
| `ontology_search` | `q` `types` `limit` | Objects whose name, title, property values, or body contain `q`, each with about 100 characters around the first match (`excerpt`). Matches on name or title come first. `limit` defaults to 20, at most 100 |
| `ontology_versions` | `name` | That object's past versions, each with version name, path, `sha256`, and modified time |
| `ontology_version` | `name` `version` | The raw text and `sha256` of one past version. If there is none, `content` is `null` |
| `ontology_schema` | none | The object type (`object_types`) and link type (`link_types`) definitions in `_ontology/` |

An object comes as `{name, type, path, sha256, title, props, links}`. `props` is the frontmatter
minus `name` `type` `links`, and `links` is `[{type, to, props}]`. A file whose frontmatter cannot be
parsed is left out of the objects and listed in `errors` with its path and a reason. The five
reasons are in [Remote queue](/docs/remote#viewing-the-ontology-on-the-web). `ontology_objects`
carries `errors` only on the first page.

`graph_query` asks questions of the graph built from the ontology; these six read the file contents
as structure. When you need one object's properties or body, call `ontology_object`.

Remote job sessions do not get this MCP server automatically. For a session there to use these
tools, the persona's `mcp.json` must include the `dira mcp` server.

### Handing answers to another agent

A ticket whose session left a `## 질문 n` section and stopped is locked as
[awaiting an answer](/docs/states#three-markings-that-are-not-lanes). You don't have to answer it on
the screen. Hand it to another agent that has dira MCP connected (Claude Cowork, for example), and
that agent handles it with two tools, without opening a browser. If `awaiting_list` and
`ticket_answer` are missing from the tool list, update the app.

You can hand it over like this.

> Using dira MCP, collect the tickets awaiting an answer across the registered projects, and answer
> each question by picking options or writing the answer yourself. If you can't decide on a
> question, don't answer it; ask me.

The agent calls `awaiting_list` first. With `root` it looks at that queue only; without it, every
registered project. The tickets it returns are the same ones that carry the `Awaiting answer` badge on
the screen. They come in project order, and within a project the ticket that has waited longest comes
first. A project whose queue root can't be read is skipped and listed in `skipped` with the project
and the reason. Each item carries these values.

| Key | Meaning |
|---|---|
| `project` `root` | Project name and queue root |
| `hash` `title` `persona` | Ticket hash, title, and assigned persona |
| `awaiting` | The hash that becomes the answer file's name |
| `round` `question` | The `n` of the last `## 질문 n` section, and that section in full |
| `items` | The questions read from that section, `[{number, title, options: [{letter, label}]}]` |

`items` only reads a section whose questions start with `### 1.` or `### 1-1.` and whose options
start with `(a)` or `(a-1)`. For a section in any other shape, `items` comes back as an empty array;
the agent then reads the full `question` and writes the answer itself.

The answer goes to `ticket_answer` along with `hash`. There are two arguments for the answer,
`picks` and `text`, and at least one is required. Given both, the lines built from `picks` come
first, then one blank line, then `text`.

- `picks` is the chosen options, shaped `[{number, letters, note}]`. `number` is the question number
  (the `number` in `items`), `letters` is an array of the chosen letters, and `note` is anything to
  add to that question. `note` is optional. `picks` turns into the same line the screen builds when
  you pick options. For example, `{"number": "1", "letters": ["a", "a-1"]}` becomes the single line
  `1.(a)(a-1)`.
- `text` is an answer written out. Use it when no option fits or `items` is empty.

`ticket_answer` checks in the same order as the screen, and if any check fails it creates no file.
The ticket must be awaiting an answer right now, and the same answer must not exist yet. The numbers
and letters in `picks` must actually appear in the last question section, and a sub-letter such as
`a-1` is accepted only when its parent letter `a` is picked too. The error message says which check
failed.

Once the checks pass, it creates `tickets/<awaiting>.done.md`, identical down to the character to the
file the screen's `Write an answer` form creates. The moment that file exists the lock is released and the
ticket goes back on the queue for a worker to pick up. The tool then wakes a worker once. The
response is `{path, round, body, dispatch}`, with that result in `dispatch`. If waking the worker
fails, the answer file still stays, and the next worker run picks the ticket up.

### Following a ticket's status

After you create a ticket over MCP, you can keep receiving what happens to it in the same conversation. You
don't have to re-read it with `ticket_read` to find out whether a worker picked it up, stopped with a
question, or finished. There are three ways to receive updates, depending on what your MCP host (the client
you attached dira MCP to) supports. If `ticket_status` and `ticket_wait` are missing from the tool list,
bring the app up.

#### Which one is my host?

| What the host supports | How to receive |
|---|---|
| MCP spec `2026-07-28` and the tasks extension (`io.modelcontextprotocol/tasks`) | [Following a task handle](#following-a-task-handle) |
| Resource subscriptions. On earlier specs (`2025-06-18`, `2025-11-25`) this applies only when attached over stdio | [Resource subscriptions](#resource-subscriptions) |
| Neither, or an earlier-spec host attached over HTTP | [Polling with tools](#polling-with-tools) |

To find out which applies, look in the host's documentation for the MCP spec version it supports and for
the "tasks" and "resource subscriptions" entries. If the documentation doesn't settle it, call
`ticket_create` once and look at the response. If it arrives as `"resultType": "task"` with a `task`
object, you are in the first case. If the usual result JSON arrives with a `dira://ticket/...` link
(`resource_link`) at the end, the host did not declare the tasks extension. In that case, whether you can
subscribe to that link separates the second case from the third.

The third way works on every host. If you aren't sure the first two work, start with `ticket_wait`.

#### The four states

All three ways return the same state values. They map the ticket's state onto the MCP task state
(`status`), with a human-readable explanation in `statusMessage`.

| Ticket | `status` | `statusMessage` | What to do |
|---|---|---|---|
| Waiting | `working` | `대기 - 아직 워커가 안 잡았다` (waiting - no worker has picked it up) | Wait |
| In progress | `working` | `진행 중 - <the worker that has it>`. If the session is stuck, `막힘 - <first line of the block>` (blocked) | Wait. If blocked, read the `## 블록` section with `ticket_read` |
| Awaiting an answer | `input_required` | The title of the last `## 질문 n` section | Post an answer (below) |
| Done | `completed` | `완료` (done) | Read `result` (below) |

Waiting and in progress both have `status` `working`, so tell them apart by the leading words of
`statusMessage`. When a session couldn't finish the job and filed a continuation ticket, the original
ticket doesn't count as done even if it is `.done`. dira follows the continuation tickets to the end and
returns the state of the last one. dira doesn't use `failed` or `cancelled`. If no ticket file matches the
hash, you get an error (-32602) instead of a state.

**When awaiting an answer.** The state comes with `inputRequests`. Each question in the last question
section has one key such as `q1` or `q2`, and the value holds the question title and the letters of the
choices. You can answer either of two ways, whichever is easier.

- A host that uses the tasks extension puts the answer under the same key in `inputResponses` of
  `tasks/update`. The value looks like `{"letters": ["a"], "note": "anything to add"}`, and `note` can be
  omitted.
- Any other host calls `ticket_answer`. Its arguments are in
  [Handing answers to another agent](#handing-answers-to-another-agent).

Both paths create the same file as `Write an answer` on the screen. Once the answer is posted, the ticket
goes back on the queue and its state returns to `working`.

**When done.** `result` holds the ticket's result in the shape of a tool result. The first item of
`content` is the full text of the ticket's `## 결과` section, followed by one `dira://ticket/...` link per
follow-up ticket. Follow-up tickets are the tickets that point to this one with `req:` and the handoff
tickets written as `-> <hash>` in `## 결과`. The same content is also in `structuredContent` as
`{hash, state, result, followups}`. To learn a follow-up ticket's state, follow its link the same way
again.

#### Following a task handle

You use this way when the host puts `io.modelcontextprotocol/protocolVersion: "2026-07-28"` in the
request's `_meta` and declares `io.modelcontextprotocol/tasks` in the request's
`clientCapabilities.extensions`. A request that doesn't declare it gets no task handle. In this case the
three tools below return a task handle instead of the usual result.

| Tool | The ticket the handle points to |
|---|---|
| `ticket_create` | The ticket it created |
| `ticket_answer` | The original ticket you answered |
| `dispatch_now` (launches a worker right now) | The ticket named by `hash`. If you leave out `hash`, the usual result arrives with no handle |

A handle looks like this.

```json
{"resultType": "task",
 "task": {"taskId": "dira://ticket/caff757c?root=%2FUsers%2F<나>%2FProjects%2Fapp%2F.dira",
          "ticketHash": "caff757c", "status": "working",
          "statusMessage": "대기 - 아직 워커가 안 잡았다",
          "ttlMs": null, "pollIntervalMs": 5000}}
```

The host keeps the `taskId` as is and calls `tasks/get` to read the state again. `pollIntervalMs` is 5000,
so once every 5 seconds is enough. To receive updates only when something changes, without waiting, put
the `taskId` in `notifications.taskIds` of `subscriptions/listen`. Then every time the state changes, the
whole task state arrives in `notifications/tasks`. If you request `taskIds` on a request that didn't
declare the tasks extension, you get an error (-32021).

The `taskId` is a URI that holds the ticket hash and the queue root, so it never expires (`ttlMs` is
`null`) and still resolves after the MCP server restarts. `tasks/cancel` returns only an empty response
and doesn't touch the ticket. The ticket stays on the queue and workers keep handling it.

#### Resource subscriptions

Each ticket and the queue list are also open as MCP resources. Reading one returns JSON
(`application/json`).

| URI | What you get when you read it |
|---|---|
| `dira://ticket/<hash>?root=<queue root>` | The task state above plus `title`, `kind`, `persona`, and `owner` |
| `dira://queue?root=<queue root>` | The open ticket list, the same as `queue_list` |
| `dira://awaiting` | The awaiting-answer list, the same as `awaiting_list` (all registered projects) |
| `dira://projects` | The project list, the same as `projects` |

`resources/list` shows only the queue list, the awaiting-answer list, and the project list. A ticket URI
appears only as the template `dira://ticket/{hash}{?root}`, so it is easier to use the link attached to the
response that created the ticket. `root` is the absolute path of the queue root, percent-encoded.

How you subscribe depends on the spec the host speaks.

- If you attached an earlier-spec host over stdio, give the URI to `resources/subscribe`. When that
  resource changes, `notifications/resources/updated` arrives with that URI, and the host reads the new
  content with `resources/read`. To end the subscription, call `resources/unsubscribe`.
- A `2026-07-28` host subscribes with a single `subscriptions/listen` request. Put the list of URIs in
  `resourceSubscriptions`. Turn on `resourcesListChanged` to also receive projects being registered or
  removed, and `toolsListChanged` to also receive changes to the tool list. The server first returns the
  accepted items in `notifications/subscriptions/acknowledged`, then sends a notification each time
  something changes. If you attached over HTTP, the response to that request stays open as an event stream
  (SSE), and closing the connection ends the subscription. If you attached over stdio, it ends when you
  cancel that request with `notifications/cancelled`.

The server checks the subscribed queue's ticket files every 2 seconds to find changes, so a notification
arrives about 2 seconds after the actual change. If you attached an earlier-spec host over HTTP, the
server has no way to send anything first, so it doesn't accept subscriptions. Use the next way in that
case.

#### Polling with tools

Even if the host uses neither the tasks extension nor resource subscriptions, two tools give you the same
state. Both return the same JSON as the four states above.

- `ticket_status` returns the current state right away. Give it one `hash` or `uri`, or give `hashes` an
  array of hashes to get several tickets at once as `{tasks: [...]}`.
- `ticket_wait` takes the `status` you received last in `since`, and waits until the state differs from
  that value before returning. The upper limit on the wait is `timeout_s`, 50 seconds by default and 300
  at most. If `changed` in the result is `true`, the state changed. If it is `false`, it returned because
  time ran out. If you leave out `since`, it returns right away without waiting.

You can hand it to an agent like this.

> Create a ticket with dira MCP, call `ticket_wait` repeatedly with the last `status`, and tell me each
> time the state changes. When it becomes `input_required`, show me the question, and when it becomes
> `completed`, summarize the `## 결과`.

`since` compares only `status`. Going from waiting to in progress is not counted as a change because both
are `working`, and `ticket_wait` keeps waiting until `timeout_s` runs out in the meantime. If you want to
know whether a worker has picked the ticket up, check `statusMessage` every time `changed` comes back
`false`.

### Getting notified when it finishes

`ticket_wait` receives the result only while the session that called it is waiting. If your session hands
work over and leaves the conversation, as a claude.ai project thread does, add `notify` to `ticket_create`.
When the work you handed over is all finished, or stops midway to wait for an answer, dira tells you first.
If `ticket_create` has no `notify` argument, update the app.

You can also create a `kind: request` without `notify`, and the ticket is still made. The result JSON then
carries a `hint` field, one English sentence telling you to add `trigger:<id>` or `webhook:<URL>` to `notify`
if you want to be told when the work finishes or a question comes up. If you attached `notify`, or `kind` is
not `request`, there is no `hint`. A session that is about to leave the conversation and received this field
has no way to hear about a question when it comes. Submit the same request again with `notify` attached.

When a Claude remote session such as claude.ai hands work over, create a poke-only trigger and attach it. It is
a scheduled task that has nothing to do at any set time and only reads the notification text and acts when dira
wakes it. The steps to create one are in
[Receiving it through a Remote scheduled task](#receiving-it-through-a-remote-scheduled-task), and you put its
id into `notify` as `trigger:<id>`.

```json
{"fm": {"title": "가입 화면에 소셜 로그인 버튼을 단다", "kind": "request"},
 "body": "...",
 "notify": ["trigger:trig_01AbCdEfGh", "webhook:https://example.com/dira-hook"]}
```

`notify` is an array of destinations and sits at the same level as `fm`. Only two destination formats are
accepted.

| Format | Where the notification goes |
|---|---|
| `trigger:<id starting with trig_>` | A Remote scheduled task on claude.ai. That task's session wakes up and receives the notification text |
| `webhook:<URL>` | A `POST` to that address. Only `https://` is accepted, and `http://` is accepted only when the host is `localhost` or `127.0.0.1` |

You can attach up to four destinations. If one contains whitespace, matches neither format, or there are
five or more, no ticket is created and an error is returned. When the check passes, one line appears in the
ticket frontmatter, `notify: trigger:trig_01AbCdEfGh webhook:https://example.com/dira-hook`, and the array
you passed comes back unchanged in the `notify` of the result JSON. In the app's ticket creation form, write
them in the `알림 받을 곳` field, one per line.

#### When a notification arrives

Starting from the ticket that carries the notification (the root), dira gathers its follow-up tickets all
the way down. A follow-up is a ticket that points to the root with `req:` or a handoff ticket written as
`-> <hash>` in `## 결과`, and follow-ups of follow-ups are traced too. What it gathers is the tree. The
`archive-manager` ticket that the completion trigger creates is not work you handed over, so it is left out
of the tree.

A `request` being `completed` does not mean the work is all done. When pm splits the request into work
tickets and closes it as `.done`, that one `request` becomes `completed` at that moment, but the work
tickets it was split into start running from then on. So the notification is decided by the state of the
whole tree.

| Tree status | Condition |
|---|---|
| `input_required` | At least one ticket in the tree is waiting for an answer |
| `completed` | Every ticket is complete. A hash not found in the queue (`unknown`) counts as complete |
| `working` | Anything else |

A notification is sent at two moments. One is not sent each time a child ticket finishes.

- `tree.completed` - Sent once, when the tree status first becomes `completed`. Once this notification is delivered, dira stops watching that root.
- `tree.input_required` - Sent every time a ticket in the tree newly starts waiting for an answer. If the same ticket stops again on a second question, it is sent again.

The app sends the notifications. While the app is running it checks the trees of registered projects about
every 60 seconds, so a notification arrives around one minute after the tree finishes. While the app is
off, notifications pause too, and when you turn the app back on it continues sending the backlog.

#### What a notification contains

A webhook gets the JSON below for both kinds. A Remote scheduled task gets a shorter text in a fixed
format, which is described in [Receiving it through a Remote scheduled task](#receiving-it-through-a-remote-scheduled-task).

```json
{"id": "caff757c-done",
 "event": "tree.completed",
 "queue": {"root": "/Users/<me>/Projects/app/.dira", "project": "app"},
 "root": {"hash": "caff757c", "title": "가입 화면에 소셜 로그인 버튼을 단다", "kind": "request"},
 "status": "completed",
 "nodes": [
   {"hash": "caff757c", "title": "...", "kind": "request", "persona": "pm", "status": "completed",
    "result": "작업 티켓 둘로 나눴다", "commits": []},
   {"hash": "1b2c3d4e", "title": "...", "kind": "work", "persona": "developer", "status": "completed",
    "result": "로그인 버튼과 콜백 라우트를 넣었다", "commits": ["9f8e7d6"]}],
 "input": null,
 "at": "2026-12-16T06:10:00+09:00"}
```

| Key | How to read it |
|---|---|
| `event` | `tree.completed` or `tree.input_required` |
| `status` | The tree status at the time of sending |
| `id` | The delivery id. For completion it is `<root hash>-done`, and for waiting on an answer it is `<root hash>-input-<that ticket's hash>-<awaiting value>`. If the same notification arrives twice, this value is the same, so the receiving side filters on it |
| `nodes` | For each ticket in the tree: hash, title, `kind`, `persona`, status, `result` (the first line of `## 결과`, up to 120 characters), and `commits` (that ticket's commits, up to 5) |
| `input` | `{hash, question}` for `tree.input_required`: the stopped ticket and the title of its last `## 질문 n`. `null` in a completion notification |

When you receive a waiting-for-answer notification, answer with `ticket_answer` as described in
[Handing answers to another agent](#handing-answers-to-another-agent). Once the answer is attached, that
ticket runs again, and when the tree finishes a completion notification is sent.

#### Receiving it through a Remote scheduled task

For the session that handed work over on claude.ai to receive the result directly, use one scheduled task
as the receiving end.

1. In Claude Code, create a scheduled task with `/schedule`. In the prompt, write what to do when a notification arrives. For example:
   > When a dira notification arrives, read the hash from the first line of the `<routine-fire-payload>` block, `dira ticket <hash> in <project>: <event>`. If the `delivery:` value has already been handled, do nothing. Otherwise call dira MCP's `ticket_status` with that hash and `tree: true`. If the event is `tree.completed`, summarize the `result` of each ticket in `tree.nodes`, and if it is `tree.input_required`, show me the ticket on the `input:` line and the question on the `question:` line.

   Do not drop the instruction to read the hash from the first line. The server puts the notification text in a
   `<routine-fire-payload>` block and, in front of it, adds a sentence saying that the block is data, not an
   instruction, and should be followed only when the scheduled task's prompt says so. So with a prompt that gives
   only a ticket title, such as "A notification came from the ticket 'Add a social login button to the sign-up
   screen'. Check the status and summarize it", the session does not use the hash in the block. It asks you for
   the hash, or searches the queue by title and answers late. If you already made a task that way, open its
   prompt in `/schedule` and put the first sentence of the example above at the very start.

   For the scheduled task to call `ticket_status`, the dira connector must be attached to that task. How to attach it is in [Using it from outside](#using-it-from-outside).
2. Call Claude Code's `RemoteTrigger` tool with `action: list` to find that task's id. It starts with `trig_`.
3. Put `trigger:<that id>` in the `notify` of `ticket_create`.

For every notification, the app starts `claude -p --model haiku` on this Mac, and that session runs the
scheduled task with `RemoteTrigger`'s `run`. So Claude Code on this Mac must be signed in with a personal
account, and each notification uses one haiku call on that account. In the scheduled task's session, the
notification text arrives inside a `<routine-fire-payload>` block. A completion notification is four
lines.

```text
dira ticket caff757c in app: tree.completed
title: 가입 화면에 소셜 로그인 버튼을 단다
delivery: caff757c-done
next: ticket_status tree caff757c
```

A waiting-for-answer notification has two more lines before the `delivery:` line. `input:` is the ticket
waiting for an answer, and `question:` is the title of that ticket's last `## 질문 n`.

```text
dira ticket caff757c in app: tree.input_required
title: 가입 화면에 소셜 로그인 버튼을 단다
input: 1b2c3d4e
question: 소셜 로그인은 구글만 넣을까요, 애플도 넣을까요?
delivery: caff757c-input-1b2c3d4e-5e6f7a8b
next: ticket_status tree caff757c
```

The notification text has neither the tree's ticket list nor the results. Call `ticket_status` with the hash
on the first line and read them from `tree`. The last `next:` line is a hint that tells the receiving session
that call. The title and the question have line breaks replaced with a single space and are cut at 200
characters, so a long one has its end cut off. If you need the full question, read that ticket with
`ticket_status`. A webhook body is different: it is the JSON in
[What a notification contains](#what-a-notification-contains) as is.

Running a scheduled task has no mechanism to prevent duplicates, so if a request is sent again without a
response having been received, the same notification can arrive twice. Have the receiving prompt filter on
the `delivery:` value.

#### Receiving it through a webhook

The JSON above is sent as the body in a `POST` to the webhook address. Five headers are attached.

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `X-Dira-Event` | The same value as `event` |
| `X-Dira-Delivery` | The delivery id (the same value as `id`) |
| `X-Dira-Timestamp` | The send time (Unix seconds) |
| `X-Dira-Signature` | `sha256=<hex>`. The HMAC-SHA256 of `<X-Dira-Timestamp>.<body bytes>` |

The signing key is `secret` (a 64-character hex string) in `~/.config/dira/notify.json`. The app creates it
when it first sends a notification and sets the file permissions to 0600. Copy this value to the receiving
server and recompute the signature for every request to compare.

```python
import hashlib, hmac

def verify(secret: str, headers, body: bytes) -> bool:
    msg = headers["X-Dira-Timestamp"].encode() + b"." + body
    want = "sha256=" + hmac.new(secret.encode(), msg, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, headers["X-Dira-Signature"])
```

Use the body exactly as the bytes you received. If you parse the JSON and serialize it again, the signature
will not match. A reply with 2xx within 10 seconds counts as delivered. If the same `X-Dira-Delivery`
arrives again, do not process it and just return 2xx.

#### When no notification arrives

First check that the engine that sends notifications is installed. The app calls `notify.py` at a fixed path,
so if this file is missing, no notification has ever gone out.

```bash
ls ~/.config/dira/bin/engines/notify.py
ls <queue root>/notify/
```

If the first line ends with `No such file or directory`, the engine has not been baked in yet. Update the dira
app to the latest version, wait a few minutes, and look again. If the file exists but the second line fails, no
notification has run in that queue yet, because `notify.py` creates `<queue root>/notify/` the first time it
runs. Keep the app open and look again in about two minutes. If it is still missing, check that the app is
running and that the project is registered in the app.

If you give `tree: true` to `ticket_status` or `ticket_wait`, the result gets `tree: {status, nodes, notify}`
attached. In that case `ticket_wait` returns when the tree status differs from `since`.

```json
{"hash": "caff757c", "tree": true}
```

`tree.notify` is the record of attempts made for that root, and one line is one attempt. The record is also
in `notify/<root hash>.log` at the queue root.

```text
2026-12-16T06:10:03+09:00 caff757c-done trigger:trig_01AbCdEfGh fail 1/5 HTTP 401
2026-12-16T06:10:04+09:00 caff757c-done webhook:example.com ok
2026-12-16T06:11:05+09:00 caff757c-done trigger:trig_01AbCdEfGh ok
```

For webhooks only the host is written, because the path and query of the address may contain a secret. Read
the record and sort the cause out like this.

| What you see | Cause and what to do |
|---|---|
| `tree.status` is `working` | The tree has not finished yet. Look in `nodes` for tickets that are `working` |
| `tree.status` is `completed` but `notify` is empty | The app is off or has just started. If you keep the app on, it is sent about a minute later |
| `fail n/5` | Sending failed. A short reason is attached at the end of the line. It is sent again after 1 minute, 5 minutes, 30 minutes, and 2 hours |
| `giveup` | It failed five times and that notification stopped. It is not sent again, so read the result yourself with `ticket_status` |

The reason on a trigger line is the result of reading the record of the `claude` the app started and judging
it. Even if the model answers "sent", if it did not call `run` or that run request failed, it is recorded as
`fail` and sent again. Conversely, once the run request has succeeded with a 2xx, it is not sent again whatever
else goes wrong. The scheduled task has already run once, and sending again would wake one more receiving
session. In that case the discrepancy is attached after `ok`.

```text
2026-12-20T16:20:03+09:00 caff757c-done trigger:trig_01AbCdEfGh fail 1/5 auth_expired
2026-12-20T16:21:05+09:00 caff757c-done trigger:trig_01AbCdEfGh fail 2/5 no_call
2026-12-20T16:26:07+09:00 caff757c-done trigger:trig_01AbCdEfGh ok mismatch
```

| End of line | Meaning and what to do |
|---|---|
| `auth_expired` | The `claude` sign-in on this Mac has expired, so nothing could be sent. Start `claude` in a terminal and sign in again with a personal account. When the time to send again comes, it carries on as is |
| `no_claude` | The app could not find the `claude` executable. Install Claude Code or update the dira app to the latest version |
| `no_call` | The `claude` that was started did not call `RemoteTrigger`'s `run`. It usually clears on the next attempt, so wait. If it reaches `giveup`, read the result yourself with `ticket_status` |
| `HTTP 4xx`, `HTTP 5xx` | The request to run the scheduled task was rejected. For `HTTP 401`, sign in again as for `auth_expired`. For `HTTP 404`, check with `RemoteTrigger`'s `action: list` whether the trigger id in `notify` points to a task that has been deleted |
| `ok` | The text that was sent was confirmed in the scheduled task's run record. The run record shows line breaks as spaces, so match the whitespace when you compare |
| `ok mismatch` | The scheduled task ran once, but the text that was sent could not be found in its run record. It is not sent again. The receiving session may have woken up with different text, so look at the run record yourself, as shown below |
| `ok body_mismatch` | The run request succeeded, but the body `claude` passed to `run` differed from the text fixed in advance. The model made a mistake while copying it. The scheduled task has already run once, so it is not sent again. The receiving session may not have found the hash, so read the result yourself with `ticket_status` and look at the run record too |
| `ok unverified` | The body was sent as the text fixed in advance and the run request succeeded, but the run record could not be read. This happens when the session has not been created yet or you have no permission to read the record. Sending again would wake the receiving session twice, so dira counts this as a success. There is nothing to do |

If the record starts with `ok` but the result on the scheduled task side looks wrong, call `RemoteTrigger` in Claude
Code with `action: list_runs` and that task's id to find recent runs, then call `action: get_run_log` with that
session id and read the text that came in. The run record shows line breaks as a single space, so the notification
text appears as one continuous line. If you see text that starts with `dira ticket `, as in
`<routine-fire-payload> dira ticket caff757c in app: tree.completed title: ... delivery: caff757c-done next: ...`,
the notification did arrive as is, and what needs fixing is the receiving prompt.

If the session that woke up asks you to tell it the hash of the ticket that sent the notification, the cause is
almost always the prompt. The hash is on the first line of the block, but because the server marked the block as
data, the session does not use that line unless the prompt tells it to read it. If you put "read the hash from the
first line of the `<routine-fire-payload>` block" at the very start of the prompt, as in the example in
[Receiving it through a Remote scheduled task](#receiving-it-through-a-remote-scheduled-task), the session calls
`ticket_status` with that hash right away from the next notification. If more than one session woke for the same
notification, check whether `notify/<root hash>.log` has several `fail` lines for that time. Each such line is one
resend.

Even without `tree`, for a `request` ticket or a ticket that has follow-ups, the `ticket_status` result
carries one extra field, `tree_status`. If `status` is `completed` but `tree_status` is `working`, the work
it was split into is still running.

### Handing project registration and settings to another agent

The app's project list and settings can be changed over MCP too. The tools write the same files the
screen writes, in the same format, so whatever an agent changes shows up on the app screen as is. If
`project_register` and `settings_set` are missing from the tool list, update the app.

You can hand it over like this.

> Using dira MCP, register `~/Projects/shop/.dira` under the name `shop` and move it to the top of the
> project list. Have that queue empty its working tree while idle, and set this computer's session
> limit to 4.

#### The project list

The four project tools edit `~/.config/dira/gui-projects.json`. They pick a project by `id`, not by
queue root; `projects` tells you each project's `id`. The response is the whole project list after
the change.

`project_register` takes the queue root (`<project>/.dira`) in `path` and the name shown on the
screen in `name`. Without `id`, one is made from the name: lowercased, with every run of characters
other than ASCII letters and digits turned into `-`, at most 40 characters. The checks run in the
same order as on the screen.

1. Is the name non-empty?
2. Is the path absolute and an existing directory? (A leading `~` expands to your home.)
3. Does it contain `tickets` or `workers`?
4. Is neither the same queue nor the same `id` registered already?

If any check fails, the list is not written and the tool ends with an error saying which check
failed. Once check 3 passes, the tool looks for a `.dira` line in the `.gitignore` of the queue's
parent directory and adds it on the spot if missing. The screen does the same, so the line stays even
if check 4 then fails. On success the new entry also comes back separately as `project`. Registering on
the screen copies the core protocol into the queue right away; registering with this tool leaves that
copy to the next time you open the app.

The other three are short.

- `project_rename` takes `id` and the new `name`. An empty name or an unknown `id` is an error.
- `project_reorder` puts the projects in `ids` first, in that order, and appends the rest in their
  original order. To move one project to the top, pass just its `id`. Unknown ids are ignored.
- `project_unregister` removes the entry from the list and nothing else. It does not touch a byte of
  the queue directory or its tickets, so you can register the same queue again later with
  `project_register`. An unknown `id` is an error.

#### This computer's settings

`settings_get` and `settings_set` read and write the settings files under `~/.config/dira/`. These
settings apply to the whole computer regardless of queue, so they take no `root`. `settings_set`
accepts these keys.

| Key | Name on the screen | Value |
|---|---|---|
| `language` | `Language` | `ko` or `en` |
| `autonomy_level` | `Autonomy` | An integer from 1 to 5 |
| `autopilot` | `Autopilot` | `true` or `false`. `true` is accepted only when autonomy is 5 |
| `multitoken` | `Allow multi-account` | `true` or `false` |
| `multiplay` | `Simultaneous multi-account use` | `true` or `false` |
| `session_limit` | machine-wide session limit | An integer 0 or above. `null` removes the limit |

`settings_set` changes only the keys you pass. It checks every value first, and if any is wrong it
writes no file at all. Changing only autonomy leaves the autopilot value alone, and changing only
autopilot leaves the autonomy level alone, the same as the two controls on the screen. So if you
lower autonomy to 4 with autopilot on, autopilot reads as off, and raising autonomy back to 5 brings it
back on. To turn on autonomy 5 and autopilot together from 4 or below, pass `autonomy_level` and
`autopilot` in the same call.

The response is the `settings_get` result after the change. `settings_get` groups autonomy and
autopilot as `autonomy: {level, autopilot}` and the session limit as `session_limit: {limit, warn}`.
A `multitoken` of `null` means nobody has set it yet, so the app build's default applies. If the
limit file can't be read, `warn` is attached.

#### One queue's settings

`project_settings_get` and `project_slim` pick the queue by `root`, like the other tools.

`project_settings_get` returns `integration_branch` (the integration branch), `slim` (the
working-tree emptying state), and `workers` (the list of worker names). If the queue's
`integration-branch` file is missing or its first line can't be read as a branch name,
`integration_branch` is `null`. The screen fills the file in from git in that case; this tool only
reads and writes nothing.

`project_slim` takes `true` or `false` in `on` and turns
[Empty the working tree while idle](/docs/screens#empty-the-working-tree-while-idle) on or off. When
you turn it on and emptying is refused, the setting is still saved as on and the reason comes back in
the response's `message`, the same as the screen switch. The rest of the response is the
working-tree emptying state after the change.

Creating a new project, creating and deleting workers, and changing the integration branch are done
by the executor tools, not by the tools in this section. See the next section.

### Creating and configuring a project without the screen

Without opening the dira screen, another agent can create a new project and set up its workers over
MCP alone. The tools that do this are called executor tools. They call the same functions the
screen's buttons call, so the same input produces the same files as a project made on the screen.

Hand it to an agent like this:

> Use dira MCP to create a project in `~/Projects/shop`. Name it `shop`, integration branch `dev`.
> Set the ontology location to `~/Drive/shop-ontology`, and have every worker read `docs/DESIGN.md`
> as reference material. Add one more worker so there are two.

#### Open the app once first

The executor tools attach after you have opened the app once. On launch the app writes where the
executor lives to `~/.config/dira/ops.json`, and the MCP server reads that file to call the executor.
Once the file exists, the executor tools keep working after you close the app, because the executor
runs on its own without the screen server.

Check with `ops_status`. It takes no arguments.

| Key | Meaning |
|---|---|
| `available` | `true` means the executor tools are usable |
| `argv` | The command the MCP server uses to start the executor |
| `error` | Why `available` is `false`. If the file is missing, it says the file appears once you open the app |

If `available` is `false`, open the dira app once and close it. If the tool list still has no
`project_create`, reconnect the dira MCP server in your client. The MCP server asks the executor for
its tools when the client fetches the tool list, so a list fetched earlier won't have them. Even
while `available` is `false`, the tools in the table above, such as `queue_list` and
`ticket_create`, work as usual.

When an executor tool fails, the error message from the executor comes back as the tool error,
unchanged. Each call has a 300-second limit. `project_create` downloads skills, so it can take a
while depending on the network.

#### The order for setting up a project

The order is `project_create` -> `project_ontology_set` -> `project_context_set` -> `worker_create`.
After `project_create`, pick the project by either `id` (the registry id) or `root` (the queue root).

**1. Create it with `project_create`.** This does what the screen's new project form does. It creates
`.dira`, puts worker `w1` in crontab, registers the project in the app's project list, and installs
the default skills.

| Argument | Screen field | What goes in |
|---|---|---|
| `path` | `Project folder` | The parent folder of `.dira`. Created if missing |
| `name` | `Name` | The name shown on the screen |
| `branch` | `Integration branch` | The branch sessions push their results to. Empty is an error |
| `ontology` | `Ontology location` | Optional. Path to the ontology folder |
| `specDoc` | `Spec document` | Optional. Path to a spec file such as `docs/DESIGN.md` |
| `id` | `URL slug` | Optional. Made from the name if omitted |

The result carries one of `error`, `exists`, or `created`.

- `error` means the input was wrong. Nothing was created.
- `exists` means the folder already has a `.dira`. Nothing was created here either. If `queue` is
  `true`, it is already a usable queue, so register it with `project_register`.
- `created` carries the new queue root in `root`. Use it as `root` in the calls that follow. If
  `cron` is `false`, every file was made and only the crontab registration failed. The reason is in
  `cronError`, and the command to register by hand is in `registerCmd`. If `ontologyError` is
  present, only the ontology location was not set; set it again in the next step.

**2. Set the ontology location with `project_ontology_set`.** It takes one argument, `path`; an
empty string clears the location. It runs the same checks as saving the ontology location on the
screen. If you passed `ontology` in step 1 and got no `ontologyError`, it is already set, and
checking `value` with `project_ontology_get` is enough.

**3. Set reference material with `project_context_set`.** Reference material is the list of files
appended to the end of the session prompt. Pass `items` as `[{path, desc}]`. Without `worker` it
writes the shared list every worker reads (`context.sh`); with a worker name such as `w1` in
`worker`, it writes that worker file's `TICKET_CONTEXT`. The `items` you pass replace the whole list,
so to keep existing entries, read them with `project_context_get` and pass them along. To copy one
worker's list to another, give `project_context_copy` a `from` and a `to`.

**4. Add workers with `worker_create`.** Pass a name such as `w2` in `name`. `engine`, `model`, and
`effort` are optional and default, as on the screen, to `claude` and `No model`. It writes the worker
file, puts it in crontab, and creates the worktree. Once the new name shows up in
`project_settings_get`'s `workers`, it is done.

There are tools for changes after creation too.

- `project_settings_set` changes only the keys you pass, out of `integration_branch` and `slim`.
  Changing the integration branch also rewrites the places in the queue that use that name, as the
  screen does.
- `worker_stop` and `cron_unregister` remove only the worker's crontab line, and `cron_register` puts
  it back. The worker file and worktree stay.
- `worker_delete` deletes a worker. A worker with a running session is not deleted; the call fails
  with an error.

#### Executor tool list

The names are grouped the way the screen groups them. A name ending in `*` stands for several tools
starting with that prefix; `tools/list` has the exact names and arguments.

| Group | Tools |
|---|---|
| Creating a project | `project_create` |
| Project settings | `project_settings_set` |
| Ontology location and reference material | `project_ontology_get` `project_ontology_set` `project_context_get` `project_context_set` `project_context_copy` |
| Workers | `worker_list` `worker_create` `worker_delete` `worker_stop` `worker_retry_worktree` `cron_register` `cron_unregister` |
| Worker fix buttons | `project_repair` - pick what to fix with `kind` |
| Personas | `persona_*` |
| Squads | `squad_*` |
| Trash | `trash_*` |
| Skills | `skill_list` `skill_install` - install by address only |
| Market | `market_*` |
| Protocols | `protocol_*` |
| Epics | `epic_*` |
| Commands and schedules | `command_*` `schedule_*` |
| Ticket editing | `ticket_save` `ticket_frontmatter_set` `ticket_epic_set` `ticket_delete` `ticket_followup` `polling_dispatch_now` `polling_extend` `backoff_retry_now` |
| Ontology writes | `ontology_save` `ontology_create` `ontology_delete` `ontology_rename` `ontology_fix_schema` `ontology_publish_migration` `ontology_publish_import` `ontology_survey_submit` `ontology_metrics` |
| Emergency stop | `emergency_stop_get` - read only |

#### What MCP can't do

These stay on the screen.

- Turning emergency stop on or off. It is the safety switch a person throws to stop sessions, so an
  agent can't release it. Read whether it is on with `emergency_stop_get`.
- Credentials: tokens and accounts, engine profiles, login setup, Vercel, and webhooks. These are
  secrets, so they never pass through MCP responses.
- Usage statistics consent. A person consents to it directly, so there is no way for an agent to
  turn it on or off.
- Screen interaction: the home conversation, terminal, source control, explorer, browser tabs,
  selfish mode, and keyboard shortcuts. These handle screen state, so opening them over MCP would not
  let an agent do anything more. An agent uses the shell, git, and files directly.
- File uploads. Installing a skill from an uploaded file and ticket attachments are not accepted.
  Give `skill_install` an address instead.

### Choosing the queue

Every tool takes the queue root (`<project>/.dira`) as `root`. Without it the tool uses the
`TICKET_ROOT` environment variable, and without that it fails with `root가 필요합니다` (root is
required). `awaiting_list` is the one exception: without `root` it scans every registered project.
The four project tools and `settings_get` `settings_set` don't pick a queue, so they take no `root`.
Executor tools also accept a registry `id` instead of `root`, and they don't handle queues that are
not registered in the app.
If you don't know the root, call `projects` first. If you only work one project, set
`TICKET_ROOT` in the client's config.

### What MCP will not do

The queue rules hold over MCP. The only way to claim a ticket is the atomic link in `tickets.py`,
and the only tool that renames a ticket is `ticket_done`. No tool runs `push --force`,
`reset --hard`, `stash`, or a push to a remote.

## Connecting a client

There are two ways to connect: stdio and HTTP. The `MCP` section in settings shows the config for
both, each with a copy button. Paste the one you pick into your client's MCP server settings as one
server. Which file it goes in and what wraps it differ by client, so follow that client's docs.

### stdio - `dira mcp`

```json
{"command":"dira","args":["mcp"]}
```

The client starts `dira mcp` when it needs it and stops it when done. The app can be closed. As
long as the engine is installed, this always starts. To pin the queue root, put `TICKET_ROOT` in the
environment part of the client's config.

### HTTP - the server cron keeps up

```json
{"type":"http","url":<url>,"headers":{"Authorization":"Bearer <token>"}}
```

The copy in settings already has `<url>` and `<token>` filled in. The server listens on `127.0.0.1`
only and rejects requests with a missing or wrong token with `401`. Browser requests from other
sites get `403`.
To use it from another device or from claude.ai, see [Using it from outside](#using-it-from-outside).

**Paste it once and keep using it.** The token is created once, stored in
`~/.config/dira/mcp/token`, and reused every time the server starts again. The server tries port
`47823` first. If another program holds that port it picks a free one, and then the URL changes, so
copy the HTTP config from settings again. The current values are also in `url` and `token` of
`~/.config/dira/run/mcp.json`.

In v1.2.20 and earlier the app ran the HTTP server itself and made a new token on every start. If
you're coming from one of those versions, copy the HTTP config once more after updating.

### Connecting without the app

If you cloned only the engine with `git clone`, point `python3` at `mcp_server.py` in the engine
repo. Replace the path with wherever you cloned it.

```json
{"command":"python3","args":["/Users/<you>/Projects/dira/mcp_server.py"]}
```

## HTTP stays up with the app closed

cron keeps the HTTP server up, the same way it runs workers. Open the dira app once and it sets up
two things.

- It puts a watcher script at `~/.config/dira/mcp/keepalive.sh`.
- It adds one crontab line that calls that script every minute. If the line is already there it
  leaves it alone, and it never touches other lines.

```
* * * * * "<home>/.config/dira/mcp/keepalive.sh" "<engine>/tick.sh" >> "<home>/.config/dira/run/mcp.log" 2>&1
```

`<engine>` is the same place as the `tick.sh` your worker cron lines call. Right after adding the
line, the app runs the script once itself, so the server starts without waiting for the next
minute.

From then on cron calls the script every minute, app or no app. If the `pid` in `mcp.json` is a
live `mcp_server.py`, the script exits without doing anything. If the server is down, it starts it
again with the same token and rewrites `mcp.json` with the new `pid`. A dead server is back within a
minute at the same URL with the same token, so your client config doesn't need to change.

The status line in the settings `MCP` section reads `mcp.json` and shows where things stand. The app
window and the page opened in a browser see the same value. On, followed by the URL, means you can
connect over HTTP. Off means no server is up, and a line under it says that opening the dira app once
lets cron start it.

### When the server won't start

If it stays Off for more than a minute, check two places.

```bash
crontab -l | grep 'mcp/keepalive.sh'
tail -n 20 ~/.config/dira/run/mcp.log
```

- No line in `crontab -l` means the app couldn't write to crontab. macOS asks for the
  `App Management` permission when the app edits crontab, and denying that prompt ends here. Approve
  dira under `System Settings › Privacy & Security › App Management` and open the app again.
- If the line is there but no server is, read `mcp.log` from the bottom. Every time cron calls the
  script, whatever the script and the server print lands in this file.

### Removing dira takes it down too

Every minute the watcher first checks that the `<engine>/tick.sh` it was given exists. If that file
is gone, it takes dira as removed and cleans up.

- It stops the running `mcp_server.py`.
- It deletes `~/.config/dira/run/mcp.json`.
- It removes only the `mcp/keepalive.sh` line from crontab. Other lines stay byte for byte.
- It deletes `~/.config/dira/mcp/`, token included.

Workers drop their cron lines on the same `tick.sh`, so the MCP server goes down at the moment the
workers stop. Reinstall dira and open the app, and the line and script come back. The token is new,
so copy the HTTP config into your client again.

stdio doesn't depend on cron: the client starts it only when it needs it. If you'd rather not keep a
port open, connect with stdio. The `env_*` tools are the exception: like `dira env` in
[CLI](/docs/ref-cli), they need the app running to read or write values.

## Using it from outside

Turn on `External access` in the `MCP` section of settings and this Mac's MCP server gets one public
URL. Paste that URL into a claude.ai connector or into Claude Code on another device, press
`Approve` once in the dira app, and the connection is done. If the `MCP` section has no `External
access` switch, you are on a version that doesn't have this feature yet.

Requests reach this Mac through `dira.im`. A program running on this Mac keeps pulling the
requests that pile up on the relay server, hands them to the local MCP server, and sends the answers
back to the relay server. This Mac decides who gets in. The relay server doesn't check tokens; it only
carries requests and responses. What the relay server sees and for how long is in section 2 of the
[Privacy Policy](/privacy).

### Turning it on

Turn on the `External access` switch in the `MCP` section. The app creates a tunnel, and the public
MCP URL and a copy button appear in that spot.

```
https://dira.im/t/<tunnel ID>/mcp
```

While it is on, cron keeps the tunnel up every minute even with the app closed, the same way it
does for the HTTP server. If the tunnel dies and comes back, the URL doesn't change, so there is
no client setting to fix. While the Mac is asleep or off, nothing outside can connect. A client gets
a `502` response with `tunnel offline` then.

### Registering a connector added at the old address again

In earlier versions the public MCP URL was `https://dira.proofer.tech/t/<tunnel ID>/mcp`. After you
update the app, the first time the tunnel comes up this URL changes once to
`https://dira.im/t/<tunnel ID>/mcp`. The tunnel ID stays the same.

A connector that connected through approval has to be registered again with the new URL. dira now
hands out its authorization details based on the new URL, so a connector registered at the old URL
can no longer finish authorization. For a Claude connector or an organization custom connector,
delete it and add it again with the new URL. For Claude Code, run `claude mcp remove dira`, then run
the command in [Putting it in a client](#putting-it-in-a-client) again. Then approve once more as in
[Checking the code before you approve](#checking-the-code-before-you-approve).

A setup that connects with a header token or a `URL with key` doesn't need a new static token. The
old address still relays, but change `dira.proofer.tech` in the URL to `dira.im`.

### Putting it in a client

Below the switch there are two ways to connect, and both have a copy button.

- **Claude connector** - on Claude's add-custom-connector screen, enter only the public MCP URL.
  Don't enter a header or a token.
- **Claude Code** - run the command below once in a terminal.

  ```bash
  claude mcp add --transport http dira https://dira.im/t/<tunnel ID>/mcp
  ```

After you add it, the client opens an authorization page in your browser. A client can fetch the tool
list even before it is connected, but it can call a tool for real only after you approve.

### Checking the code before you approve

The authorization page shows the name of the requesting client and a 4-character confirmation code,
and the page waits for your approval. At the same time the dira app shows a system notification
`MCP connection request - <client name> (<confirmation code>)`.

**Click the notification and the dira window comes to the front with the notification bell open.**
Under `Connection requests (<n>)` at the top of the bell there is a card. It has the client name, the
host of the address it will return to, the confirmation code, and `Approve` and `Deny` buttons. If you
missed the notification, open the bell at the right of the header yourself. The same card is also at
the top of the `MCP` section of Settings, and pressing either one gives the same result
([the notification bell](/docs/screens#connection-requests-are-handled-inside-the-bell)).

**First check that the confirmation code on the card matches the one on the browser's authorization
page.** If they match, press `Approve`. The authorization page returns to the client and the
connection is done. If the codes differ, or you didn't start a connection, press `Deny`. It may be a
request sent by someone else who knows the public URL. If you press nothing within 5 minutes, the
request expires and the authorization page shows an expiry notice. Then start the connection again
from the client.

The client renews the token it got from your approval by itself. Unless you disconnect it, you won't
need to approve again. But if it goes unused for more than 30 days, the refresh token expires and you
have to approve again.

### Connecting with a header token

For a client or script that can't open the authorization page, write a static token into the header
directly. Under the switch, expand `Connect with a header token` and create a static token.

```json
{"type":"http","url":"https://dira.im/t/<tunnel ID>/mcp","headers":{"Authorization":"Bearer <static token>"}}
```

The token value is shown only once, at the place where you create it. Copy it right away and put it
into the client's settings. If you lost it or it leaked, create it again in the same place. Once you do,
the earlier token is rejected from that moment.

For a client that authenticates with a `client_id` and a secret, press `Create a pre-registered
client` below the connected apps list and enter a name. The `client_id` and secret appear once.

### Disconnecting a connected app

The connected apps list in the `MCP` section shows each client you approved, with its name, the time
it connected, and the time it was last used. If you no longer use a client or see one you don't
recognize, press `Disconnect` on its row. That client's next request is rejected with `401`, and to use
it again you have to get approval from the start.

### Choosing authentication in a Claude connector

Claude's `Add custom connector` screen has two groups of options below the URL field: `Authentication`
and `OAuth client`. Most of the time you can leave what Claude picked for you: `Sign in now`
(`Detected`) and `Use Claude's published identity` (the recommended one). To let organization
members use it without approval, choose `No sign-in` and enter the `URL with key`.

#### Authentication - when to sign in

| `Authentication` | What goes in the connector's URL field | What you do in the dira app |
|---|---|---|
| `Sign in now` | The public MCP URL | Match the confirmation code and press `Approve` for each connection |
| `Sign in when needed` | The public MCP URL | The same `Approve`, the first time a tool is called |
| `No sign-in` | The `URL with key` | Create a static token once. There is no approval |

With `Sign in now`, the authorization page opens the moment the connector connects. Approving works
as in [Checking the code before you approve](#checking-the-code-before-you-approve). With `Sign in
when needed`, Claude first connects without signing in and fetches the tool list, and the
authorization page opens the first time a tool is called, because dira asks for sign-in then. Every
dira tool needs sign-in to run, so the two options differ only in when you approve.

With `No sign-in`, Claude doesn't sign in at all. It gets in with a key in the URL instead. When you
expand `Connect with a header token` and create a static token, as in [Connecting with a header
token](#connecting-with-a-header-token), a `URL with key` appears below the token value. Put that URL in the connector's URL field.

```
https://dira.im/t/<tunnel ID>/mcp?key=<static token>
```

Once you choose `No sign-in`, the `OAuth client` group disappears from the screen. If creating a
token shows no `URL with key`, you are on a version that doesn't have this feature yet.

On a personal account, instead of putting the key in the URL you can use `Request headers` and add a
header named `authorization` with the value `Bearer <static token>`. Claude sends the value exactly as
written, so include `Bearer `. `Request headers` is open only to some organizations, so your screen
may not have it. For a connector you add to an organization, use the `URL with key` rather than a
header, because nothing guarantees the header reaches members' requests.

Know three things before you use the `URL with key`.

- **Anyone with this URL can use this Mac's MCP with the owner's rights.** There is no confirmation
  code and no approval. The URL, key included, is stored in the Claude organization settings and
  can also stay in the relay server's request records.
- **The URL is shown only at the moment you create the token.** dira stores only the token's hash, so
  it can't show it again later.
- **Once you recreate the token, the old URL gets `401` from that moment.** An old token in a header is
  rejected too. Claude doesn't let you change the URL or authentication settings of a connector
  you've added, so remove the connector and add it again with the new URL. For an organization
  connector, members connect again as well. If you suspect the URL leaked, replace it this way right
  away.

#### OAuth client - how Claude identifies itself

This group appears only with `Sign in now` and `Sign in when needed`.

| `OAuth client` | What goes in the connector | What you do in the dira app |
|---|---|---|
| `Use Claude's published identity` | Nothing | Nothing |
| `Register automatically` | Nothing | Nothing |
| `Use your own OAuth client` | A `client_id` and a secret | `Create pre-registered client` |

dira accepts all three. Unless you have a reason to change it, leave `Use Claude's published
identity`. With `Register automatically`, each connection adds one more client registration to dira.
Whichever you choose, you still approve connections as in the table above.

Before you choose `Use your own OAuth client`, create the client in the dira app.

1. In the dira app's settings, under the connected apps list in the `MCP` section, press
   `Create pre-registered client` and enter a name. This name shows up on the approval card later.
2. When the `client_id` and secret appear, copy both right away. **The secret is shown only once, at
   the moment you create it.** dira stores only a hash of the secret, so it can't show it again. If
   you missed it, create a new client.
3. In the Claude connector, choose `Use your own OAuth client`, enter the `client_id` and secret in
   the fields below it, then add the connector and connect.
4. An approval request with the name from step 1 appears in the dira app. Check the code as in
   [Checking the code before you approve](#checking-the-code-before-you-approve) and press
   `Approve`, and the connection is done.

#### Personal accounts and organizations

On a personal plan (Free, Pro, Max, Ultra), you add the connector to your own account and connect it
right away. You start the connection and you approve it.

In a Team or Enterprise organization, an Owner of the organization adds the connector on the
connectors screen of the Claude organization settings (`claude.ai/admin-settings/connectors`). The
connector then appears in each member's list of connectors, marked as custom, and each member
connects it. Who does what depends on `Authentication`.

| | `Sign in now` - `Sign in when needed` | `No sign-in` |
|---|---|---|
| Connector URL field | The public MCP URL | The `URL with key` |
| What a member does | Presses `Connect` and tells the owner the confirmation code on the authorization page | Turns the connector on and uses it |
| What the owner does | Matches the code in the dira app and presses `Approve`, each time a member connects | Nothing |

If you add an organization connector with `No sign-in` but enter the public MCP URL without a key,
the connector is added and even the tool list shows, but the moment a member calls a tool it is
rejected with `401`. The reason reads `sign in, or use the URL with ?key= from dira settings`. Remove
the connector and add it again with the `URL with key`.

There are two ways to let members in without approval. `No sign-in` with the `URL with key` is open to
anyone who has the URL. To decide by email address who gets in, keep `Sign in now` and turn on
[auto-connect](#letting-claude-organization-members-connect-without-approval). Auto-connect signs
members in for them, so it isn't used with a `No sign-in` connector.

#### Where organization members connect

A member finds the connector the organization added in their Claude connectors list
(`claude.ai/customize/connectors/yours`). It is marked as custom. If it shows `Connect`, they press
it. When the authorization page opens, they tell the owner the confirmation code shown there, and
the connection is done once the owner presses `Approve` in the dira app. After that, they turn the
connector on from the `+` menu in the chat input and use it.

If a member asks Claude in a chat to connect dira, Claude searches the connector directory and shows
a card of connectors that might help. That card is a search of the public directory, so a custom
connector added by the organization never appears there. A message that no matching connector was
found is normal. Even if Claude answers that you should press the connect button on that card, the
card has no such button. Go to the connectors list and connect there.

### Letting Claude organization members connect without approval

If you use a Claude Team or Enterprise organization, you can add the public MCP URL as the
organization's custom connector and turn on auto-connect. Members on your allow list then connect
without the authorization page and without approval in the app. You, the owner, approve once, when
you set it up.

Check the conditions first.

- The Claude organization has to be on a Team or Enterprise plan. Individual plans don't have
  auto-connect.
- `External access` has to be on for this Mac. The `Claude auto-connect` subsection of the settings
  `MCP` section only appears while external access is on.
- If the allowed email list is empty, nobody connects automatically. Even after an issuer is
  registered, you have to add at least one address.
- A member who connects automatically gets the same rights as a client you approved. They can use
  every MCP tool you can. Only add addresses of people you trust.

#### 1. Adding it as a custom connector

On the connectors screen of your Claude organization settings, add a custom connector and put the
public MCP URL in the URL field. Don't write any headers or tokens.

```
https://dira.im/t/<tunnel ID>/mcp
```

#### 2. Turning on auto-connect

Open the connector you added and find the `Auto-connect` row. In that row, choose `Claude-issued` as
the issuer and press `Connect`. The dira authorization page opens in the browser with a four-character
confirmation code.

#### 3. Approving in the dira app

At the same time a system notification appears in the dira app. Click it and the notification bell
opens, with a `Claude auto-connect setup request` card under `Connection requests` at the top. The same
card also appears at the top of the Settings `MCP` section. It reads:

> If you approve, members of this Claude organization on the allow list below connect without approval. The current organization is replaced.

As in [Checking the code before you approve](#checking-the-code-before-you-approve), check that the
code on the card matches the code on the browser page, then press `Approve`. Claude registers the
organization's issuer with dira, and that issuer URL appears in the `Claude auto-connect`
subsection. If another organization was registered, the new one replaces it. If you didn't start the
request, press `Deny`.

#### 4. Adding allowed emails

In the allowed email list of the `Claude auto-connect` subsection, enter the Claude account address
of a member who may connect and press `Add`. Add one line per person. Case doesn't matter, but the
whole address has to match.

From now on, that member connects as soon as they use the connector in Claude. A member not on the
list is refused, and the reason reads `email not allowed in dira settings`. To let that member in,
add their address. `Test connection` on the Claude connector screen tells you whether an address on
the allow list connects.

#### 5. Disconnecting

- **One person** - press `Delete` on that address's row in the allowed email list.
- **The whole organization** - press `Clear` next to the registered issuer URL. The subsection then
  shows that no organization is registered.

Either way, that member's next request is rejected with `401`. It doesn't wait for the token to
expire.

#### Entering the issuer URL yourself

You can also skip steps 2 and 3 and enter the issuer URL directly, if you already know your
organization's issuer URL. Paste it into the input in the `Claude auto-connect` subsection and press
`Save`. No approval card appears this way.

```
https://identity.anthropic.com/issuers/<issuer ID>
```

An address of any other shape isn't saved. After saving, continue from step 4.

### Opening another local server - `dira tunnel`

An HTTP server you started on this Mac that isn't MCP can be opened the same way. Pass the port in a
terminal.

```bash
dira tunnel 3000
```

The public URL `https://dira.im/t/<tunnel ID>/` is printed, and it stays open until you press
`Ctrl-C`. Run it again with the same port and the same URL comes out.

There is no way to open it without authentication. Open the URL in a browser and an approval page
comes first. Match the confirmation code in the dira app and press `Approve`, and the local page
shows. This approval stays in that browser for 12 hours. A client that isn't a browser attaches
`Authorization: Bearer <static token>`.

| Command | What it does |
|---|---|
| `dira tunnel <port>` | Opens that port as a public URL |
| `dira tunnel mcp` | Opens the MCP server. This is the command the `External access` switch uses |
| `dira tunnel status` | Shows the running tunnels as one line of JSON |
| `dira tunnel down <port or mcp>` | Deletes the tunnel from the relay server. If you open it again, a new URL comes out |

### What doesn't work

The relay does one thing only: take one request and return one response.

- **No streaming.** SSE, WebSocket, and TCP connections can't pass through. A response is collected to
  the end and sent in one piece.
- **Bodies are up to 4 MB.** Over that, request or response, it is `413`.
- **A response has to arrive within 60 seconds.** The relay server waits up to 60 seconds and returns
  `504` after that. If this Mac's local server doesn't answer for 30 seconds, that is also `504`. For a
  tool that takes long, only start the job and ask for the result separately later.
- **Requests piling onto one tunnel have a ceiling.** Over 32 at once or 600 per minute is `429`.

Next is [Remote queue](/docs/remote).
