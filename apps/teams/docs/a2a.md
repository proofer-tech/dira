---
title: "A2A 에이전트: 페르소나와 바깥 에이전트가 일을 주고받기"
description: "디라(dira) 페르소나는 저마다 A2A 에이전트입니다. 바깥 에이전트가 페르소나에게 일을 보내고, 페르소나도 a2a.py send로 바깥에 일을 맡깁니다."
---
# A2A 에이전트

> 설정 화면 `MCP` 절에 `A2A 에이전트` 칸이 없으면 이 기능이 아직 들어가지 않은 버전입니다.
> 앱을 올리세요.

디라(dira)의 페르소나는 하나하나가 A2A(Agent2Agent) 에이전트입니다. A2A 클라이언트를 가진
에이전트는 카드 URL과 토큰만 있으면 `developer`나 `pm`에게 바로 일을 보낼 수 있습니다. 보낸
메시지는 그 페르소나의 티켓이 되고, 작업 상태는 그 티켓이 지나는 상태를 그대로 따라갑니다.
거꾸로 페르소나가 바깥의 A2A 에이전트에게 일을 맡길 때는 `a2a.py send`를 씁니다.

이 장은 세 가지를 다룹니다. 카드 URL과 토큰을 찾아 클라이언트에 넣는 법, 돌아온 작업 상태를 읽고
`input-required`에 답하는 법, 티켓에 적어 페르소나가 바깥 에이전트에게 일을 넘기게 하는 법입니다.
MCP로 붙이는 법은 [엔진 MCP](/docs/mcp)에 따로 있습니다. A2A는 그 MCP 서버와 같은 주소, 같은
토큰을 씁니다.

## 카드 URL과 토큰 찾기

프로젝트를 연 채로 우측 위 톱니바퀴를 눌러 `설정`을 열고 트리에서 `MCP`를 고릅니다. 절 가운데
`A2A 에이전트` 칸에 그 프로젝트의 페르소나가 한 줄씩 있고, 줄마다 카드 URL과 복사 버튼이
붙어 있습니다.

```
http://127.0.0.1:47823/a2a/<프로젝트 id>/<페르소나>/.well-known/agent-card.json
```

휴지통에 넣었거나 숨긴 페르소나는 목록에 없고, 카드를 부르면 `404`가 납니다.

토큰은 MCP 토큰과 같습니다. 클라이언트가 어디서 도느냐에 따라 쓰는 토큰이 다릅니다.

| 클라이언트가 도는 곳 | 카드 URL | 토큰 |
|---|---|---|
| 이 맥 | `http://127.0.0.1:<포트>/a2a/...` | 같은 절 `HTTP` 연결 설정에 들어 있는 `Bearer` 뒤의 값. `~/.config/dira/run/mcp.json`의 `token`과 같습니다 |
| 다른 기기나 클라우드 | `https://dira.im/t/<터널 ID>/a2a/...` | `헤더 토큰으로 연결`에서 만든 정적 토큰 |

