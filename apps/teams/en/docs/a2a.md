---
title: "A2A agents: personas and outside agents trading work"
description: "Every dira persona is an A2A agent. An outside agent can send work to a persona, and a persona can hand work to the outside with a2a.py send."
---
# A2A agents

> If the `MCP` section in settings has no `A2A agents` box, your version doesn't have this feature yet.
> Update the app.

Every persona in dira is an A2A (Agent2Agent) agent. An agent with an A2A client needs only a card URL
and a token to send work straight to `developer` or `pm`. The message you send becomes a ticket for that
persona, and the task state follows the states that ticket moves through. In the other direction, when a
persona hands work to an outside A2A agent, it uses `a2a.py send`.

This chapter covers three things: how to find the card URL and token and put them into a client, how to
read the task state that comes back and answer `input-required`, and how to write a ticket so that a
persona hands work to an outside agent. Connecting through MCP is covered separately in
[Engine MCP](/docs/mcp). A2A uses the same address and the same token as that MCP server.

## Finding the card URL and token

With a project open, click the gear at the top right to open `Settings` and choose `MCP` in the tree.
In the middle of the section, the `A2A agents` box has one line per persona of that project, and each
line has a card URL and a copy button.

```
http://127.0.0.1:47823/a2a/<project id>/<persona>/.well-known/agent-card.json
```

A persona that is in the trash or hidden isn't in the list, and requesting its card returns `404`.

The token is the same as the MCP token. Which token you use depends on where the client runs.

| Where the client runs | Card URL | Token |
|---|---|---|
| This Mac | `http://127.0.0.1:<port>/a2a/...` | The value after `Bearer` in the `HTTP` connection settings in the same section. It is the same as `token` in `~/.config/dira/run/mcp.json` |
| Another device or the cloud | `https://dira.im/t/<tunnel ID>/a2a/...` | The static token made under `Connect with a header token` |

