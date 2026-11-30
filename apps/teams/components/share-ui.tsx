"use client";

/** P585-7 워커 공유하기 - 워커 화면의 머리 버튼(`ShareWorkerButton`), 연결 승인 카드와 공유 연결 목록(`ShareCards`).
 *  판정과 파일은 전부 서버(`lib/share.ts`)다. 이 파일은 그 결과를 그리고 액션을 부를 뿐이다. */
import { useCallback, useEffect, useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CopyCommand } from "@/components/copy-command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/components/language-provider";
import {
  approveShareAction,
  createShareKeyAction,
  denyShareAction,
  disconnectShareAction,
  readShareAction,
  type ShareKeyResult,
} from "@/app/(app)/p/[project]/workers/actions";
import type { ShareView } from "@/lib/share";

const POLL_MS = 10_000;

function useShare() {
  const [view, setView] = useState<ShareView | null>(null);
  const refresh = useCallback(() => void readShareAction().then(setView), []);
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);
  return { view, refresh };
}

export function ShareWorkerButton() {
  const t = useT();
  const { view } = useShare();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [tool, setTool] = useState("claude");
  const [slots, setSlots] = useState("1");
  const [result, setResult] = useState<ShareKeyResult | null>(null);
  const [pending, start] = useTransition();
  const shownName = name || view?.defaultName || "";

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setResult(null); // 키는 닫으면 다시 못 본다
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="outline" />}>{t("share.trigger")}</DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("share.trigger")}</DialogTitle>
          <DialogDescription>{t("share.description")}</DialogDescription>
        </DialogHeader>
        {result?.ok ? (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>{t("share.link")}</Label>
              <CopyCommand cmd={result.link} />
            </div>
            <div className="space-y-1">
              <Label>{t("share.key")}</Label>
              <CopyCommand cmd={result.key} />
            </div>
            <p className="text-xs text-muted-foreground">{t("share.once")}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="share-name">{t("share.name")}</Label>
              <Input id="share-name" className="font-mono" value={shownName} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="share-tool">{t("share.tool")}</Label>
              <select
                id="share-tool"
                className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                value={tool}
                onChange={(e) => setTool(e.target.value)}
              >
                {(view?.engines ?? ["claude"]).map((e) => (
                  <option key={e} value={e}>
                    {e}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="share-slots">{t("share.slots")}</Label>
              <Input id="share-slots" type="number" min={1} max={4} value={slots} onChange={(e) => setSlots(e.target.value)} />
            </div>
            {result && !result.ok && <p className="text-sm text-destructive">{t(`share.err.${result.error}`)}</p>}
            <Button
              size="sm"
              disabled={pending}
              onClick={() => start(async () => setResult(await createShareKeyAction(shownName, tool, Number(slots))))}
            >
              {pending ? t("share.creating") : t("share.create")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 워커 화면 맨 위의 연결 승인 카드들과 그 아래 공유 연결 목록. 둘 다 없으면 아무것도 안 그린다. */
export function ShareCards() {
  const t = useT();
  const { view, refresh } = useShare();
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (!view || (view.cards.length === 0 && view.conns.length === 0)) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      refresh();
    }
  };
  return (
    <div className="space-y-3">
      {view.cards.map((c) => (
        <Alert key={c.conn_id} data-share="card" className="border-primary/40">
          <AlertTitle>
            {t("share.card.title")} - {c.host_name}
          </AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="text-xs">
              {t("share.card.project")}: {c.project_name} / {t("share.card.git")}: <code className="font-mono break-all">{c.git_url}</code>
            </p>
            <p className="text-sm font-medium">{t("share.card.warning")}</p>
            {err[c.conn_id] && (
              <p className="text-xs text-destructive">
                {t("share.card.failed")} {err[c.conn_id]}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await approveShareAction(c.conn_id);
                    setErr((e) => ({ ...e, [c.conn_id]: r.ok ? "" : (r.message ?? "") }));
                  })
                }
              >
                {t("share.card.approve")}
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => denyShareAction(c.conn_id))}>
                {t("share.card.deny")}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ))}
      {view.conns.length > 0 && (
        <div className="space-y-1" data-share="conns">
          <h2 className="text-sm font-medium">{t("share.conns.title")}</h2>
          {view.conns.map((c) => (
            <div key={c.conn_id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
              <span>
                {c.host_name} / {c.project_name} <span className="text-xs text-muted-foreground">- {c.worker_name} ({c.tool}, {t("share.conns.slots")} {c.slots})</span>
              </span>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => disconnectShareAction(c.conn_id))}>
                {t("share.conns.disconnect")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
