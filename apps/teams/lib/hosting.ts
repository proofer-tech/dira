/** P586-1 호스팅 열림 표시 - 프로젝트마다 `~/.config/dira/hosting/<id>/open.json`(0600, `{opened_at}`)이 있으면 열림이다.
 *  server-only(`node:*`). 프로젝트 id는 파일 경로가 되므로 `hostingDir`(SAFE_ID)가 서버에서 거른다.
 *  `root`는 테스트용 주입 자리다(기본은 `hosting/` 전체 폴더). */
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { hostingDir } from "./remote-workers.ts";

const OPEN = "open.json";
const dirOf = (id: string, root?: string): string | null => {
  const d = hostingDir(id);
  return d && root ? path.join(root, id) : d;
};

export function isProjectOpen(id: string, root?: string): boolean {
  const d = dirOf(id, root);
  return !!d && existsSync(path.join(d, OPEN));
}

export function listOpenProjects(root?: string): string[] {
  const base = root ?? path.dirname(hostingDir("x")!);
  try {
    return readdirSync(base).filter((id) => isProjectOpen(id, root)).sort();
  } catch {
    return [];
  }
}

/** 열기는 표시 파일을 쓰고(이미 있으면 그대로) 닫기는 지운다. 안전하지 않은 id는 false. */
export function setProjectOpen(id: string, on: boolean, root?: string): boolean {
  const d = dirOf(id, root);
  if (!d) return false;
  const file = path.join(d, OPEN);
  if (!on) {
    rmSync(file, { force: true });
    return true;
  }
  if (existsSync(file)) return true;
  mkdirSync(d, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ opened_at: new Date().toISOString() }), { mode: 0o600, flag: "wx" });
  chmodSync(file, 0o600);
  return true;
}
