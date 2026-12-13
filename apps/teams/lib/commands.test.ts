import { test } from "node:test";
import assert from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  TRIGGERS, createCommand, deleteCommand, listCommands, parseCommand, registerTrigger, renderCommand, updateCommand,
  type CommandSpec,
} from "./commands.ts";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cmd-")), ".dira", "commands");

test("왕복 - 쓰고 읽으면 같은 값이고 0755다", async () => {
  const dir = tmp();
  const spec: CommandSpec = {
    name: "빌드", env: ["A", "B_2"], trigger: { kind: "schedule", when: "*/5 * * * *" },
    steps: [{ kind: "shell", body: "echo a\necho b" }, { kind: "prompt", body: "요약해 줘\n\n두 줄" }],
  };
  const id = await createCommand(dir, spec);
  assert.match(id, /^[0-9a-f]{8}$/);
  assert.equal(fs.statSync(path.join(dir, `${id}.sh`)).mode & 0o777, 0o755);
  const [e] = await listCommands(dir);
  assert.ok(e && e.editable);
  assert.deepEqual(e.editable && e.spec, spec);
  assert.equal(parseCommand(renderCommand(spec))!.extra, "");
});

test("shell 두 단계는 차례로 돌고 첫 단계가 실패하면 둘째는 안 돈다", async () => {
  const dir = tmp();
  const out = path.join(path.dirname(dir), "out.txt");
  const ok = await createCommand(dir, { name: "ok", env: [], steps: [
    { kind: "shell", body: `echo 1 >> ${out}` }, { kind: "shell", body: `echo 2 >> ${out}` }] });
  execFileSync("bash", [path.join(dir, `${ok}.sh`)]);
  assert.equal(fs.readFileSync(out, "utf8"), "1\n2\n");
  fs.rmSync(out);
  const bad = await createCommand(dir, { name: "bad", env: [], steps: [
    { kind: "shell", body: "false" }, { kind: "shell", body: `echo 2 >> ${out}` }] });
  assert.notEqual(spawnSync("bash", [path.join(dir, `${bad}.sh`)]).status, 0);
  assert.equal(fs.existsSync(out), false);
});