To use it from another device, first turn on `External access`
([Engine MCP](/docs/mcp#using-it-from-outside)). Once it is on, the URLs in the `A2A agents` box change
to the public address. A static token is shown only once, where you create it, so copy it right away
([Connecting with a header token](/docs/mcp#connecting-with-a-header-token)).

### Putting it into a client

Enter the card URL in the A2A client as the agent address and attach the token to the request header.

```
Authorization: Bearer <token>
```

**You need this header when reading the card too.** The card contains the project name and the persona
lineup, so requesting the card without a token is rejected with `401`. A client that takes only a card
URL and can't set a header separately can't connect.

The card carries the following.

- `name` - `<project name> / <persona>`
- `description` - the first paragraph after the first heading in that persona's `PROFILE.md`
- `skills` - the first is the persona itself, followed by each skill listed in `skills.md`
- Endpoint - the card URL with `/.well-known/agent-card.json` removed. `POST` JSON-RPC requests here

Both A2A v1.0 and v0.3 clients are accepted. If you send the header `A2A-Version: 1.0`, the exchange uses
the v1.0 method names (`SendMessage`, `GetTask`) and state notation (`TASK_STATE_WORKING`). Without the
header, it uses the v0.3 names (`message/send`, `tasks/get`) and notation (`working`). Streaming and push
notifications aren't supported. Input and output are text only (`text/plain`), and any file or image
mixed into a message is ignored.

## Sending work to a persona

Send one piece of text in `SendMessage`. Below is a v1.0 request.

```bash
curl -s http://127.0.0.1:47823/a2a/<project id>/developer \
  -H "Authorization: Bearer $DIRA_TOKEN" \
  -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage",
       "params":{"message":{"role":"ROLE_USER","messageId":"m1",
       "parts":[{"text":"Please fix the error message on the login screen"}]}}}'
```

One message becomes one ticket. The ticket title is the first line of the text (cut at 80 characters),
and `via: a2a` is added to the frontmatter. The ticket kind depends on the receiving persona.

- Sent to `pm`, it is `kind: request`. pm reads the demand and splits it into several tickets for other
  personas.
- Sent to any other persona, it is `kind: work`. The text you sent becomes `## Goal`, and `## Done when`
  gets one line: `Finish the requested work and write the answer in ## 결과`.

A message with no text at all is an error. The response returns right away without waiting for the work
to finish. The task `id` is the ticket hash, so write it down and read the state again with `GetTask`.

```bash
curl -s http://127.0.0.1:47823/a2a/<project id>/developer \
  -H "Authorization: Bearer $DIRA_TOKEN" \
  -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"GetTask","params":{"id":"<ticket hash>"}}'
```

## Reading the task state

The task state is one of four, decided by looking at every ticket that follows from that ticket. If pm
split the demand into three tickets, all three must finish before it becomes `completed`.

| v1.0 notation | v0.3 notation | Meaning |
|---|---|---|
| `TASK_STATE_SUBMITTED` | `submitted` | The ticket is in the queue and no worker has taken it yet |
| `TASK_STATE_WORKING` | `working` | A worker is working, or some of the split tickets haven't finished yet |
| `TASK_STATE_INPUT_REQUIRED` | `input-required` | Some ticket is waiting for a human's answer. See the section below |
| `TASK_STATE_COMPLETED` | `completed` | Every connected ticket has finished |

Once it is `completed`, the result goes into `artifacts`. Each finished ticket produces one artifact,
named `<hash> <persona>`, and its content is the full text of that ticket's `## 결과` section. The
`contextId` is the hash of the first ticket created.

Nothing waits for the work to finish on your behalf. The client calls `GetTask` again every few minutes.

### Answering `input-required`

When the session meets a question it can't decide, the ticket goes into waiting for an answer and the
task state becomes `input-required`. The text in `status.message` then has **the hash of the ticket
waiting for the answer** on its first line, and the full question below it.

```
3f9a0c21
### 1. How far should the error messages be fixed?

- (a) The login screen only
- (b) Through the sign-up screen
```

Send the answer with `SendMessage`, and put **the hash on the first line** into the message's `taskId`.
It is not the task `id` you first received, because one of the tickets pm split off may be the one asking.

```json
{"jsonrpc":"2.0","id":3,"method":"SendMessage",
 "params":{"message":{"role":"ROLE_USER","messageId":"m2","taskId":"3f9a0c21",
 "parts":[{"text":"(a) Fix the login screen only"}]}}}
```

Once the answer goes in, that ticket runs again and the state returns to `working`. If you put the hash
of a ticket that isn't waiting for an answer into `taskId`, it is an error and nothing is written.

### Error codes

| Code | When |
|---|---|
| `-32001` | No ticket has that hash, or it isn't this persona's ticket and isn't a ticket that follows from work this persona received |
| `-32002` | You called `CancelTask`. A task can't be cancelled from outside. To stop it, a human handles the ticket on the dira screen |
| `-32003` | You called a push notification settings method |
| `-32004` | You sent an answer by `taskId` to a ticket that isn't waiting for one, or you called a streaming method |
| `-32601` | The method doesn't exist |
| `-32602` | The message has no text, or `id` is missing |

Some cases are rejected by HTTP status. A missing or wrong token is `401`, and a missing project id or
persona is `404`.

## Having a persona hand work to an outside agent

If you write the other side's card URL in the ticket body, the session that takes the ticket sends the
work to that agent and brings back the result. dira keeps no list of outside agents, so you write the
card URL in each ticket that hands work over.

### 1. Registering the other side's token as an environment variable

If the other agent requires a token, put that value in a project environment variable. Register it under
`Environment variables` below `Project` in settings, or enter it from a terminal like this.

```bash
pbpaste | dira env create PARTNER_A2A_TOKEN --stdin
```

`a2a.py` doesn't take the token value as an argument. It takes only the environment variable's name, in
`--token-env`. That way the token doesn't remain on the command line or in the session log.

### 2. Writing it in the ticket

Write the work to hand over, the card URL, and the name of the token environment variable in the ticket
body.

```markdown
## Goal
Hand the Japanese version of docs/a2a.md to the translation agent
(card https://translate.example.com/.well-known/agent-card.json),
and put the text it returns into docs/ja/a2a.md.
Send with `a2a.py send` and poll with `a2a.py get` until it finishes.
The token is the project environment variable PARTNER_A2A_TOKEN.

## Done when
- [ ] docs/ja/a2a.md exists.
```

The session reads this and runs the commands below itself. A human never has to type them, but knowing
what the session does makes the log easier to read.

### 3. The commands the session uses

`a2a.py` is in the engine folder inside the app (`~/Library/Application Support/dira/engine/`).

```bash
dira env run --keys PARTNER_A2A_TOKEN -- \
  python3 ~/Library/Application\ Support/dira/engine/a2a.py \
  send https://translate.example.com/.well-known/agent-card.json \
  "Please translate docs/a2a.md into Japanese. The original follows. ..." \
  --token-env PARTNER_A2A_TOKEN
```

- `send <card URL> "<text>" [--task <id>] [--token-env <name>]` - reads the card first and picks the
  endpoint and the A2A version. If the card has a v1.0 endpoint it calls `SendMessage`, and if not it
  calls v0.3's `message/send`. If the other side asks a question with `input-required`, answer with the
  same command and `--task <task id>` added.
- `get <card URL> <task id> [--token-env <name>]` - reads the task's current state.

On success, both commands print one line of JSON.

```json
{"task_id": "t-81", "context_id": "c-81", "state": "working", "text": ""}
```

`state` comes out in v0.3 notation (`submitted`, `working`, `input-required`, `completed`, and so on)
whichever version the other side speaks. `text` holds the artifacts' text joined together, or the status
message's text if there are no artifacts. If there is no response within 30 seconds, the HTTP status
isn't 2xx, or the other side returns an A2A error, the command ends with exit code 1 and prints one line
giving the reason to stderr. An empty environment variable is also exit code 1.

If the other side's task takes long, the session calls `get` again at intervals. No separate mechanism
is built to wait for it to finish.

## What doesn't work

- Streaming (`SendStreamingMessage`, `SubscribeToTask`) and A2A push notifications. To learn when work
  finishes, poll with `GetTask` or use the notification in
  [Engine MCP](/docs/mcp#getting-notified-when-it-finishes).
- Cancelling a task from outside. Closing or stopping a ticket is done by a human or pm inside dira.
- Input that isn't text. File and image parts are ignored.
- The gRPC and HTTP+JSON bindings. Only JSON-RPC is accepted.

Next is [Remote queue](/docs/remote).

## Glossary

| 한국어 | English |
|---|---|
| 페르소나 | persona |
| 카드 URL | card URL |
| 작업 상태 | task state |
| 아티팩트 | artifact |
| 외부 접속 | External access |
| 헤더 토큰으로 연결 | Connect with a header token |
| 환경변수 | environment variable |
| 끝점 | endpoint |
| 폴링 | polling |
