import { useEffect, useMemo, useState } from "react";
import { EntityFileViewer, type EntityFileViewerItem } from "@/entities/entity";
import {
  formatFileSize,
  getMessengerFileUrl,
  isMessengerImageAttachment,
  type MessengerAttachment,
} from "@/entities/messenger";
import { cn } from "@/shared/lib/cn";

export function MessengerMessageAttachments({
  attachments,
  hasBody,
  flush = false,
  onOpenFile,
}: {
  attachments: readonly MessengerAttachment[];
  hasBody: boolean;
  /** Pull images to bubble edges when text sits above. */
  flush?: boolean;
  onOpenFile: (storagePath: string, fileName: string) => void;
}) {
  const [viewerId, setViewerId] = useState<string | null>(null);

  const images = useMemo(
    () =>
      attachments.filter((item) =>
        isMessengerImageAttachment(item.mimeType, item.extension),
      ),
    [attachments],
  );
  const files = useMemo(
    () =>
      attachments.filter(
        (item) => !isMessengerImageAttachment(item.mimeType, item.extension),
      ),
    [attachments],
  );

  const viewerFiles = useMemo<EntityFileViewerItem[]>(
    () =>
      images.map((item) => ({
        id: item.id,
        name: item.fileName,
        mimeType: item.mimeType,
        size: item.sizeBytes,
        resolveUrl: () => getMessengerFileUrl(item.storagePath),
      })),
    [images],
  );

  if (attachments.length === 0) return null;

  return (
    <div
      className={cn(
        images.length > 0 && hasBody && !flush && "mt-1.5",
        images.length > 0 && hasBody && flush && "mt-2",
        images.length === 0 && (hasBody ? "mt-1.5" : "mt-0.5"),
        flush && images.length > 0 && "-mx-3.5",
      )}
    >
      {images.length > 0 ? (
        <div
          className={cn(
            "grid gap-0.5 overflow-hidden",
            images.length === 1 ? "grid-cols-1" : "grid-cols-2",
            flush ? "rounded-none" : "rounded-xl",
          )}
        >
          {images.map((item) => (
            <MessengerImageAttachment
              key={item.storagePath}
              attachment={item}
              large={images.length === 1}
              onOpen={() => setViewerId(item.id)}
              onFallbackDownload={() =>
                onOpenFile(item.storagePath, item.fileName)
              }
            />
          ))}
        </div>
      ) : null}

      {files.length > 0 ? (
        <div
          className={cn(
            "space-y-1",
            images.length > 0 && "mt-1.5",
            flush && images.length > 0 && "px-3",
          )}
        >
          {files.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenFile(item.storagePath, item.fileName)}
              className="flex w-full items-center gap-2 rounded-md bg-background/70 px-2 py-1 text-left text-xs hover:bg-background"
            >
              <span className="min-w-0 flex-1 truncate">{item.fileName}</span>
              <span className="shrink-0 opacity-70">
                {formatFileSize(item.sizeBytes)}
              </span>
            </button>
          ))}
        </div>
      ) : null}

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

function MessengerImageAttachment({
  attachment,
  large,
  onOpen,
  onFallbackDownload,
}: {
  attachment: MessengerAttachment;
  large: boolean;
  onOpen: () => void;
  onFallbackDownload: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getMessengerFileUrl(attachment.storagePath)
      .then((signed) => {
        if (!cancelled) setUrl(signed);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.storagePath]);

  if (failed) {
    return (
      <button
        type="button"
        onClick={onFallbackDownload}
        className="flex w-full items-center gap-2 rounded-md bg-background/70 px-2 py-1 text-left text-xs hover:bg-background"
      >
        <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
        <span className="shrink-0 opacity-70">
          {formatFileSize(attachment.sizeBytes)}
        </span>
      </button>
    );
  }

  if (!url) {
    return (
      <div
        className={cn(
          "flex items-center justify-center bg-background/40 text-xs text-muted-foreground",
          large ? "min-h-40" : "aspect-square",
        )}
      >
        Загрузка…
      </div>
    );
  }

  return (
    <button
      type="button"
      title={attachment.fileName}
      onClick={onOpen}
      className={cn(
        "block overflow-hidden bg-black/[0.03] outline-none ring-offset-background transition-opacity hover:opacity-95 focus-visible:ring-2 focus-visible:ring-ring",
        !large && "aspect-square",
      )}
    >
      <img
        src={url}
        alt={attachment.fileName}
        loading="lazy"
        className={cn(
          "w-full",
          large
            ? "max-h-72 object-contain object-center"
            : "h-full object-cover",
        )}
        onError={() => setFailed(true)}
      />
    </button>
  );
}
