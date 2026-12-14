import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Loader2,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { mailAttachmentUrl, type MailAttachment } from "@/entities/mail";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/ui/dialog";

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 0.25;

type MailImageViewerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  images: MailAttachment[];
  activeId: string | null;
  onActiveIdChange: (id: string) => void;
};

function formatSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function ImageStage({
  url,
  name,
  zoom,
  onZoomChange,
}: {
  url: string;
  name: string;
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  return (
    <div
      className={cn(
        "relative flex size-full items-center justify-center overflow-hidden",
        zoom > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in",
      )}
      onDoubleClick={() => onZoomChange(zoom === 1 ? 2 : 1)}
      onWheel={(event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const delta = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
        onZoomChange(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom + delta)));
      }}
      onPointerDown={(event) => {
        if (zoom <= 1) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: offset.x,
          originY: offset.y,
        };
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        setOffset({
          x: drag.originX + (event.clientX - drag.startX),
          y: drag.originY + (event.clientY - drag.startY),
        });
      }}
      onPointerUp={(event) => {
        if (dragRef.current?.pointerId === event.pointerId) {
          dragRef.current = null;
          setDragging(false);
        }
      }}
      onPointerCancel={() => {
        dragRef.current = null;
        setDragging(false);
      }}
    >
      <img
        src={url}
        alt={name}
        draggable={false}
        className="max-h-full max-w-full object-contain select-none"
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
          transformOrigin: "center center",
          transition: dragging ? undefined : "transform 120ms ease-out",
        }}
      />
    </div>
  );
}

