"use client";

/** 루트 레이아웃 자체가 죽었을 때의 최후 방어선(§데스크톱 앱 고정하는 것 9 마지막 문단,
 *  요구 `bdb1d13c`) — `(app)`·`(site)` 어느 레이아웃도 못 뜬 상태라 이 파일이 직접
 *  `<html>`·`<body>`를 낸다(`app/not-found.tsx`와 같은 자리, 같은 이유로 Tailwind 없음).
 *  §비주얼 §6 에러 3요소를 지킨다. */
import { useEffect } from "react";
import { LazyFullLanguageProvider, useT } from "@/components/language-provider";
import { reportRenderer } from "@/components/error-reporter";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  // `LanguageProvider`가 위에 없다 — 루트 레이아웃 자체가 죽은 자리라서다(파일 머리 주석). PRF-2107부터
  // `useT()`는 위에서 받은 사전만 읽으므로 여기서 `ko` 사전을 건다. 이 파일은 모든 페이지 첫 로드에
  // 실리므로 정적 import 대신 그릴 때만 사전 청크를 받는 쪽을 쓴다.
  return (
    <LazyFullLanguageProvider locale="ko">
      <GlobalErrorPage error={error} />
    </LazyFullLanguageProvider>
  );
}

function GlobalErrorPage({ error }: { error: Error & { digest?: string } }) {
  const t = useT();
  useEffect(() => {
    console.error(error);
    reportRenderer("boundary", error);
  }, [error]);

  return (
    <html lang="ko-KR">
      <body>
        <main>
          <h1>{t("errorBoundary.title")}</h1>
          <pre>{error.message || error.digest || t("errorBoundary.noReason")}</pre>
          <button onClick={() => window.location.reload()}>{t("errorBoundary.retry")}</button>
        </main>
      </body>
    </html>
  );
}
