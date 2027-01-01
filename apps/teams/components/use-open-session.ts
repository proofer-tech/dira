"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { switchHome } from "@/app/(app)/p/[project]/home/actions";
import { useT } from "@/components/language-provider";
import { useTrackedRouter } from "@/lib/route-pending";
import { writeStoredActiveTab } from "@/lib/tabs";

/** 홈에 그 세션을 연다(§P648 결정 5 - §P649 결정 2가 같이 쓴다): 탭 만들기 - 이 창의 활성 탭 적기 - 이동.
 *  돌려받은 `sessionId`가 다르면 홈이 거절한 것이라 이동하지 않고 토스트로 알린다. */
export function useOpenSession(project: string) {
  const router = useTrackedRouter();
  const t = useT();
  const busy = useRef(false);
  const [pending, setPending] = useState(false);

  const open = async (sessionId: string) => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      if ((await switchHome(project, sessionId)).sessionId !== sessionId) throw new Error("refused");
      writeStoredActiveTab(project, sessionId);
      router.push(`/p/${project}`);
    } catch {
      toast(t("boardPage.sessions.openFailed"));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };

  return { open, pending };
}
