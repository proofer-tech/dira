"use client";

/** P611-1 연결 요청 카드 하나. 설정 `MCP` 절, 워커 화면 맨 위(그리고 이후 셸 알림 종)가 이 컴포넌트를 쓴다.
 *  `mcp` - `guest` - `ema_setup`은 `decideMcpAction`, `share`는 `approveShareAction` - `denyShareAction`을 부른다.
 *  끝나면 `onDone`이 불린다(호출한 화면이 목록을 다시 읽는다). */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/language-provider";
import { decideMcpAction } from "@/app/actions";
import { approveShareAction, denyShareAction } from "@/app/(app)/p/[project]/workers/actions";
import type { ConnCard } from "@/lib/share";

export type McpRequest = { id: string; clientName: string; host: string; confirm: string; kind: "mcp" | "guest" | "ema_setup"; project: string };
export type ConnectionRequest = McpRequest | (ConnCard & { kind: "share" });

export function ConnectionRequestCard({ c, onDone }: { c: ConnectionRequest; onDone: () => void }) {
  return c.kind === "share" ? <ShareCard c={c} onDone={onDone} /> : <McpCard c={c} onDone={onDone} />;
}

/** P584 MCP 카드와 P585 손님 카드(`kind: "guest"`), P605 Claude 자동 연결 - 손님 카드만 이름 고치기와 범위 고르기가 붙는다. */
function McpCard({ c, onDone }: { c: McpRequest; onDone: () => void }) {
  const t = useT();
  const [name, setName] = useState(c.clientName);
  const [scope, setScope] = useState<"view" | "edit">("view");
  const guest = c.kind === "guest";
  return (
    <div data-connect-request={c.kind} data-setting={guest ? "guest.approve" : "mcp.approve"} className="space-y-2 rounded-md border border-primary/40 bg-muted/50 p-3">
      <p className="text-sm font-medium">
        {guest ? `${t("settings.guest.approve.title")} - ${c.clientName} (${c.confirm})` : t(c.kind === "ema_setup" ? "settings.mcp.approve.ema.title" : "settings.mcp.approve.title")}
      </p>
      {guest ? (
        <>
          <p className="text-sm">
            {t("settings.guest.approve.project")}: {c.project}
          </p>
          <input
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            aria-label={t("settings.guest.approve.name")}
            className="h-8 w-full rounded-md border bg-background px-2 text-sm"
          />
          <div role="radiogroup" aria-labelledby={`scope-${c.id}`} className="flex items-center gap-4 text-sm">
            <span id={`scope-${c.id}`} className="text-muted-foreground">{t("settings.hosting.scopeLabel")}</span>
            {(["view", "edit"] as const).map((v) => (
              <label key={v} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name={`scope-${c.id}`}
                  data-scope={v}
                  checked={scope === v}
                  onChange={() => setScope(v)}
                  className="size-4 accent-primary"
                />
                {t(`settings.hosting.scope.${v}`)}
              </label>
            ))}
          </div>
          {scope === "edit" && <p data-setting="guest.approve.warn" className="text-xs text-destructive">{t("settings.guest.approve.editWarn")}</p>}
        </>
      ) : (
        <>
          {c.kind === "ema_setup" && <p className="text-sm">{t("settings.mcp.approve.ema.body")}</p>}
          <p className="text-sm">
            {c.clientName}
            {c.host && <span className="text-muted-foreground"> ({c.host})</span>}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("settings.mcp.approve.confirm")}: <code className="font-mono text-base text-foreground">{c.confirm}</code>
          </p>
        </>
      )}
      <div className="flex gap-2 border-t pt-3">
        <Button size="sm" disabled={guest && !name.trim()} onClick={() => void decideMcpAction(c.id, "approve", guest ? { name, scope } : undefined).then(onDone)}>
          {t("settings.mcp.approve.accept")}
        </Button>
        <Button size="sm" variant="outline" onClick={() => void decideMcpAction(c.id, "deny").then(onDone)}>
          {t("settings.mcp.approve.deny")}
        </Button>
      </div>
    </div>
  );
}

/** P585 워커 공유 요청 카드: 프로젝트 - git 원격 - 경고문, 승인이 실패하면 실패 문구. */
function ShareCard({ c, onDone }: { c: ConnCard; onDone: () => void }) {
  const t = useT();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <Alert data-connect-request="share" data-share="card" className="border-primary/40">
      <AlertTitle>
        {t("share.card.title")} - {c.host_name}
      </AlertTitle>
      <AlertDescription className="space-y-2">
        <p className="text-xs">
          {t("share.card.project")}: {c.project_name} / {t("share.card.git")}: <code className="font-mono break-all">{c.git_url}</code>
        </p>
        <p className="text-sm font-medium">{t("share.card.warning")}</p>
        {err && (
          <p className="text-xs text-destructive">
            {t("share.card.failed")} {err}
          </p>
        )}
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await approveShareAction(c.conn_id);
                setErr(r.ok ? "" : (r.message ?? ""));
              })
            }
          >
            {t("share.card.approve")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => void (await denyShareAction(c.conn_id)))}>
            {t("share.card.deny")}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** 종 ⑩ 안의 카드 목록. 결정이 끝나면 `router.refresh()`로 서버가 ⑩을 다시 판정한다(마지막 1건이면 ⑩이 꺼진다).
 *  팝오버는 여기서 닫지 않는다. 순서는 부르는 쪽이 오름차순으로 넘긴다. */
export function ConnectionRequestList({ requests }: { requests: ConnectionRequest[] }) {
  const router = useRouter();
  return (
    <div className="col-start-2 grid gap-2">
      {requests.map((c) => (
        <ConnectionRequestCard key={c.kind === "share" ? `share-${c.conn_id}` : c.id} c={c} onDone={() => router.refresh()} />
      ))}
    </div>
  );
}
