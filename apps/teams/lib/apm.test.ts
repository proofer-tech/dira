import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyToLocal, personaChoices, overlayPersonas, overlaySquads, resolveHome, teamOf } from "./apm.ts";
import { savePersona } from "./projects.ts";

const w = (p: string, text: string) => {
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, text);
};

// dira_apm.py는 이 저장소 것을, apm CLI는 아무것도 안 하는 가짜를 쓴다.
process.env.DIRA_ENGINE = path.resolve(import.meta.dirname, "../../..");
const fake = path.join(mkdtempSync(path.join(tmpdir(), "apm-bin-")), "apm");
w(fake, "#!/bin/sh\nexit 0\n");
chmodSync(fake, 0o755);
process.env.DIRA_APM_BIN = fake;

function project(withTeam = true) {
  const repo = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "apm-"))), "proj");
  const queue = path.join(repo, ".dira");
  mkdirSync(path.join(queue, "personas"), { recursive: true });
  if (withTeam) {
    w(
      path.join(queue, "team/apm.yml"),
      "name: team\nversion: 1.0.0\ndependencies:\n  apm:\n    - ./personas/dev\n    - o/r/persona-pm#v1\n",
    );
    w(path.join(queue, "team/personas/dev/apm.yml"), "name: persona-dev\nversion: 1.0.0\n");
    w(path.join(queue, "team/personas/dev/PROFILE.md"), "# dev\n");
    w(path.join(queue, "team/apm_modules/o/r/persona-pm/apm.yml"), "name: persona-pm\nversion: 1.0.0\n");
    w(path.join(queue, "team/apm_modules/o/r/persona-pm/PROFILE.md"), "# pm\n");
  }
  return { repo, queue };
}

test("team의 로컬 페르소나는 그 자리에 쓰고 .dira에는 안 만든다", async () => {
  const { repo, queue } = project();
  const home = await resolveHome(queue, "persona", "dev", path.join(queue, "personas"));
  assert.equal(home.shared, false);
  await savePersona(home.base, home.name, "# dev2\n");
  assert.equal(readFileSync(path.join(queue, "team/personas/dev/PROFILE.md"), "utf8"), "# dev2\n");
  assert.equal(existsSync(path.join(queue, "personas/dev/PROFILE.md")), false);
});

test("공용 패키지는 shared, 로컬로 복사하면 apm.yml이 바뀌고 쓸 수 있다", async () => {
  const { repo, queue } = project();
  const base = path.join(queue, "personas");
  assert.equal((await resolveHome(queue, "persona", "pm", base)).shared, true);
  const { personas } = await overlayPersonas(queue, base, [], []);
  assert.deepEqual(personas.map((p) => [p.name, p.shared, p.body]), [["dev", false, "# dev\n"], ["pm", true, "# pm\n"]]);
  await copyToLocal(queue, "persona", "pm");
  const yml = readFileSync(path.join(queue, "team/apm.yml"), "utf8");
  assert.match(yml, /- \.\/personas\/pm\n/);
  assert.doesNotMatch(yml, /persona-pm#v1/);
  const home = await resolveHome(queue, "persona", "pm", base);
  assert.equal(home.shared, false);
  await savePersona(home.base, home.name, "# pm2\n");
  assert.equal(readFileSync(path.join(queue, "team/personas/pm/PROFILE.md"), "utf8"), "# pm2\n");
  await assert.rejects(copyToLocal(queue, "persona", "pm"));
});

test("team이 없으면 지금 위치를 그대로 쓴다", async () => {
  const { queue } = project(false);
  const base = path.join(queue, "personas");
  assert.deepEqual(await resolveHome(queue, "persona", "dev", base), { base, name: "dev", shared: false });
});

test("teamOf - <큐>/team/apm.yml이 있으면 그 경로, 부모의 dira-team/apm.yml만 있으면 그 경로 (P509 결정 3)", () => {
  const a = project(false);
  w(path.join(a.queue, "team/apm.yml"), "name: t\nversion: 1.0.0\n");
  assert.equal(teamOf(a.queue), path.join(a.queue, "team"));
  const b = project(false);
  w(path.join(b.repo, "dira-team/apm.yml"), "name: t\nversion: 1.0.0\n");
  assert.equal(teamOf(b.queue), path.join(b.repo, "dira-team"));
  w(path.join(b.queue, "team/apm.yml"), "name: t\nversion: 1.0.0\n"); // 둘 다 있으면 큐 안이 이긴다
  assert.equal(teamOf(b.queue), path.join(b.queue, "team"));
});

test("옛 dira-team만 있으면 로컬로 복사가 거절한다 - 쓰기는 <큐>/team에만 (P509 결정 3)", async () => {
  const { repo, queue } = project(false);
  w(path.join(repo, "dira-team/apm.yml"), "name: t\nversion: 1.0.0\n");
  await assert.rejects(copyToLocal(queue, "persona", "pm"), /0003/);
});

test("personaChoices - 패키지에만 있는 마켓 페르소나가 들어오고, team이 없으면 옛 판정 그대로다 (P580)", async () => {
  const { queue } = project();
  w(path.join(queue, "team/market/persona/o/mk/PROFILE.md"), "# mk\n");
  w(path.join(queue, "team/market/persona/o/mk/apm.yml"), "name: persona-mk\nversion: 1.0.0\n");
  // 가져오기는 사본 + apm.yml 의존성이고, `apm install`이 그 사본을 apm_modules로 들인다(가짜 apm은 이를 안 하니 직접 둔다).
  const yml = path.join(queue, "team/apm.yml");
  writeFileSync(yml, readFileSync(yml, "utf8") + "    - ./market/persona/o/mk\n");
  w(path.join(queue, "team/apm_modules/_local/persona-mk/PROFILE.md"), "# mk\n");
  w(path.join(queue, "team/apm_modules/_local/persona-mk/apm.yml"), "name: persona-mk\nversion: 1.0.0\n");
  const base = path.join(queue, "personas");
  assert.deepEqual(await personaChoices(queue, base, [], []), ["dev", "mk", "pm"]);

  const bare = project(false).queue;
  w(path.join(bare, "personas/a/PROFILE.md"), "# a\n");
  const b = path.join(bare, "personas");
  const list = [
    { name: "a", file: path.join(b, "a/PROFILE.md"), body: "# a\n", refs: { open: 0, wip: 0, total: 0 } },
    { name: "noprofile", file: path.join(b, "noprofile/PROFILE.md"), body: null, refs: { open: 0, wip: 0, total: 1 } },
  ];
  assert.deepEqual(await personaChoices(bare, b, list, []), ["a"]);
});

test("overlaySquads - apm_modules에만 남고 lock에 없는 스쿼드는 빼고 나머지는 돌려준다 (P647)", async () => {
  const { queue } = project();
  for (const n of ["default", "ok"]) {
    const dir = path.join(queue, `team/apm_modules/o/r/squad-${n}`);
    w(path.join(dir, "apm.yml"), `name: squad-${n}\nversion: 1.0.0\n`);
    w(path.join(dir, "members"), "dev\n");
  }
  w(path.join(queue, "team/apm.lock.yaml"), "dependencies:\n- repo_url: o/r/squad-ok\n  name: squad-ok\n");
  const squads = await overlaySquads(queue, path.join(queue, "squads"), []);
  assert.deepEqual(squads.map((s) => [s.name, s.members.map((m) => m.name)]), [["ok", ["dev"]]]);
});
