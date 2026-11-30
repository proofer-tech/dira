"use client";

/** P585-3 손님 화면 띠와 갱신 - 호스트 이름 띠, 15초 갱신, 오프라인 장(DESIGN.md P585 값 `손님 화면`, `호스트가 꺼지면`).
 *  손님 표식은 `<html data-dira-guest>`다 - 보드 폴링(`BoardPolling`)과 1초 이른 갱신(`EarlyRefreshPolling`)이 이 값을 보고 물러난다
 *  (중계 한도를 아끼려는 것이다, 결정 10). 갱신은 이 컴포넌트 하나가 `pollMs`마다 `router.refresh()`로 한다.
 *  호스트가 꺼지면 중계가 `502 tunnel offline`을 주거나 연결이 끊긴다 - 그러면 화면 전체를 덮는 한 장을 보이고 60초마다 다시 묻는다. */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/components/language-provider";

export const GUEST_ATTR = "data-dira-guest";
const OFFLINE_RETRY_MS = 60_000;

export function GuestWatch({ host, scope, pollMs, project }: { host: string; scope: "view" | "edit"; pollMs: number; project: string }) {
  const router = useRouter();
  const t = useT();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute(GUEST_ATTR, "1");
    return () => document.documentElement.removeAttribute(GUEST_ATTR);
  }, []);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let down = false;
      try {
        if (document.hidden && !offline) throw new Error("hidden"); // 안 보이면 묻지 않는다
        const r = await fetch(`/api/revision?project=${encodeURIComponent(project)}`, { cache: "no-store" });
        down = r.status === 502 || r.status === 503;
      } catch (e) {
        down = (e as Error).message !== "hidden";
      }
      if (stop) return;
      setOffline(down);
      if (!down && !document.hidden) router.refresh();
      timer = setTimeout(tick, down ? OFFLINE_RETRY_MS : pollMs);
    };
    timer = setTimeout(tick, offline ? OFFLINE_RETRY_MS : pollMs);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // offline이 바뀌어도 타이머를 다시 거는 것은 의도다(주기가 15초에서 60초로 바뀐다)
  }, [pollMs, project, router, offline]);

  const scopeLabel = t(`settings.hosting.scope.${scope}`);
  return (
    <>
      <p data-guest-band className="border-b bg-muted px-6 py-1 text-xs text-muted-foreground">
        {t("guest.band").replace("{host}", host).replace("{scope}", scopeLabel)}
      </p>
      {offline && (
        <div data-guest-offline role="alert" className="fixed inset-0 z-[100] flex flex-col items-center justify-center gap-2 bg-background">
          <p className="text-lg font-medium">{t("guest.offline")}</p>
          <p className="text-sm text-muted-foreground">{t("guest.offlineHint")}</p>
        </div>
      )}
    </>
  );
}
