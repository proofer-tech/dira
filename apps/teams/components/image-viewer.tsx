"use client";

/** 그림 뷰어(DESIGN.md §P642) - 어두운 전체 화면 다이얼로그. 첨부 축소판과 도구 결과 그림이 공유한다.
 *  계산은 `lib/image-viewer-math.ts`(순수)에 있다. 라이브러리 0 - 갤러리 0 - 끌기 0 - 모션 0. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Download, ExternalLink, Image as ImageIcon, Maximize, Minimize, Scan, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useT } from "@/components/language-provider";
import { fitScale, formatLabel, metaLine, stepZoom, ZOOM_STEPS } from "@/lib/image-viewer-math";

const MAX_STEP = ZOOM_STEPS[ZOOM_STEPS.length - 1];
const MIN_STEP = ZOOM_STEPS[0];

function Tool({ label, children, ...p }: { label: string } & React.ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="ghost" size="icon" aria-label={label} className="text-neutral-300 hover:bg-white/10 hover:text-white" {...p} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

const Sep = () => <Separator orientation="vertical" className="mx-2 h-5 bg-white/15" />;

/** 열려 있는 동안만 마운트된다 - blob 수명과 이벤트 구독이 여기서 끝난다. */
function ViewerBody({ href, name, onClose }: { href: string; name: string; onClose: () => void }) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [zoom, setZoom] = useState<number | null>(null); // null = 맞춤
  const [full, setFull] = useState(false);
  const [copy, setCopy] = useState<"idle" | "ok" | "fail">("idle");

  useEffect(() => {
    let url: string | null = null;
    let dead = false;
    fetch(href)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((b) => {
        if (dead) return;
        url = URL.createObjectURL(b);
        setBlob(b);
        setSrc(url);
      })
      .catch(() => !dead && setSrc(href)); // 실패하면 원래 주소로, 용량만 뺀다
    return () => {
      dead = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [href]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth - 48, h: el.clientHeight - 48 }); // p-6 사방
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const fit = nat ? fitScale(box.w, box.h, nat.w, nat.h) : 1;
  const scale = zoom ?? fit;
  const step = useCallback((dir: 1 | -1) => setZoom((z) => stepZoom(z ?? fit, dir)), [fit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "+" || e.key === "=") step(1);
      else if (e.key === "-") step(-1);
      else if (e.key === "0") setZoom(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  const copyImage = async () => {
    try {
      if (!blob) throw new Error("no blob");
      const png =
        blob.type === "image/png"
          ? blob
          : await (async () => {
              const bmp = await createImageBitmap(blob);
              const c = document.createElement("canvas");
              c.width = bmp.width;
              c.height = bmp.height;
              c.getContext("2d")!.drawImage(bmp, 0, 0);
              return await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("png"))), "image/png"));
            })();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      setCopy("ok");
    } catch {
      setCopy("fail");
    }
    setTimeout(() => setCopy("idle"), 1500);
  };

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void rootRef.current?.requestFullscreen();
  };

  const meta = metaLine({
    format: formatLabel(name, blob?.type),
    width: nat?.w,
    height: nat?.h,
    bytes: blob?.size,
  });
  const pct = Math.round(scale * 100);
  const copyLabel = copy === "ok" ? t("attachment.copied") : copy === "fail" ? t("attachment.copyFailed") : t("attachment.copyImage");

  return (
    <div ref={rootRef} className="flex h-full w-full flex-col bg-neutral-950 text-neutral-100">
      <div className="flex h-14 shrink-0 items-center gap-3 px-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-white/10">
          <ImageIcon className="size-5" aria-hidden />
        </div>
        <div className="min-w-0">
          <DialogTitle className="truncate text-sm font-medium">{name}</DialogTitle>
          <div className="truncate text-xs text-neutral-400">{meta}</div>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <Tool label={t("attachment.zoomOut")} disabled={scale <= MIN_STEP + 1e-9} onClick={() => step(-1)}>
            <ZoomOut />
          </Tool>
          <button
            type="button"
            title={t("attachment.zoomReset")}
            aria-label={t("attachment.zoomReset")}
            onClick={() => setZoom(1)}
            className="w-12 text-center text-xs tabular-nums hover:text-white"
          >
            {pct}%
          </button>
          <Tool label={t("attachment.zoomIn")} disabled={scale >= MAX_STEP - 1e-9} onClick={() => step(1)}>
            <ZoomIn />
          </Tool>
          <Tool label={zoom === null ? t("attachment.actualSize") : t("attachment.fit")} onClick={() => setZoom(zoom === null ? 1 : null)}>
            <Scan />
          </Tool>
          {typeof document !== "undefined" && document.fullscreenEnabled && (
            <Tool label={full ? t("attachment.exitFullscreen") : t("attachment.fullscreen")} onClick={toggleFull}>
              {full ? <Minimize /> : <Maximize />}
            </Tool>
          )}
          <Sep />
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("attachment.openInNewTab")}
                  className="text-neutral-300 hover:bg-white/10 hover:text-white"
                  nativeButton={false}
                  render={<a href={href} target="_blank" rel="noreferrer" />}
                />
              }
            >
              <ExternalLink />
            </TooltipTrigger>
            <TooltipContent>{t("attachment.openInNewTab")}</TooltipContent>
          </Tooltip>
          <Tool label={copyLabel} onClick={copyImage} disabled={!blob}>
            {copy === "ok" ? <Check /> : copy === "fail" ? <X /> : <Copy />}
          </Tool>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("attachment.download")}
                  className="text-neutral-300 hover:bg-white/10 hover:text-white"
                  nativeButton={false}
                  render={<a href={src ?? href} download={name} />}
                />
              }
            >
              <Download />
            </TooltipTrigger>
            <TooltipContent>{t("attachment.download")}</TooltipContent>
          </Tooltip>
          <Sep />
          <Tool label={t("attachment.close")} onClick={onClose}>
            <X />
          </Tool>
        </div>
      </div>
      <span aria-live="polite" className="sr-only">
        {copy === "idle" ? "" : copyLabel}
      </span>
      {/* 빈 검은 영역(칸 자체 - 패딩)을 누르면 닫힌다. 그림은 안 닫는다. */}
      <div ref={boxRef} className="flex flex-1 overflow-auto p-6" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {src && (
          // eslint-disable-next-line @next/next/no-img-element -- 큐 안의 파일이다(§27 §개정)
          <img
            src={src}
            alt={name}
            onLoad={(e) => setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            style={nat ? { width: nat.w * scale, height: nat.h * scale } : undefined}
            className="m-auto max-w-none shrink-0"
          />
        )}
      </div>
    </div>
  );
}

/** 그림 갈래 - 축소판 버튼과 전체 화면 뷰어(P507 -> P642). */
export function AttachmentImage({ href, name }: { href: string; name: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<button type="button" className="cursor-zoom-in" aria-label={`${t("attachment.openPreview")}: ${name}`} />}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- 최적화할 원본이 큐 안의 파일이다(§27 §개정) */}
        <img src={href} alt={name} className="max-h-48 w-auto rounded-md border" />
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="top-0 left-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-neutral-950 p-0 text-neutral-100 ring-0 sm:max-w-none"
      >
        <ViewerBody href={href} name={name} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
