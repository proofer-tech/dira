"use client";

/** P585-5 워커 화면의 호스트 쪽 원격 워커: `원격 워커 등록` 창 - 원격 워커 행 - `병합 대기`(DESIGN.md P585 §값 - 공유 워커).
 *  판정은 서버(`lib/remote-workers.ts`)가 한다. 이 파일은 키를 화면 상태로만 쥐고 5초마다 서버 액션에 넘긴다. */
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useT } from "@/components/language-provider";
import {
  mergeBranchAction,
  mergeTicketAction,
  pollRemoteWorkerAction,
  registerRemoteWorkerAction,
  releaseRemoteWorkerAction,
} from "@/app/(app)/p/[project]/workers/actions";
import type { PendingMerge, RemoteRow } from "@/lib/remote-workers";

const POLL_MS = 5000; // lib/remote-workers.ts의 POLL_MS와 같다(그 파일은 node:* 를 타서 클라이언트가 못 읽는다)

export function AddRemoteWorkerButton({ projectId }: { projectId: string }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [key, setKey] = useState("");
  const [waiting, setWaiting] = useState<string | null>(null); // 승인을 기다리는 연결 id
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, start] = useTransition();

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const r = await pollRemoteWorkerAction(projectId, waiting, key);
      if (r === "approved") {
        setWaiting(null);
        setOpen(false);
        setKey("");
        router.refresh();
      } else if (r === "denied") {
        setWaiting(null);
        setMsg(t("remoteWorker.denied"));
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, key, projectId, router, t]);

  const submit = () =>
    start(async () => {
      setMsg(null);
      const r = await registerRemoteWorkerAction(projectId, link, key);
      if (r.ok) setWaiting(r.id);
      else setMsg(`${t(`remoteWorker.err.${r.error}`)}${r.detail ? ` (${r.detail})` : ""}`);
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>{t("remoteWorker.open")}</DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("remoteWorker.title")}</DialogTitle>
          <DialogDescription>{t("remoteWorker.warning")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="remote-link">{t("remoteWorker.link")}</Label>
            <Input id="remote-link" className="font-mono" value={link} onChange={(e) => setLink(e.target.value)} disabled={!!waiting} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="remote-key">{t("remoteWorker.key")}</Label>
            <Input id="remote-key" className="font-mono" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} disabled={!!waiting} />
          </div>
          {waiting && <p className="text-sm text-muted-foreground" role="status">{t("remoteWorker.pending")}</p>}
          {msg && <p className="text-sm text-destructive" role="status">{msg}</p>}
          <Button onClick={submit} disabled={busy || !!waiting || !link.trim() || !key.trim()}>
            {t("remoteWorker.submit")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RemoteWorkerTable({ projectId, rows }: { projectId: string; rows: RemoteRow[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, start] = useTransition();
  if (rows.length === 0) return null;
  return (
    <Table>
      <TableHeader>
        <TableRow className="h-9">
          <TableHead className="h-9 px-3 text-xs">{t("project.list.nameHeader")}</TableHead>
          <TableHead className="h-9 px-3 text-xs">{t("boardPage.column.status")}</TableHead>
          <TableHead className="h-9 px-3 text-xs">{t("workers.table.holdingHeader")}</TableHead>
          <TableHead className="h-9 px-3 text-xs">{t("remoteWorker.lastStep")}</TableHead>
          <TableHead className="h-9 px-3 text-right text-xs">{t("project.list.actionsHeader")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id} className="h-9">
            <TableCell className="px-3 py-0">
              <span className="font-mono text-xs">{r.name}</span> <Badge variant="outline">{t("remoteWorker.badge")}</Badge>
            </TableCell>
            <TableCell className="px-3 py-0 text-xs">{t(`remoteWorker.status.${r.status}`)}</TableCell>
            <TableCell className="px-3 py-0 font-mono text-xs">
              {r.holding ? (
                <Link href={`/p/${projectId}/tickets/${encodeURIComponent(r.holding)}`} className="hover:underline">{r.holding}</Link>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </TableCell>
            <TableCell className="px-3 py-0 font-mono text-xs break-all">{r.lastStep ?? <span className="text-muted-foreground">—</span>}</TableCell>
            <TableCell className="px-3 py-0 text-right">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => start(async () => { await releaseRemoteWorkerAction(projectId, r.id); router.refresh(); })}>
                {t("remoteWorker.release")}
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function MergeQueue({ projectId, items }: { projectId: string; items: PendingMerge[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [state, setState] = useState<Record<string, string>>({}); // 브랜치 -> conflict | dirty | git:<사유> | ticket:<해시>
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">{t("remoteWorker.merge.title")}</h2>
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("remoteWorker.merge.empty")}</p>
      ) : (
        <ul className="space-y-2">
          {items.map((m) => {
            const s = state[m.branch];
            return (
              <li key={m.branch} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs">{m.branch}</span>
                <Link href={`/p/${projectId}/tickets/${encodeURIComponent(m.ticket)}`} className="font-mono text-xs text-muted-foreground hover:underline">{m.ticket}</Link>
                {s === "conflict" && <Badge variant="outline" className="text-status-blocked">{t("remoteWorker.merge.conflict")}</Badge>}
                {s === "dirty" && <span className="text-xs text-destructive">{t("remoteWorker.merge.dirty")}</span>}
                {s?.startsWith("git") && <span className="text-xs text-destructive">{t("remoteWorker.err.git")} {s.slice(4)}</span>}
                {s?.startsWith("ticket:") ? (
                  <Link href={`/p/${projectId}/tickets/${s.slice(7)}`} className="font-mono text-xs hover:underline">{s.slice(7)}</Link>
                ) : s === "conflict" ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => start(async () => {
                    const r = await mergeTicketAction(projectId, m.branch);
                    if (r.ok) setState((p) => ({ ...p, [m.branch]: `ticket:${r.hash}` }));
                    router.refresh();
                  })}>{t("remoteWorker.merge.ticket")}</Button>
                ) : (
                  <Button size="sm" disabled={busy} onClick={() => start(async () => {
                    const r = await mergeBranchAction(projectId, m.branch);
                    if (r.ok) router.refresh();
                    else setState((p) => ({ ...p, [m.branch]: r.error === "git" || r.error === "bad_branch" ? `git:${r.detail ?? ""}` : r.error }));
                  })}>{t("remoteWorker.merge.button")}</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
