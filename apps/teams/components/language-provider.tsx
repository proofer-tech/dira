"use client";

/** 언어를 서버에서 클라이언트로 나르는 통로 (DESIGN.md §0-16 §장치).
 *
 *  `keymap-provider.tsx`와 같은 모양이다 — 언어도 **파일**이고 화면을 그리는 것은 클라이언트
 *  컴포넌트다. 루트 레이아웃이 `readLanguage()`를 한 번 읽어 여기로 내리고, 아래는
 *  `useContext`로 꺼내 쓴다.
 *
 *  PRF-2107 - 사전도 위에서 받는다. 이 파일이 `lib/i18n.ts`를 import하면 이 훅을 쓰는 모든 화면의
 *  첫 로드에 두 사전(약 90KB)이 실린다. 앱 트리는 `full-language-provider.tsx`가 전체 사전을, 랜딩-only
 *  공개 사이트는 서버가 고른 사이트 키만(`isSiteKey`) 내린다. */

import { createContext, useContext } from "react";
import dynamic from "next/dynamic";
import { DEFAULT_LOCALE, type Locale } from "@/lib/locale";

const LanguageContext = createContext<{ locale: Locale; messages: Record<string, string> }>({
  locale: DEFAULT_LOCALE,
  messages: {},
});

export function LanguageProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Record<string, string>;
  children: React.ReactNode;
}) {
  return <LanguageContext value={{ locale, messages }}>{children}</LanguageContext>;
}

export function useLocale(): Locale {
  return useContext(LanguageContext).locale;
}

/** 화면이 문구를 그릴 때 쓰는 자리. `t(locale, key)`와 같이 없는 키는 던진다. */
export function useT(): (key: string) => string {
  const { messages } = useContext(LanguageContext);
  return (key: string) => {
    const value = messages[key];
    if (value === undefined) throw new Error(`i18n: 사전에 없는 키 "${key}" (ko에도 없음)`);
    return value;
  };
}

/** 그릴 때만 사전 청크를 받는 전체 사전 provider. 자리가 둘이다. 사이트 레이아웃(서버)의 풀 모드 갈래 -
 *  서버 컴포넌트가 정적으로 import한 클라이언트 컴포넌트는 그리지 않아도 첫 로드 청크에 묶인다(PRF-2094와
 *  같은 이유). 그리고 `app/global-error.tsx` - 모든 페이지 첫 로드에 같이 실리는 파일이다. 랜딩-only는 둘 다
 *  안 그려 사전을 받지 않고, 풀 모드는 SSR이 그대로라 화면이 같다. */
export const LazyFullLanguageProvider = dynamic(() =>
  import("./full-language-provider").then((m) => m.FullLanguageProvider),
);
