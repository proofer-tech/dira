"use client";

/** 첨부 미리보기 — 사람이 다시 읽는 면 넷(DESIGN.md §8 §개정 · §비주얼 §27 §개정).
 *
 *  fs 0 — `lib/attachment-format.ts`의 순수 문자열 함수만 쓰므로 서버 컴포넌트(티켓 상세)와
 *  `"use client"` 파일(세션 스트림 · 홈) 어디서든 import된다. 상태는 그림 갈래의 다이얼로그
 *  열림 하나(`AttachmentImage`)뿐이고, 서버-클라이언트 경계가 이 파일에 있다(P507).
 *
 *  자리는 그 문단이 있던 자리 그대로다 - 본문 아래 한 칸(`mt-3`), 여러 장이면 칩 줄과 같은
 *  `flex flex-wrap gap-2`다. 그림은 누르면 원본 크기 다이얼로그(P507, §27의 "라이트박스 0"을
 *  뒤집은 요구), 칩(`svg` 포함)은 새 탭이다. 갤러리 0 - 확대 손잡이 0 - 모션 0. */
import { Paperclip } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { AttachmentImage } from "@/components/image-viewer";
import { attachmentDisplayName, isImageAttachment } from "@/lib/attachment-format";
import type { ImageRef } from "@/lib/transcript";

export function AttachmentPreview({ project, paths }: { project: string; paths: string[] }) {
  if (paths.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {paths.map((p) => {
        const name = attachmentDisplayName(p);
        const href = `/api/attachment?project=${encodeURIComponent(project)}&path=${encodeURIComponent(p)}`;
        return isImageAttachment(name) ? (
          <AttachmentImage key={p} href={href} name={name} />
        ) : (
          <a key={p} href={href} target="_blank" rel="noreferrer">
            <Badge variant="secondary">
              <Paperclip aria-hidden />
              {name}
            </Badge>
          </a>
        );
      })}
    </div>
  );
}

/** 진행 기록·홈 대화의 도구 결과 이미지(P539) - 같은 썸네일과 원본 크기 다이얼로그다.
 *  `eventKey`는 `StreamEvent.key`(`<레코드>:<블록 순번>`)이고 바이트는 `/api/transcript-image`가 준다.
 *  세션이 안 붙은 참조(grok 등)는 그리지 않는다. */
export function TranscriptImages({ project, eventKey, images }: { project: string; eventKey: string; images: ImageRef[] }) {
  const cut = eventKey.lastIndexOf(":");
  const rec = eventKey.slice(0, cut);
  const block = eventKey.slice(cut + 1);
  return (
    <div className="flex flex-wrap gap-2 px-3 py-1 pl-9">
      {images.map((im) =>
        im.session ? (
          <AttachmentImage
            key={im.sub ?? "top"}
            href={`/api/transcript-image?${new URLSearchParams({
              project,
              session: im.session,
              rec,
              block,
              ...(im.sub === undefined ? {} : { sub: String(im.sub) }),
            })}`}
            name={`image ${im.sub ?? ""}`.trim()}
          />
        ) : null,
      )}
    </div>
  );
}
