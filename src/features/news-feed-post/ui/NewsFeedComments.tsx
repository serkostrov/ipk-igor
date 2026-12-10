import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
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
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import {
  isEmptyRichText,
  serializeRichTextValue,
} from "@/shared/lib/rich-text";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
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

  const [open, setOpen] = useState(alwaysOpen);
  const [draft, setDraft] = useState("");
  const [composerKey, setComposerKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const visible = alwaysOpen || open;

  async function handleSend() {
    const body = serializeRichTextValue(draft);
    if (!body) return;
    setDraft("");
    setComposerKey((key) => key + 1);
    setBusy(true);
    try {
      await createNewsFeedComment(postId, body);
      setOpen(true);
    } catch (error) {
      setDraft(body);
      setComposerKey((key) => key + 1);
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
        <div className="space-y-4">
          {comments.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border/80 px-4 py-8 text-center text-sm text-muted-foreground">
              Пока нет комментариев — напишите первый
            </p>
          ) : (
            <ul className="space-y-3">
              {comments.map((comment) => {
                const canModify =
                  isAdmin || (myId != null && comment.authorId === myId);
                const editing = editingId === comment.id;
                const name = resolveFeedAuthorName(entities, comment.authorId);
                return (
                  <li
                    key={comment.id}
                    className="rounded-xl border border-border/70 bg-muted/10 px-3.5 py-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{name}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {formatTimestampDisplay(comment.createdAt)}
                          {comment.editedAt ? " · изменено" : null}
                        </p>
                      </div>
                      {canModify ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          {myId != null && comment.authorId === myId ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              onClick={() => {
                                setEditingId(comment.id);
                                setEditBody(comment.body);
                              }}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-7 text-destructive"
                            onClick={() => setDeleteId(comment.id)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {editing ? (
                      <div className="mt-2 space-y-2">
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
                        className="mt-2 text-foreground"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="space-y-2 rounded-xl border border-border/80 bg-background p-3">
            <RichTextEditor
              key={composerKey}
              value={draft}
              onChange={setDraft}
              placeholder="Написать комментарий..."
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
