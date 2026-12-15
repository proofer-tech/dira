/** 티켓 fm `notify:` 대상 검사 (DESIGN.md §P626 결정 1). 폼(칸 아래 오류)과 서버 액션(신뢰 경계)이 같이 쓴다.
 *  입력은 줄마다 대상 하나다. 반환 `error`는 `lib/i18n.ts` 키이고 `n`은 그 문구에 끼울 값이다. */
export const NOTIFY_MAX = 4;

export type NotifyCheck = { targets: string[]; error?: { key: string; arg: string } };

function badWebhook(u: string): boolean {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return true;
  }
  if (url.protocol === "https:") return false;
  return !(url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));
}

export function checkNotify(raw: string): NotifyCheck {
  const targets = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (targets.length > NOTIFY_MAX) return { targets, error: { key: "ticket.notify.errTooMany", arg: String(NOTIFY_MAX) } };
  for (const x of targets) {
    if (/\s/.test(x)) return { targets, error: { key: "ticket.notify.errSpace", arg: x } };
    const ok = x.startsWith("trigger:")
      ? /^trigger:trig_\S+$/.test(x)
      : x.startsWith("webhook:") && !badWebhook(x.slice("webhook:".length));
    if (!ok) return { targets, error: { key: "ticket.notify.errFormat", arg: x } };
  }
  return { targets };
}