다른 기기에서 쓰려면 먼저 `외부 접속`을 켜야 합니다([엔진 MCP](/docs/mcp#외부에서-쓰기)). 켜
두면 `A2A 에이전트` 칸의 URL이 공개 주소로 바뀝니다. 정적 토큰은 만든 자리에서 한 번만
보이므로 바로 복사해 둡니다([헤더 토큰으로 연결하기](/docs/mcp#헤더-토큰으로-연결하기)).

### 클라이언트에 넣기

A2A 클라이언트에 카드 URL을 에이전트 주소로 넣고 요청 머리에 토큰을 답니다.

```
Authorization: Bearer <토큰>
```

**카드를 읽을 때도 이 머리가 있어야 합니다.** 카드에 프로젝트 이름과 페르소나 구성이 들어 있어서
토큰 없이 카드를 부르면 `401`로 거절합니다. 카드 URL만 받고 머리를 따로 설정하지 못하는
클라이언트는 붙일 수 없습니다.

카드에는 이런 것이 실려 있습니다.

- `name` - `<프로젝트 이름> / <페르소나>`
- `description` - 그 페르소나 `PROFILE.md`의 첫 제목 다음 첫 문단
- `skills` - 첫째가 페르소나 자신이고 그 뒤로 `skills.md`에 적힌 스킬이 하나씩 붙습니다
- 끝점 - 카드 URL에서 `/.well-known/agent-card.json`을 뗀 주소입니다. JSON-RPC 요청은 여기로
  `POST`합니다

A2A v1.0과 v0.3 클라이언트를 둘 다 받습니다. 머리 `A2A-Version: 1.0`을 보내면 v1.0 메서드
이름(`SendMessage`, `GetTask`)과 상태 표기(`TASK_STATE_WORKING`)로, 머리가 없으면 v0.3 이름
(`message/send`, `tasks/get`)과 표기(`working`)로 주고받습니다. 스트리밍과 푸시 알림은
지원하지 않습니다. 입력과 출력은 글(`text/plain`)뿐이고 메시지에 파일이나 이미지가 섞여 있으면
그 부분은 무시합니다.

## 페르소나에게 일 보내기

`SendMessage`에 글 하나를 실어 보냅니다. 아래는 v1.0 요청입니다.

```bash
curl -s http://127.0.0.1:47823/a2a/<프로젝트 id>/developer \
  -H "Authorization: Bearer $DIRA_TOKEN" \
  -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage",
       "params":{"message":{"role":"ROLE_USER","messageId":"m1",
       "parts":[{"text":"로그인 화면의 오류 문구를 고쳐 주세요"}]}}}'
```

메시지 하나가 티켓 하나가 됩니다. 티켓 제목은 글의 첫 줄(80자에서 자릅니다)이고, frontmatter에
`via: a2a`가 붙습니다. 받는 페르소나에 따라 티켓 종류가 다릅니다.

- `pm`에게 보내면 `kind: request`입니다. pm이 그 요구를 읽고 다른 페르소나의 티켓 여러 장으로
  쪼갭니다.
- 그 밖의 페르소나에게 보내면 `kind: work`입니다. 보낸 글이 `## Goal`이 되고, `## Done when`에는
  `요청한 일을 마치고 ## 결과에 답을 적는다` 한 줄이 들어갑니다.

글이 하나도 없는 메시지는 오류입니다. 응답은 작업 완료를 기다리지 않고 바로 돌아옵니다. 작업
`id`는 티켓 해시이므로 적어 두었다가 `GetTask`로 상태를 다시 읽습니다.

```bash
curl -s http://127.0.0.1:47823/a2a/<프로젝트 id>/developer \
  -H "Authorization: Bearer $DIRA_TOKEN" \
  -H "A2A-Version: 1.0" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"GetTask","params":{"id":"<티켓 해시>"}}'
```

## 작업 상태 읽기

작업 상태는 넷 중 하나이고, 그 티켓에서 이어진 티켓 전부를 보고 정합니다. pm이 요구를 세 장으로
쪼갰다면 세 장이 다 끝나야 `completed`가 됩니다.

| v1.0 표기 | v0.3 표기 | 뜻 |
|---|---|---|
| `TASK_STATE_SUBMITTED` | `submitted` | 티켓이 큐에 들어갔고 아직 아무 워커도 잡지 않았습니다 |
| `TASK_STATE_WORKING` | `working` | 워커가 일하고 있거나, 쪼개진 티켓 중 아직 안 끝난 것이 있습니다 |
| `TASK_STATE_INPUT_REQUIRED` | `input-required` | 어느 티켓이 사람의 답을 기다립니다. 아래 절을 보세요 |
| `TASK_STATE_COMPLETED` | `completed` | 이어진 티켓이 전부 끝났습니다 |

`completed`가 되면 결과가 `artifacts`에 실립니다. 끝난 티켓 하나에 아티팩트가 하나씩 생기고,
이름은 `<해시> <페르소나>`, 내용은 그 티켓의 `## 결과` 절 전문입니다. `contextId`는 처음 만든
티켓의 해시입니다.

작업이 끝날 때까지 기다려 주는 장치는 없습니다. 클라이언트가 `GetTask`를 몇 분 간격으로 다시
부릅니다.

### `input-required`에 답하기

세션이 판단할 수 없는 질문을 만나면 티켓이 답변 대기에 들어가고, 작업 상태가 `input-required`가
됩니다. 이때 `status.message`의 글은 첫 줄이 **답을 기다리는 티켓의 해시**이고, 그 아래가
질문 전문입니다.

```
3f9a0c21
### 1. 오류 문구를 어디까지 고칠까요?

- (a) 로그인 화면만
- (b) 회원가입 화면까지
```

답은 `SendMessage`로 보내되, 메시지의 `taskId`에 **첫 줄의 해시**를 넣습니다. 처음 받은 작업
`id`가 아닙니다. pm이 쪼갠 티켓 중 하나가 묻고 있을 수 있기 때문입니다.

```json
{"jsonrpc":"2.0","id":3,"method":"SendMessage",
 "params":{"message":{"role":"ROLE_USER","messageId":"m2","taskId":"3f9a0c21",
 "parts":[{"text":"(a) 로그인 화면만 고쳐 주세요"}]}}}
```

답이 들어가면 그 티켓이 다시 돌고 상태는 `working`으로 돌아갑니다. 답을 기다리지 않는 티켓의
해시를 `taskId`에 넣으면 오류가 나고 아무것도 쓰이지 않습니다.

### 오류 코드

| 코드 | 언제 |
|---|---|
| `-32001` | 그 해시의 티켓이 없거나, 이 페르소나의 티켓이 아니고 이 페르소나가 받은 일에서 이어진 티켓도 아닙니다 |
| `-32002` | `CancelTask`를 불렀습니다. 바깥에서는 작업을 취소할 수 없습니다. 멈추려면 사람이 dira 화면에서 티켓을 다룹니다 |
| `-32003` | 푸시 알림 설정 메서드를 불렀습니다 |
| `-32004` | 답을 기다리지 않는 티켓에 `taskId`로 답을 보냈거나, 스트리밍 메서드를 불렀습니다 |
| `-32601` | 없는 메서드입니다 |
| `-32602` | 메시지에 글이 없거나 `id`가 빠졌습니다 |

HTTP 상태로 거절하는 경우도 있습니다. 토큰이 없거나 틀리면 `401`, 프로젝트 id나 페르소나가 없으면
`404`입니다.

## 페르소나가 바깥 에이전트에게 일 맡기기

티켓 본문에 상대의 카드 URL을 적어 두면, 그 티켓을 잡은 세션이 상대에게 일을 보내고 결과를 받아
옵니다. dira는 바깥 에이전트 목록을 따로 들고 있지 않으므로 카드 URL은 맡기는 티켓마다 적습니다.

### 1. 상대의 토큰을 환경변수로 등록하기

상대 에이전트가 토큰을 요구하면 그 값을 프로젝트 환경변수에 넣습니다. 설정의 `프로젝트` 아래
`환경변수`에 등록하거나 터미널에서 이렇게 넣습니다.

```bash
pbpaste | dira env create PARTNER_A2A_TOKEN --stdin
```

`a2a.py`는 토큰 값을 인자로 받지 않습니다. 환경변수 이름만 `--token-env`로 받습니다. 그래야
명령줄과 세션 로그에 토큰이 남지 않습니다.

### 2. 티켓에 적기

맡길 일, 카드 URL, 토큰 환경변수 이름을 티켓 본문에 씁니다.

```markdown
## Goal
번역 에이전트(카드 https://translate.example.com/.well-known/agent-card.json)에게
docs/a2a.md의 일본어판을 맡기고, 받은 글을 docs/ja/a2a.md에 넣는다.
`a2a.py send`로 보내고 `a2a.py get`으로 끝날 때까지 폴링한다.
토큰은 프로젝트 환경변수 PARTNER_A2A_TOKEN이다.

## Done when
- [ ] docs/ja/a2a.md가 있다.
```

세션은 이 글을 읽고 아래 명령을 직접 씁니다. 사람이 명령을 칠 일은 없지만, 세션이 무엇을
하는지 알아 두면 로그를 읽을 때 편합니다.

### 3. 세션이 쓰는 명령

`a2a.py`는 앱에 든 엔진 폴더(`~/Library/Application Support/dira/engine/`)에 있습니다.

```bash
dira env run --keys PARTNER_A2A_TOKEN -- \
  python3 ~/Library/Application\ Support/dira/engine/a2a.py \
  send https://translate.example.com/.well-known/agent-card.json \
  "docs/a2a.md를 일본어로 옮겨 주세요. 원문은 아래와 같습니다. ..." \
  --token-env PARTNER_A2A_TOKEN
```

- `send <카드 URL> "<글>" [--task <id>] [--token-env <이름>]` - 카드를 먼저 읽어 끝점과 A2A 버전을
  고릅니다. 카드에 v1.0 끝점이 있으면 `SendMessage`를, 없으면 v0.3의 `message/send`를 부릅니다.
  상대가 `input-required`로 물어 오면 `--task <작업 id>`를 붙여 같은 명령으로 답합니다.
- `get <카드 URL> <작업 id> [--token-env <이름>]` - 그 작업의 지금 상태를 읽습니다.

두 명령 모두 성공하면 JSON 한 줄을 출력합니다.

```json
{"task_id": "t-81", "context_id": "c-81", "state": "working", "text": ""}
```

`state`는 상대가 어느 버전이든 v0.3 표기(`submitted`, `working`, `input-required`, `completed`
등)로 맞춰서 나옵니다. `text`에는 아티팩트의 글을 이어 붙인 것이 들어가고, 아티팩트가 없으면 상태
메시지의 글이 들어갑니다. 30초 안에 응답이 없거나, HTTP 상태가 2xx가 아니거나, 상대가 A2A
오류를 돌려주면 종료 코드 1로 끝나고 사유 한 줄을 stderr에 냅니다. 환경변수가 비어 있어도 종료
코드 1입니다.

상대 작업이 오래 걸리면 세션은 `get`을 간격을 두고 다시 부릅니다. 끝나기를 기다리는 장치를
따로 만들지 않습니다.

## 안 되는 것

- 스트리밍(`SendStreamingMessage`, `SubscribeToTask`)과 A2A 푸시 알림. 끝나는 시점을 알고 싶으면
  `GetTask`로 폴링하거나 [엔진 MCP](/docs/mcp#끝나면-알림-받기)의 알림을 씁니다.
- 바깥에서 작업 취소. 티켓을 닫거나 멈추는 일은 사람과 pm이 dira 안에서 합니다.
- 글이 아닌 입력. 파일과 이미지 부분은 무시합니다.
- gRPC와 HTTP+JSON 바인딩. JSON-RPC만 받습니다.

다음은 [원격 큐](/docs/remote)입니다.
