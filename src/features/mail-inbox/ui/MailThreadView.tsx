import { useEffect, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { EntityFileViewer, type EntityFileViewerItem } from "@/entities/entity";
import {
  formatMailAddress,
  formatMailDate,
  mailAttachmentUrl,
  sanitizeMailHtml,
  type MailAttachment,
  type MailMessage,
} from "@/entities/mail";
import { Button } from "@/shared/ui/button";

export function MailThreadView({
  messages,
  attachments,
  onReply,
  onForward,
  onDelete,
}: {
  messages: MailMessage[];
  attachments: MailAttachment[];
  onReply: (message: MailMessage) => void;
  onForward: (message: MailMessage) => void;
  onDelete?: () => void;
}) {
  const latest = messages[messages.length - 1];
  const images = useMemo(
    () => attachments.filter(isImageAttachment),
    [attachments],
  );
  const viewerFiles = useMemo<EntityFileViewerItem[]>(
    () =>
      images
        .filter((file) => Boolean(file.storagePath?.trim()))
        .map((file) => ({
          id: file.id,
          name: file.filename,
          mimeType: file.contentType,
          size: file.sizeBytes,
          resolveUrl: () => mailAttachmentUrl(file.storagePath!),
        })),
    [images],
  );
  const [viewerId, setViewerId] = useState<string | null>(null);

  return (
    <div className="flex min-h-0 flex-col">
      {latest ? (
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 className="min-w-0 truncate text-base font-semibold">
            {latest.subject}
          </h2>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onReply(latest)}
            >
              Ответить
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onForward(latest)}
            >
              Переслать
            </Button>
            {onDelete ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onDelete}
              >
                <Trash2 className="size-3.5" />
                Удалить
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        {messages.map((message) => (
          <article
            key={message.id}
            className="border-b border-border px-4 py-4"
          >
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-medium">
                {formatMailAddress(message.from) || "Без адреса"}
              </p>
              <time className="shrink-0 text-xs text-muted-foreground">
                {formatMailDate(message.sentAt)}
              </time>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Кому:{" "}
              {message.to.map(formatMailAddress).filter(Boolean).join(", ") ||
                "—"}
            </p>
            {message.cc.length > 0 ? (
              <p className="text-xs text-muted-foreground">
                Копия:{" "}
                {message.cc.map(formatMailAddress).filter(Boolean).join(", ")}
              </p>
            ) : null}
            {message.bodyHtml ? (
              <div
                className="mt-3 text-sm leading-relaxed break-words [&_a]:underline [&_img]:max-w-full [&_p]:my-2"
                dangerouslySetInnerHTML={{
                  __html: sanitizeMailHtml(message.bodyHtml),
                }}
              />
            ) : (
              <p className="mt-3 text-sm leading-relaxed whitespace-pre-wrap">
                {message.bodyText}
              </p>
            )}
            <AttachmentList
              files={attachments.filter(
                (file) => file.messageId === message.id,
              )}
              onOpenImage={(id) => setViewerId(id)}
            />
          </article>
        ))}
      </div>

      <EntityFileViewer
        open={viewerId != null}
        onOpenChange={(open) => {
          if (!open) setViewerId(null);
        }}
        files={viewerFiles}
        activeId={viewerId}
        onActiveIdChange={setViewerId}
      />
    </div>
  );
}

function isImageAttachment(file: MailAttachment): boolean {
  if (file.contentType.toLowerCase().startsWith("image/")) return true;
  return /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(file.filename);
}

function formatSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function AttachmentList({
  files,
  onOpenImage,
}: {
  files: MailAttachment[];
  onOpenImage: (id: string) => void;
}) {
  if (files.length === 0) return null;
  const images = files.filter(isImageAttachment);
  const others = files.filter((file) => !isImageAttachment(file));

  return (
    <div className="mt-3 flex flex-col gap-3">
      {images.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {images.map((file) => (
            <li key={file.id}>
              <AttachmentImageThumb
                file={file}
                onOpen={() => onOpenImage(file.id)}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {others.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {others.map((file) => (
            <li key={file.id}>
              <AttachmentFileLink file={file} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function AttachmentFileLink({ file }: { file: MailAttachment }) {
  const [opening, setOpening] = useState(false);
  return (
    <button
      type="button"
      className="text-sm text-primary underline-offset-2 hover:underline disabled:opacity-50"
      disabled={!file.storagePath || opening}
      onClick={() => {
        if (!file.storagePath) return;
        setOpening(true);
        void mailAttachmentUrl(file.storagePath)
          .then((url) => window.open(url, "_blank", "noopener"))
          .catch((error: unknown) => {
            toast.error(
              error instanceof Error
                ? error.message
                : "Не удалось открыть файл",
            );
          })
          .finally(() => setOpening(false));
      }}
    >
      {file.filename}
      <span className="text-muted-foreground">
        {" "}
        · {formatSize(file.sizeBytes)}
      </span>
    </button>
  );
}

function AttachmentImageThumb({
  file,
  onOpen,
}: {
  file: MailAttachment;
  onOpen: () => void;
}) {
  if (!file.storagePath) {
    return <AttachmentFileLink file={file} />;
  }

  return (
    <AttachmentImageThumbLoaded
      key={file.storagePath}
      file={file}
      storagePath={file.storagePath}
      onOpen={onOpen}
    />
  );
}

function AttachmentImageThumbLoaded({
  file,
  storagePath,
  onOpen,
}: {
  file: MailAttachment;
  storagePath: string;
  onOpen: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void mailAttachmentUrl(storagePath)
      .then((signed) => {
        if (!cancelled) setUrl(signed);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [storagePath]);

  if (failed) {
    return <AttachmentFileLink file={file} />;
  }

  return (
    <button
      type="button"
      className="group flex w-36 flex-col overflow-hidden rounded-md border border-border bg-muted/30 text-left transition-colors hover:border-primary/40 hover:bg-muted/50"
      onClick={onOpen}
      title={file.filename}
    >
      <span className="relative flex h-28 w-full items-center justify-center bg-muted/60">
        {url ? (
          <img
            src={url}
            alt={file.filename}
            className="h-full w-full object-cover"
            loading="lazy"
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="text-xs text-muted-foreground">…</span>
        )}
      </span>
      <span className="truncate px-2 py-1.5 text-xs">
        <span className="block truncate font-medium">{file.filename}</span>
        <span className="text-muted-foreground">
          {formatSize(file.sizeBytes)}
        </span>
      </span>
    </button>
  );
}
