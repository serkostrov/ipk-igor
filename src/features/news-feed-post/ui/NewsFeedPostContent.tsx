import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Download, ExternalLink, FileText } from "lucide-react";
import { toast } from "sonner";
import {
  EntityFileViewer,
  ensureEntityRecords,
  findLegalEntitiesEntity,
  useEntityConfig,
  type EntityFileViewerItem,
} from "@/entities/entity";
import {
  downloadFeedFileBlob,
  formatFeedFileSize,
  getFeedFileUrl,
  isFeedImageAttachment,
  isFeedVideoAttachment,
  resolveCityLabel,
  resolveLegalEntityLabel,
  type FeedAttachment,
  type FeedPost,
  useNewsFeedIsAdminViewer,
} from "@/entities/news-feed";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { downloadBlobAsFile } from "@/shared/lib/download-file";
import { RichTextContent } from "@/shared/ui/rich-text-content";
import { NewsFeedPollBlock } from "./NewsFeedPollBlock";

function FeedVideoAttachment({
  attachment,
  large,
}: {
  attachment: FeedAttachment;
  large?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void getFeedFileUrl(attachment.storagePath)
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

  function download() {
    if (downloading) return;
    setDownloading(true);
    void downloadFeedFileBlob(attachment.storagePath)
      .then((blob) => {
        downloadBlobAsFile(blob, attachment.fileName || "video");
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error ? error.message : "Не удалось скачать видео",
        );
      })
      .finally(() => setDownloading(false));
  }

  return (
    <div className="pointer-events-auto overflow-hidden rounded-xl border border-border/80 bg-muted/15">
      {failed ? (
        <div className="space-y-2 px-3 py-6 text-center">
          <p className="text-sm text-muted-foreground">
            Браузер не может воспроизвести это видео. Скачайте файл, чтобы
            открыть его.
          </p>
        </div>
      ) : url ? (
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          className={
            large ? "max-h-[36rem] w-full bg-black" : "max-h-80 w-full bg-black"
          }
          onError={() => setFailed(true)}
        >
          Ваш браузер не поддерживает воспроизведение видео.
        </video>
      ) : (
        <div className="px-3 py-10 text-center text-sm text-muted-foreground">
          Загрузка…
        </div>
      )}
      <div className="flex items-center gap-2 border-t border-border/70 px-3 py-2">
        <span className="min-w-0 flex-1 truncate text-sm">
          {attachment.fileName}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {formatFeedFileSize(attachment.sizeBytes)}
        </span>
        <button
          type="button"
          disabled={downloading}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
          aria-label={`Скачать ${attachment.fileName}`}
          onClick={download}
        >
          <Download className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

function FeedAttachmentThumb({
  attachment,
  large,
  onOpenImage,
}: {
  attachment: FeedAttachment;
  large?: boolean;
  onOpenImage?: (id: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const isImage = isFeedImageAttachment(
    attachment.mimeType,
    attachment.extension,
  );

  useEffect(() => {
    if (!isImage) return;
    let cancelled = false;
    void getFeedFileUrl(attachment.storagePath)
      .then((signed) => {
        if (!cancelled) setUrl(signed);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.storagePath, isImage]);

  if (isImage && url) {
    return (
      <button
        type="button"
        onClick={() => onOpenImage?.(attachment.id)}
        className="block w-full overflow-hidden rounded-xl border border-border/80 bg-muted/20 text-left outline-none transition-opacity hover:opacity-95 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <img
          src={url}
          alt={attachment.fileName}
          className={
            large
              ? "max-h-[28rem] w-full object-cover"
              : "max-h-80 w-full object-cover"
          }
        />
      </button>
    );
  }

  if (isImage) {
    return (
      <div className="rounded-xl border border-border/80 bg-muted/20 px-3 py-8 text-center text-sm text-muted-foreground">
        Загрузка…
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={downloading}
      className="flex w-full items-center gap-2 rounded-xl border border-border/80 bg-muted/10 px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted/30 disabled:opacity-60"
      onClick={() => {
        if (downloading) return;
        setDownloading(true);
        void downloadFeedFileBlob(attachment.storagePath)
          .then((blob) => {
            downloadBlobAsFile(blob, attachment.fileName || "file");
          })
          .catch((error: unknown) => {
            toast.error(
              error instanceof Error
                ? error.message
                : "Не удалось скачать файл",
            );
          })
          .finally(() => setDownloading(false));
      }}
    >
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {formatFeedFileSize(attachment.sizeBytes)}
      </span>
    </button>
  );
}

export function NewsFeedPostContent({
  post,
  titleAs = "h2",
  largeMedia = false,
  meta,
}: {
  post: FeedPost;
  titleAs?: "h1" | "h2";
  largeMedia?: boolean;
  /** Author / date block aligned to the right of the title. */
  meta?: ReactNode;
}) {
  const { entities } = useEntityConfig();
  const isAdminViewer = useNewsFeedIsAdminViewer();
  const legalEntitiesEntity = useMemo(
    () => findLegalEntitiesEntity(entities),
    [entities],
  );
  const catalogsReady = useAsyncValue(async () => {
    if (!isAdminViewer) return true;
    const ids = [legalEntitiesEntity?.id].filter((id): id is string =>
      Boolean(id),
    );
    await Promise.all(ids.map((id) => ensureEntityRecords(id)));
    return true;
  }, [isAdminViewer, legalEntitiesEntity?.id]);
  void catalogsReady;

  const externalLinks = post.links.filter((link) => link.kind === "external");
  const formLinks = post.links.filter((link) => link.kind === "google_form");
  const imageAttachments = post.attachments.filter((item) =>
    isFeedImageAttachment(item.mimeType, item.extension),
  );
  const videoAttachments = post.attachments.filter((item) =>
    isFeedVideoAttachment(item.mimeType, item.extension),
  );
  const fileAttachments = post.attachments.filter(
    (item) =>
      !isFeedImageAttachment(item.mimeType, item.extension) &&
      !isFeedVideoAttachment(item.mimeType, item.extension),
  );
  const [viewerId, setViewerId] = useState<string | null>(null);
  const viewerFiles = useMemo<EntityFileViewerItem[]>(
    () =>
      imageAttachments.map((item) => ({
        id: item.id,
        name: item.fileName,
        mimeType: item.mimeType,
        size: item.sizeBytes,
        resolveUrl: () => getFeedFileUrl(item.storagePath),
      })),
    [imageAttachments],
  );

  const TitleTag = titleAs;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-4">
          <TitleTag
            className={
              titleAs === "h1"
                ? "min-w-0 flex-1 text-2xl font-semibold tracking-tight text-foreground md:text-3xl"
                : "min-w-0 flex-1 text-xl font-semibold tracking-tight text-foreground"
            }
          >
            {post.title}
          </TitleTag>
          {meta ? <div className="shrink-0 text-right">{meta}</div> : null}
        </div>
        <RichTextContent
          value={post.body}
          className="text-foreground/90 md:text-[15px]"
        />
      </div>

      {isAdminViewer ? (
        <div className="flex flex-wrap gap-1.5">
          {post.targetsAll ? (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground">
              Все юрлица
            </span>
          ) : (
            post.legalEntityIds.map((id) => (
              <span
                key={`le-${id}`}
                className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground"
              >
                {resolveLegalEntityLabel(
                  entities,
                  id,
                  legalEntitiesEntity?.id ?? null,
                )}
              </span>
            ))
          )}
          {post.targetsAllCities ? (
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground">
              Все города
            </span>
          ) : (
            post.cityIds.map((id) => (
              <span
                key={`city-${id}`}
                className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] text-muted-foreground"
              >
                {resolveCityLabel(entities, id)}
              </span>
            ))
          )}
        </div>
      ) : null}

      {imageAttachments.length > 0 ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {imageAttachments.map((item) => (
            <FeedAttachmentThumb
              key={item.id}
              attachment={item}
              large={largeMedia}
              onOpenImage={setViewerId}
            />
          ))}
        </div>
      ) : null}

      {videoAttachments.length > 0 ? (
        <div className="space-y-2">
          {videoAttachments.map((item) => (
            <FeedVideoAttachment
              key={item.id}
              attachment={item}
              large={largeMedia}
            />
          ))}
        </div>
      ) : null}

      {fileAttachments.length > 0 ? (
        <div className="space-y-1.5">
          {fileAttachments.map((item) => (
            <FeedAttachmentThumb key={item.id} attachment={item} />
          ))}
        </div>
      ) : null}

      {externalLinks.length > 0 ? (
        <div className="space-y-1.5">
          {externalLinks.map((link) => (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 rounded-xl border border-border/80 bg-muted/10 px-3 py-2.5 text-sm text-primary transition-colors hover:bg-muted/30"
            >
              <ExternalLink className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {link.title.trim() || link.url}
              </span>
            </a>
          ))}
        </div>
      ) : null}

      {formLinks.length > 0 ? (
        <div className="space-y-2">
          {formLinks.map((link) => (
            <div
              key={link.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/15 px-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">Google Form</p>
                <p className="truncate text-sm font-medium">
                  {link.title.trim() || "Форма"}
                </p>
              </div>
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center rounded-md border border-border bg-background px-2.5 text-sm shadow-xs hover:bg-muted"
              >
                Перейти к заполнению
              </a>
            </div>
          ))}
        </div>
      ) : null}

      {post.poll ? (
        <NewsFeedPollBlock
          postId={post.id}
          poll={post.poll}
          showAudience={post.canManage || isAdminViewer}
          canManage={post.canManage || isAdminViewer}
        />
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
