"use client";

/** 앱 트리와 풀 모드 홈이 쓰는 `LanguageProvider`(PRF-2107). 전체 사전을 클라이언트 번들에서 읽는다 -
 *  서버에서 props로 내리면 `router.refresh()` 폴링(최소 600ms)마다 사전이 RSC로 다시 온다. */
import { messages, type Locale } from "@/lib/i18n";
import { LanguageProvider } from "./language-provider";

const ALL: Record<Locale, Record<string, string>> = { ko: messages("ko"), en: messages("en") };

export function FullLanguageProvider({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  return <LanguageProvider locale={locale} messages={ALL[locale]}>{children}</LanguageProvider>;
}