test("prompt 단계는 claude -p heredoc이고 구분자가 본문에 있어도 bash -n이 통과한다", async () => {
  const dir = tmp();
  const body = "a\nDIRA_PROMPT\nDIRA_PROMPT1\n$(rm -rf /) `x`";
  const spec: CommandSpec = { name: "p", env: [], steps: [{ kind: "prompt", body }] };
  const text = renderCommand(spec);
  assert.match(text, /claude -p "\$\{DIRA_TRIGGER_CONTEXT:-\}\$\(cat <<'DIRA_PROMPT2'/);
  const id = await createCommand(dir, spec);
  const f = path.join(dir, `${id}.sh`);
  assert.equal(spawnSync("bash", ["-n", f]).status, 0);
  const [e] = await listCommands(dir);
  assert.equal(e!.editable && e!.spec.steps[0]!.body, body);
  // 실제 실행에서 본문이 그대로 인자로 간다
  const bin = path.join(path.dirname(dir), "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), '#!/bin/sh\nprintf %s "$2" > "$(dirname "$0")/arg"\n', { mode: 0o755 });
  execFileSync("bash", [f], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(fs.readFileSync(path.join(bin, "arg"), "utf8"), body);
});

test("머리 없는 .sh는 편집 불가고 손편집 줄은 다시 저장해도 남는다", async () => {
  const dir = tmp();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "deadbeef.sh"), "#!/bin/sh\necho hi\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "notanid.sh"), "x");
  let list = await listCommands(dir);
  assert.deepEqual(list, [{ id: "deadbeef", editable: false }]);
  await assert.rejects(updateCommand(dir, "deadbeef", { name: "x", env: [], steps: [{ kind: "shell", body: "x" }] }));

  const id = await createCommand(dir, { name: "n", env: [], steps: [{ kind: "shell", body: "echo a" }] });
  const f = path.join(dir, `${id}.sh`);
  let t = fs.readFileSync(f, "utf8");
  t = t.replace('cd "$(dirname "$0")/../.."\n', 'cd "$(dirname "$0")/../.."\nexport FOO=1\n').replace("echo a\n", "echo a\nls -l # 손\n");
  fs.writeFileSync(f, t);
  await updateCommand(dir, id, { name: "n2", env: ["X"], steps: [{ kind: "shell", body: "echo a\nls -l # 손" }, { kind: "shell", body: "echo c" }] });
  const after = fs.readFileSync(f, "utf8");
  assert.match(after, /^export FOO=1$/m);
  assert.match(after, /^ls -l # 손$/m);
  assert.match(after, /^# name: n2$/m);
  assert.equal(fs.statSync(f).mode & 0o777, 0o755);
  list = await listCommands(dir);
  assert.equal(list.length, 2);
});

test("삭제는 .sh와 .log를 지우고 id 검증과 잘못된 입력을 거부한다", async () => {
  const dir = tmp();
  const id = await createCommand(dir, { name: "n", env: [], steps: [{ kind: "shell", body: "true" }] });
  fs.writeFileSync(path.join(dir, `${id}.log`), "x");
  await deleteCommand(dir, id);
  assert.deepEqual(fs.readdirSync(dir), []);
  for (const bad of ["../etc", "ABCDEF12", "abc", "deadbeef/x", ""]) await assert.rejects(deleteCommand(dir, bad), bad);
  await assert.rejects(createCommand(dir, { name: "", env: [], steps: [{ kind: "shell", body: "x" }] }));
  await assert.rejects(createCommand(dir, { name: "n", env: ["a b"], steps: [{ kind: "shell", body: "x" }] }));
  await assert.rejects(createCommand(dir, { name: "n", env: [], steps: [] }));
  await assert.rejects(createCommand(dir, { name: "n", env: [], steps: [{ kind: "shell", body: "# step: prompt" }] }));
});

const withTrigger = (line: string) =>
  `#!/usr/bin/env bash\n# dira-command: 1\n# name: t\n${line}set -euo pipefail\ncd "$(dirname "$0")/../.."\n# step: shell\necho a\n`;
const rt = (line: string) => renderCommand(parseCommand(withTrigger(line))!.spec);

test("트리거 왕복 - schedule, ticket, 없음", () => {
  for (const line of ["# trigger: schedule 0 9 * * 1\n", "# trigger: ticket done persona=qa\n", "# trigger: ticket created\n"]) {
    const spec = parseCommand(withTrigger(line))!.spec;
    assert.ok(renderCommand(spec).includes(line), line);
  }
  const none = parseCommand(withTrigger(""))!.spec;
  assert.equal(none.trigger, undefined);
  assert.ok(!renderCommand(none).includes("# trigger:"));
  assert.deepEqual(parseCommand(withTrigger("# trigger: ticket done persona=qa\n"))!.spec.trigger,
    { kind: "ticket", event: "done", persona: "qa" });
});

test("옛 # schedule: 줄은 읽히고 다시 쓰면 # trigger: schedule이 된다", () => {
  const spec = parseCommand(withTrigger("# schedule: */5 * * * *\n"))!.spec;
  assert.deepEqual(spec.trigger, { kind: "schedule", when: "*/5 * * * *" });
  const out = renderCommand(spec);
  assert.ok(out.includes("# trigger: schedule */5 * * * *\n") && !out.includes("# schedule:"));
});

test("모르는 트리거와 못 읽는 인자는 바이트 그대로 보존된다", () => {
  for (const line of ["# trigger: webhook x\n", "# trigger: webhook\n", "# trigger: ticket bogus  \n"]) {
    assert.ok(rt(line).includes(line), line);
  }
});

test("가짜 트리거 모듈을 등록하면 등록부 밖을 안 고쳐도 왕복이 그 모듈로 돈다", () => {
  registerTrigger({
    kind: "fake",
    parse: (a) => (/^\d+$/.test(a) ? { kind: "fake", n: Number(a) } : null),
    render: (t) => String((t.n as number) + 1),
    summary: () => "fake",
  });
  try {
    const spec = parseCommand(withTrigger("# trigger: fake 4\n"))!.spec;
    assert.deepEqual(spec.trigger, { kind: "fake", n: 4 });
    assert.ok(renderCommand(spec).includes("# trigger: fake 5\n")); // 모듈의 render가 쓰였다
  } finally {
    TRIGGERS.delete("fake");
  }
  assert.ok(rt("# trigger: fake 4\n").includes("# trigger: fake 4\n")); // 등록 해제 뒤엔 raw 보존
});

test("DIRA_STEP_LOG 줄 - bash -n 통과, 번호가 차례로 적히고, 파서는 본문에 넣지 않는다, §P535 prompt 줄도 읽는다", async () => {
  const dir = tmp();
  const spec: CommandSpec = { name: "s", env: [], steps: [
    { kind: "shell", body: "echo a" }, { kind: "prompt", body: "hi" }, { kind: "shell", body: "echo c" }] };
  const id = await createCommand(dir, spec);
  const f = path.join(dir, `${id}.sh`);
  assert.equal(spawnSync("bash", ["-n", f]).status, 0);
  const bin = path.join(path.dirname(dir), "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
  const log = path.join(path.dirname(dir), "steps");
  fs.writeFileSync(log, "");
  execFileSync("bash", [f], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DIRA_STEP_LOG: log } });
  assert.equal(fs.readFileSync(log, "utf8"), "1\n2\n3\n");
  const [e] = await listCommands(dir);
  assert.deepEqual(e!.editable && e!.spec, spec);
  const old = renderCommand(spec).replace('"${DIRA_TRIGGER_CONTEXT:-}$(', '"$(');
  assert.deepEqual(parseCommand(old)!.spec.steps[1], { kind: "prompt", body: "hi" });
  assert.match(old, /claude -p "\$\(cat/);
});
