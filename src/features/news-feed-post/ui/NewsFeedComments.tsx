import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, EllipsisVertical, Pencil, Reply, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useIsAdmin } from "@/entities/access";
import {
  createNewsFeedComment,
  removeNewsFeedComment,
  resolveFeedAuthorName,
  saveNewsFeedComment,
  type FeedComment,
} from "@/entities/news-feed";
import { useEntityConfig } from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import { addCalendarDays, todayIsoDate } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import {
  formatDateDisplay,
  getLocalTimestampParts,
} from "@/shared/lib/format-date";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { getPersonInitials } from "@/shared/lib/person";
import {
  isEmptyRichText,
  richTextToPlainText,
  serializeRichTextValue,
} from "@/shared/lib/rich-text";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { RichTextContent } from "@/shared/ui/rich-text-content";
import { RichTextEditor } from "@/shared/ui/rich-text-editor";

export function NewsFeedComments({
  postId,
  comments,
  commentCount,
  variant = "card",
}: {
  postId: string;
  comments: FeedComment[];
  commentCount: number;
  /** On the post page comments stay open and use a fuller layout. */
  variant?: "card" | "page";
}) {
  const { entities } = useEntityConfig();
  const sessionUser = useSessionUser();
  const isAdmin = useIsAdmin();
  const myId = sessionUser?.id ?? null;
  const alwaysOpen = variant === "page";
  const composerRef = useRef<HTMLDivElement | null>(null);

  const [open, setOpen] = useState(alwaysOpen);
  const [draft, setDraft] = useState("");
  const [composerKey, setComposerKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const visible = alwaysOpen || open;

  const commentsById = new Map(comments.map((item) => [item.id, item]));
  const replyTarget = replyToId ? (commentsById.get(replyToId) ?? null) : null;

  useEffect(() => {
    if (!highlightedId) return;
    const timer = window.setTimeout(() => setHighlightedId(null), 1600);
    return () => window.clearTimeout(timer);
  }, [highlightedId]);

  function resolveName(authorId: string) {
    return resolveFeedAuthorName(entities, authorId);
  }

  function replyAuthorLabel(comment: FeedComment) {
    return comment.authorId === myId ? "Вы" : resolveName(comment.authorId);
  }

  function startReply(comment: FeedComment) {
    setReplyToId(comment.id);
    setEditingId(null);
    setEditBody("");
    setOpen(true);
    window.requestAnimationFrame(() => {
      composerRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    });
  }

  function clearReply() {
    setReplyToId(null);
  }

  function scrollToComment(commentId: string) {
    const node = document.getElementById(`feed-comment-${commentId}`);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedId(commentId);
  }

  async function handleSend() {
    const body = serializeRichTextValue(draft);
    if (!body) return;
    const pendingReplyToId = replyToId;
    setDraft("");
    setComposerKey((key) => key + 1);
    setReplyToId(null);
    setBusy(true);
    try {
      await createNewsFeedComment(postId, body, pendingReplyToId);
      setOpen(true);
    } catch (error) {
      setDraft(body);
      setComposerKey((key) => key + 1);
      setReplyToId(pendingReplyToId);
      toast.error(
        error instanceof Error ? error.message : "Не удалось отправить",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit() {
    if (!editingId) return;
    const body = serializeRichTextValue(editBody);
    if (!body) return;
    setBusy(true);
    try {
      await saveNewsFeedComment(editingId, body);
      setEditingId(null);
      setEditBody("");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось сохранить",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {alwaysOpen ? (
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight">
            Комментарии
          </h2>
          <span className="text-xs text-muted-foreground">{commentCount}</span>
        </div>
      ) : (
        <button
          type="button"
          className="inline-flex items-center rounded-full bg-muted/60 px-3 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={() => setOpen((value) => !value)}
        >
          Комментарии · {commentCount}
        </button>
      )}

      {visible ? (
        <div className="space-y-3">
          {comments.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground">
              Пока нет комментариев — напишите первый
            </p>
          ) : (
            <div className="space-y-0">
              {comments.map((comment, index) => {
                const day = commentDayKey(comment.createdAt);
                const previousDay =
                  index > 0
                    ? commentDayKey(comments[index - 1]!.createdAt)
                    : null;
                const showDay = day != null && day !== previousDay;
                const mine = comment.authorId === myId;
                const canModify =
                  isAdmin || (myId != null && comment.authorId === myId);
                const editing = editingId === comment.id;
                const name = resolveName(comment.authorId);
                const previous = index > 0 ? comments[index - 1]! : null;
                const groupStart =
                  !previous ||
                  previous.authorId !== comment.authorId ||
                  commentDayKey(previous.createdAt) !== day;
                const replyParent = comment.replyToId
                  ? (commentsById.get(comment.replyToId) ?? null)
                  : null;
                const plainBody = richTextToPlainText(comment.body).trim();

                return (
                  <Fragment key={comment.id}>
                    {showDay && day ? (
                      <div
                        className="mt-3 flex items-center gap-3 px-1 py-2 first:mt-0"
                        role="separator"
                        aria-label={formatCommentDayLabel(day)}
                      >
                        <div className="h-px flex-1 bg-border" />
                        <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {formatCommentDayLabel(day)}
                        </span>
                        <div className="h-px flex-1 bg-border" />
                      </div>
                    ) : null}

                    <div
                      id={`feed-comment-${comment.id}`}
                      className={cn(
                        "group flex gap-2 px-1 transition-[background-color] duration-500",
                        mine ? "flex-row-reverse" : "flex-row",
                        groupStart ? "mt-3" : "mt-1",
                        highlightedId === comment.id &&
                          "rounded-2xl bg-primary/8",
                      )}
                    >
                      {!mine ? (
                        groupStart ? (
                          <span
                            className={cn(
                              "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold tracking-wide text-muted-foreground",
                            )}
                            title={name}
                            aria-hidden
                          >
                            {getPersonInitials(name)}
                          </span>
                        ) : (
                          <span className="size-8 shrink-0" aria-hidden />
                        )
                      ) : null}

                      <div
                        className={cn(
                          "flex min-w-0 flex-col gap-1",
                          "max-w-[min(88%,28rem)]",
                          mine ? "items-end" : "items-start",
                        )}
                      >
                        {!mine && groupStart ? (
                          <span className="truncate px-1 text-xs font-semibold text-foreground">
                            {name}
                          </span>
                        ) : null}

                        <div className="relative max-w-full">
                          <div
                            className={cn(
                              "max-w-full rounded-2xl px-3.5 py-2 text-sm text-foreground transition-shadow duration-500",
                              "w-fit min-w-[5.5rem]",
                              mine
                                ? "bg-[color-mix(in_oklab,var(--primary)_8%,var(--background))]"
                                : "bg-muted/70",
                              highlightedId === comment.id &&
                                "ring-2 ring-primary/30 ring-offset-1 ring-offset-background",
                            )}
                          >
                            {comment.replyToId ? (
                              <button
                                type="button"
                                className={cn(
                                  "mb-1 flex w-full min-w-0 items-stretch gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors",
                                  mine
                                    ? "bg-background/45 hover:bg-background/70"
                                    : "bg-background/35 hover:bg-background/55",
                                )}
                                onClick={() =>
                                  scrollToComment(comment.replyToId!)
                                }
                                aria-label={`Перейти к комментарию: ${
                                  replyParent
                                    ? replyAuthorLabel(replyParent)
                                    : "Комментарий"
                                }`}
                              >
                                <span
                                  className="w-0.5 shrink-0 rounded-full bg-primary"
                                  aria-hidden
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-[11px] font-semibold leading-tight text-primary">
                                    {replyParent
                                      ? replyAuthorLabel(replyParent)
                                      : "Комментарий"}
                                  </span>
                                  <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">
                                    {replyParent
                                      ? commentPreviewText(replyParent)
                                      : "Недоступно"}
                                  </span>
                                </span>
                              </button>
                            ) : null}

                            {editing ? (
                              <div className="space-y-2">
                                <RichTextEditor
                                  value={editBody}
                                  onChange={setEditBody}
                                  editorClassName="min-h-16"
                                  submitHint
                                  onKeyDown={(event) => {
                                    if (
                                      event.key === "Enter" &&
                                      (event.metaKey || event.ctrlKey)
                                    ) {
                                      event.preventDefault();
                                      void handleSaveEdit();
                                    }
                                  }}
                                />
                                <div className="flex gap-2">
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy || isEmptyRichText(editBody)}
                                    onClick={() => void handleSaveEdit()}
                                  >
                                    Сохранить
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setEditingId(null);
                                      setEditBody("");
                                    }}
                                  >
                                    Отмена
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <RichTextContent
                                value={comment.body}
                                className="text-foreground"
                              />
                            )}

                            {!editing ? (
                              <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[10px] leading-none text-muted-foreground">
                                {comment.editedAt ? (
                                  <span className="shrink-0">изм.</span>
                                ) : null}
                                <span className="shrink-0 tabular-nums">
                                  {formatCommentTime(comment.createdAt)}
                                </span>
                              </div>
                            ) : null}
                          </div>

                          {!editing ? (
                            <div
                              className={cn(
                                "absolute top-0 z-20 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100",
                                mine ? "right-full mr-1.5" : "left-full ml-1.5",
                              )}
                            >
                              <DropdownMenu>
                                <DropdownMenuTrigger
                                  render={
                                    <Button
                                      type="button"
                                      size="icon-sm"
                                      variant="secondary"
                                      className="size-7 rounded-full border border-border/70 bg-background shadow-sm"
                                    />
                                  }
                                >
                                  <EllipsisVertical className="size-3.5" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent
                                  align={mine ? "end" : "start"}
                                  searchable={false}
                                >
                                  <DropdownMenuItem
                                    onClick={() => startReply(comment)}
                                  >
                                    <Reply className="size-3.5" />
                                    Ответить
                                  </DropdownMenuItem>
                                  {plainBody ? (
                                    <DropdownMenuItem
                                      onClick={() => {
                                        void copyTextToClipboard(
                                          plainBody,
                                        ).then(
                                          () => toast.success("Скопировано"),
                                          () =>
                                            toast.error(
                                              "Не удалось скопировать",
                                            ),
                                        );
                                      }}
                                    >
                                      <Copy className="size-3.5" />
                                      Копировать текст
                                    </DropdownMenuItem>
                                  ) : null}
                                  {canModify ? (
                                    <>
                                      <DropdownMenuSeparator />
                                      {myId != null &&
                                      comment.authorId === myId ? (
                                        <DropdownMenuItem
                                          onClick={() => {
                                            setEditingId(comment.id);
                                            setEditBody(comment.body);
                                            clearReply();
                                          }}
                                        >
                                          <Pencil className="size-3.5" />
                                          Редактировать
                                        </DropdownMenuItem>
                                      ) : null}
                                      <DropdownMenuItem
                                        variant="destructive"
                                        onClick={() => setDeleteId(comment.id)}
                                      >
                                        <Trash2 className="size-3.5" />
                                        Удалить
                                      </DropdownMenuItem>
                                    </>
                                  ) : null}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </Fragment>
                );
              })}
            </div>
          )}

          <div
            ref={composerRef}
            className="space-y-2 rounded-xl border border-border/80 bg-background p-3"
          >
            {replyTarget ? (
              <ComposeBanner
                icon={<Reply className="size-3.5" />}
                title={`Ответ · ${replyAuthorLabel(replyTarget)}`}
                text={commentPreviewText(replyTarget)}
                closeLabel="Отменить ответ"
                onClose={clearReply}
              />
            ) : null}
            <RichTextEditor
              key={composerKey}
              value={draft}
              onChange={setDraft}
              placeholder={
                replyTarget ? "Написать ответ..." : "Написать комментарий..."
              }
              editorClassName="min-h-16"
              submitHint
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void handleSend();
                }
              }}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={busy || isEmptyRichText(draft)}
                onClick={() => void handleSend()}
              >
                Отправить
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={deleteId != null}
        onOpenChange={(next) => {
          if (!next) setDeleteId(null);
        }}
        title="Удалить комментарий?"
        description="Комментарий будет удалён и больше не отобразится в ленте."
        confirmLabel="Удалить"
        onConfirm={async () => {
          if (!deleteId) return;
          try {
            await removeNewsFeedComment(postId, deleteId);
            if (replyToId === deleteId) clearReply();
            setDeleteId(null);
          } catch (error) {
            toast.error(
              error instanceof Error ? error.message : "Не удалось удалить",
            );
            throw error;
          }
        }}
      />
    </div>
  );
}

function ComposeBanner({
  icon,
  title,
  text,
  closeLabel,
  onClose,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  closeLabel: string;
  onClose: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-xs">
      <span className="shrink-0 text-primary">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="font-medium text-primary">{title}</p>
        <p className="truncate text-foreground">{text}</p>
      </div>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="size-6"
        onClick={onClose}
        aria-label={closeLabel}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

function commentPreviewText(comment: FeedComment): string {
  const plain = richTextToPlainText(comment.body).trim();
  return plain || "Комментарий";
}

function commentDayKey(createdAt: string): string | null {
  return getLocalTimestampParts(createdAt)?.date ?? null;
}

function formatCommentDayLabel(dayIso: string): string {
  const today = todayIsoDate();
  if (dayIso === today) return "Сегодня";
  if (dayIso === addCalendarDays(today, -1)) return "Вчера";
  return formatDateDisplay(dayIso);
}

function formatCommentTime(createdAt: string): string {
  return getLocalTimestampParts(createdAt)?.time ?? createdAt;
}