export function MailImageViewer({
  open,
  onOpenChange,
  images,
  activeId,
  onActiveIdChange,
}: MailImageViewerProps) {
  const index = images.findIndex((item) => item.id === activeId);
  const file = index >= 0 ? images[index]! : null;
  const fileId = file?.id ?? null;

  const [zoomState, setZoomState] = useState({
    id: null as string | null,
    value: 1,
  });
  const [copyDone, setCopyDone] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const zoom = zoomState.id === fileId ? zoomState.value : 1;
  const storagePath = open ? (file?.storagePath ?? null) : null;

  const signed = useAsyncValue(async () => {
    if (!storagePath) return null;
    return mailAttachmentUrl(storagePath);
  }, [storagePath]);

  const url = signed.status === "ready" ? signed.value : null;
  const loading = Boolean(storagePath) && signed.status === "loading";
  const error =
    open && file && !file.storagePath
      ? "Файл недоступен"
      : signed.status === "error"
        ? signed.error instanceof Error
          ? signed.error.message
          : "Не удалось открыть изображение"
        : null;

  function setZoom(value: number | ((current: number) => number)) {
    if (!fileId) return;
    setZoomState((prev) => {
      const current = prev.id === fileId ? prev.value : 1;
      const next = typeof value === "function" ? value(current) : value;
      return { id: fileId, value: next };
    });
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (index > 0) onActiveIdChange(images[index - 1]!.id);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        if (index >= 0 && index < images.length - 1) {
          onActiveIdChange(images[index + 1]!.id);
        }
      } else if (event.key === "+" || event.key === "=") {
        if (!fileId) return;
        event.preventDefault();
        setZoom((value) => Math.min(ZOOM_MAX, value + ZOOM_STEP));
      } else if (event.key === "-") {
        if (!fileId) return;
        event.preventDefault();
        setZoom((value) => Math.max(ZOOM_MIN, value - ZOOM_STEP));
      } else if (event.key === "0") {
        if (!fileId) return;
        event.preventDefault();
        setZoom(1);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, index, images, fileId, onActiveIdChange]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  async function blobToPng(blob: Blob): Promise<Blob> {
    if (blob.type === "image/png") return blob;
    const objectUrl = URL.createObjectURL(blob);
    try {
      return await new Promise<Blob>((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          const canvas = document.createElement("canvas");
          canvas.width = image.naturalWidth;
          canvas.height = image.naturalHeight;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Не удалось подготовить изображение"));
            return;
          }
          ctx.drawImage(image, 0, 0);
          canvas.toBlob((result) => {
            if (result) resolve(result);
            else reject(new Error("Не удалось подготовить изображение"));
          }, "image/png");
        };
        image.onerror = () =>
          reject(new Error("Не удалось подготовить изображение"));
        image.src = objectUrl;
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function handleCopy() {
    if (!url) return;
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        const pngPromise = fetch(url).then(async (response) => {
          if (!response.ok) throw new Error("Не удалось загрузить изображение");
          return blobToPng(await response.blob());
        });
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ "image/png": pngPromise }),
          ]);
          toast.success("Изображение скопировано");
          setCopyDone(true);
          if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
          copyTimerRef.current = setTimeout(() => setCopyDone(false), 1600);
          return;
        } catch {
          /* fall through */
        }
      }
      await navigator.clipboard.writeText(url);
      toast.success("Ссылка скопирована");
      setCopyDone(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopyDone(false), 1600);
    } catch {
      toast.error("Не удалось скопировать");
    }
  }

  async function handleDownload() {
    if (!url || !file) return;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Не удалось скачать файл");
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = file.filename || "image";
      anchor.click();
      URL.revokeObjectURL(objectUrl);
    } catch (reason: unknown) {
      toast.error(
        reason instanceof Error ? reason.message : "Не удалось скачать файл",
      );
    }
  }

  const hasPrev = index > 0;
  const hasNext = index >= 0 && index < images.length - 1;
  const metaParts = [
    "Изображение",
    file ? formatSize(file.sizeBytes) : null,
    images.length > 1 && index >= 0 ? `${index + 1} из ${images.length}` : null,
  ].filter(Boolean);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        forceOverlay
        overlayClassName="bg-black/80 supports-backdrop-filter:backdrop-blur-md"
        className={cn(
          "fixed inset-0 top-0 left-0 z-50 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 bg-transparent p-0 text-white shadow-none ring-0 outline-none sm:max-w-none",
          "data-open:zoom-in-100 data-closed:zoom-out-100",
        )}
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">
          {file?.filename ?? "Просмотр изображения"}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Просмотр вложения письма
        </DialogDescription>

        <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent px-3 pt-3 pb-10 sm:px-4">
          <div className="pointer-events-auto min-w-0 flex-1">
            <p className="truncate text-sm font-medium tracking-tight">
              {file?.filename ?? "Изображение"}
            </p>
            {metaParts.length > 0 ? (
              <p className="mt-0.5 truncate text-[11px] text-white/55">
                {metaParts.join(" · ")}
              </p>
            ) : null}
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Уменьшить"
              disabled={zoom <= ZOOM_MIN}
              onClick={() =>
                setZoom((value) => Math.max(ZOOM_MIN, value - ZOOM_STEP))
              }
            >
              <ZoomOut className="size-4" />
            </Button>
            <button
              type="button"
              className="min-w-10 rounded-md px-1.5 py-1 text-center text-[11px] tabular-nums text-white/70 hover:bg-white/10 hover:text-white"
              title="Сбросить масштаб"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Увеличить"
              disabled={zoom >= ZOOM_MAX}
              onClick={() =>
                setZoom((value) => Math.min(ZOOM_MAX, value + ZOOM_STEP))
              }
            >
              <ZoomIn className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Сбросить масштаб"
              onClick={() => setZoom(1)}
            >
              <RotateCcw className="size-3.5" />
            </Button>
            <span className="mx-1 h-4 w-px bg-white/15" aria-hidden />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Копировать изображение"
              title="Копировать"
              disabled={!url}
              onClick={() => void handleCopy()}
            >
              {copyDone ? (
                <Check className="size-4" />
              ) : (
                <Copy className="size-4" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Скачать"
              disabled={!url}
              onClick={() => void handleDownload()}
            >
              <Download className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-white/80 hover:bg-white/10 hover:text-white"
              aria-label="Закрыть"
              onClick={() => onOpenChange(false)}
            >
              <X className="size-4" />
            </Button>
          </div>
        </header>

        {hasPrev ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-1/2 left-2 z-20 size-10 -translate-y-1/2 rounded-full bg-black/35 text-white/85 hover:bg-black/55 hover:text-white sm:left-3"
            aria-label="Предыдущее фото"
            onClick={() => onActiveIdChange(images[index - 1]!.id)}
          >
            <ChevronLeft className="size-5" />
          </Button>
        ) : null}
        {hasNext ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-1/2 right-2 z-20 size-10 -translate-y-1/2 rounded-full bg-black/35 text-white/85 hover:bg-black/55 hover:text-white sm:right-3"
            aria-label="Следующее фото"
            onClick={() => onActiveIdChange(images[index + 1]!.id)}
          >
            <ChevronRight className="size-5" />
          </Button>
        ) : null}

        <div
          className="flex min-h-0 flex-1 items-center justify-center px-3 pt-16 pb-6 sm:px-14"
          onClick={(event) => {
            if (event.target === event.currentTarget) onOpenChange(false);
          }}
        >
          {loading ? (
            <div className="flex flex-col items-center gap-3 text-white/70">
              <Loader2 className="size-8 animate-spin" />
              <p className="text-sm">Загрузка…</p>
            </div>
          ) : error ? (
            <p className="text-sm text-white/80">{error}</p>
          ) : url && file ? (
            <ImageStage
              key={url}
              url={url}
              name={file.filename}
              zoom={zoom}
              onZoomChange={setZoom}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
