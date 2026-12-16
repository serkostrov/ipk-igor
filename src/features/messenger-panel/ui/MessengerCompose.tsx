import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  BarChart3,
  Check,
  Paperclip,
  Pencil,
  Reply,
  Send,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  applyMentionInsertion,
  filterMentionableUsers,
  findActiveMentionQuery,
  getSystemUserNameByAuthId,
  useEntityConfig,
  type MentionableUser,
} from "@/entities/entity";
import {
  assertMessengerFileAllowed,
  editMessengerMessage,
  sendMessengerMessage,
  setMessengerDraft,
  useActiveMessengerChatId,
  useMessengerDraft,
  useMessengerMembers,
  useMessengerMessages,
} from "@/entities/messenger";
import { useSessionUser } from "@/entities/session";
import { getPersonInitials } from "@/shared/lib/person";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import {
  buildMessengerPollInput,
  emptyMessengerPollDraft,
  type MessengerPollDraft,
} from "../lib/messenger-poll-draft";
import { MessengerPollComposer } from "./MessengerPollComposer";

const GENERIC_PASTE_NAME = /^(image|blob|screenshot|untitled|paste)(\.\w+)?$/i;

function extensionFromMime(mimeType: string): string {
  const mime = mimeType.trim().toLowerCase();
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/gif") return "gif";
  if (mime === "image/webp") return "webp";
  if (mime.startsWith("image/")) {
    const subtype = mime.slice("image/".length).split("+")[0] ?? "";
    if (subtype && /^[a-z0-9]+$/i.test(subtype)) return subtype;
  }
  return "png";
}

function screenshotFileName(file: File): string {
  const stamp = new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19);
  return `screenshot-${stamp}.${extensionFromMime(file.type)}`;
}

/** Clipboard pastes often arrive as nameless / generic `image.png` blobs. */
function normalizePastedFile(file: File): File {
  const name = file.name.trim();
  const hasExt = /\.[a-z0-9]+$/i.test(name);
  if (name && hasExt && !GENERIC_PASTE_NAME.test(name)) return file;
  return new File([file], screenshotFileName(file), {
    type: file.type || "image/png",
    lastModified: file.lastModified,
  });
}

function filesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();

  const push = (file: File | null) => {
    if (!file) return;
    const key = `${file.name}:${file.size}:${file.type}:${file.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(normalizePastedFile(file));
  };

  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    push(item.getAsFile());
  }
  for (const file of Array.from(data.files ?? [])) {
    push(file);
  }
  return out;
}

/** Own message being edited in the compose box; the chat draft stays intact. */
export type MessengerEditing = {
  messageId: string;
  text: string;
};

export function MessengerCompose({
  editing,
  onEditingChange,
}: {
  editing: MessengerEditing | null;
  onEditingChange: (editing: MessengerEditing | null) => void;
}) {
  const chatId = useActiveMessengerChatId();
  const draft = useMessengerDraft();
  const messages = useMessengerMessages();
  const members = useMessengerMembers();
  const sessionUser = useSessionUser();
  const { entities } = useEntityConfig();
  const [files, setFiles] = useState<File[]>([]);
  const [pollDraft, setPollDraft] = useState<MessengerPollDraft | null>(null);
  const [composeChatId, setComposeChatId] = useState(chatId);
  const [busy, setBusy] = useState(false);
  const [mention, setMention] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  if (chatId !== composeChatId) {
    setComposeChatId(chatId);
    setFiles([]);
    setPollDraft(null);
    setMention(null);
  }

  const pollOpen = pollDraft != null;

  const replyMessage = draft.replyToId
    ? messages.find((item) => item.id === draft.replyToId)
    : null;
  const replyAuthorName = replyMessage?.authorId
    ? (getSystemUserNameByAuthId(entities, replyMessage.authorId) ?? null)
    : null;
  // Only messages of the open chat can be edited: switching chats or deleting
  // the message silently returns the compose box to the draft.
  const editingMessage = editing
    ? messages.find((item) => item.id === editing.messageId)
    : undefined;
  const editingMessageId = editingMessage?.id;

  const mentionUsers = useMemo(() => {
    const users: MentionableUser[] = [];
    for (const member of members) {
      if (member.userId === sessionUser?.id) continue;
      const name =
        getSystemUserNameByAuthId(entities, member.userId)?.trim() ?? "";
      if (!name) continue;
      users.push({
        id: member.userId,
        authUserId: member.userId,
        name,
      });
    }
    return users.sort(
      (a, b) =>
        b.name.length - a.name.length ||
        a.name.localeCompare(b.name, "ru", { sensitivity: "base" }),
    );
  }, [members, entities, sessionUser?.id]);

  const suggestions = useMemo(
    () =>
      mention
        ? filterMentionableUsers(mentionUsers, mention.query).slice(0, 8)
        : [],
    [mention, mentionUsers],
  );
  const mentionOpen = suggestions.length > 0;
  const highlightIndex =
    suggestions.length === 0 ? 0 : activeIndex % suggestions.length;

  useEffect(() => {
    const el = textareaRef.current;
    if (!editingMessageId || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editingMessageId]);

  const replyToId = draft.replyToId;
  useEffect(() => {
    if (!replyToId || editingMessageId) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const caret = el.value.length;
    el.setSelectionRange(caret, caret);
  }, [replyToId, editingMessageId]);

  if (!chatId) return null;

  const text = editing && editingMessage ? editing.text : draft.text;

  function syncMentionFromCaret(
    value: string,
    caret: number,
    options?: { resetIndex?: boolean },
  ) {
    const next = findActiveMentionQuery(value, caret);
    setMention(next);
    if (options?.resetIndex || next == null) setActiveIndex(0);
  }

  function addFiles(list: Iterable<File>) {
    if (pollOpen) {
      toast.error("К опросу нельзя прикреплять файлы");
      return;
    }
    const next: File[] = [];
    for (const file of list) {
      try {
        assertMessengerFileAllowed(file);
        next.push(file);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Не удалось загрузить файл",
        );
      }
    }
    if (next.length === 0) return;
    setFiles((current) => [...current, ...next]);
  }

  function openPollComposer() {
    if (editingMessage) return;
    if (files.length > 0) {
      toast.error("Уберите вложения, чтобы прикрепить опрос");
      return;
    }
    setPollDraft((current) => current ?? emptyMessengerPollDraft());
  }

  function onPickFiles(list: FileList | null) {
    if (!list?.length) return;
    addFiles(Array.from(list));
    if (fileRef.current) fileRef.current.value = "";
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (editingMessage || busy) return;
    const pasted = filesFromClipboard(event.clipboardData);
    if (pasted.length === 0) return;
    // Keep text paste when the clipboard has no files; otherwise attach.
    event.preventDefault();
    addFiles(pasted);
  }

  async function handleSend() {
    if (!chatId) return;
    const body = draft.text.trim();
    let poll = null;
    if (pollDraft) {
      try {
        poll = buildMessengerPollInput(pollDraft);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Проверьте настройки опроса",
        );
        return;
      }
    }
    if (!body && files.length === 0 && !poll) return;
    setBusy(true);
    try {
      await sendMessengerMessage({ chatId, body, files, poll });
      setFiles([]);
      setPollDraft(null);
      setMention(null);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось отправить сообщение. Попробуйте еще раз.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit() {
    if (!editing || !editingMessage) return;
    const body = editing.text.trim();
    if (!body) return;
    if (body === editingMessage.body) {
      onEditingChange(null);
      return;
    }
    setBusy(true);
    try {
      await editMessengerMessage(editing.messageId, body);
      onEditingChange(null);
      setMention(null);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось изменить сообщение",
      );
    } finally {
      setBusy(false);
    }
  }

  function setText(value: string) {
    if (!chatId) return;
    if (editing && editingMessage) {
      onEditingChange({ ...editing, text: value });
    } else {
      setMessengerDraft(chatId, { text: value });
    }
  }

  function pickMention(user: MentionableUser) {
    const el = textareaRef.current;
    if (!el || !mention) return;
    const caret = el.selectionStart ?? text.length;
    const next = applyMentionInsertion(text, caret, mention.start, user.name);
    setText(next.text);
    setMention(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (mentionOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % suggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex(
          (index) => (index - 1 + suggestions.length) % suggestions.length,
        );
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const selected = suggestions[highlightIndex];
        if (selected) {
          event.preventDefault();
          pickMention(selected);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }

    if (event.key === "Escape" && editingMessage) {
      event.preventDefault();
      onEditingChange(null);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void (editingMessage ? handleSaveEdit() : handleSend());
    }
  }

  return (
    <div className="shrink-0 border-t border-border bg-background px-3 py-2.5">
      {editingMessage ? (
        <ComposeBanner
          icon={<Pencil className="size-3.5" />}
          title="Редактирование"
          text={editingMessage.body}
          closeLabel="Отменить редактирование"
          onClose={() => onEditingChange(null)}
        />
      ) : replyMessage ? (
        <ComposeBanner
          icon={<Reply className="size-3.5" />}
          title={replyAuthorName ? `Ответ · ${replyAuthorName}` : "Ответ"}
          text={
            replyMessage.body.trim() ||
            (replyMessage.poll?.question
              ? `Опрос: ${replyMessage.poll.question}`
              : "Вложение")
          }
          closeLabel="Отменить ответ"
          onClose={() => setMessengerDraft(chatId, { replyToId: null })}
        />
      ) : null}

      {!editingMessage && pollDraft ? (
        <MessengerPollComposer
          value={pollDraft}
          disabled={busy}
          onChange={setPollDraft}
          onClose={() => setPollDraft(null)}
        />
      ) : null}

      {!editingMessage && files.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-1">
          {files.map((file) => (
            <span
              key={`${file.name}-${file.size}`}
              className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-[11px]"
            >
              <span className="truncate">{file.name}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setFiles((current) => current.filter((item) => item !== file))
                }
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <div className="relative flex items-end gap-1.5">
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          multiple
          onChange={(event) => onPickFiles(event.target.files)}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-8 shrink-0"
          onClick={() => fileRef.current?.click()}
          aria-label="Прикрепить файл"
          disabled={busy || Boolean(editingMessage) || pollOpen}
        >
          <Paperclip className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className={cn(
            "size-8 shrink-0",
            pollOpen && "bg-primary/10 text-primary",
          )}
          onClick={openPollComposer}
          aria-label="Прикрепить опрос"
          aria-pressed={pollOpen}
          disabled={busy || Boolean(editingMessage)}
        >
          <BarChart3 className="size-4" />
        </Button>
        <div className="relative min-w-0 flex-1">
          {mentionOpen ? (
            <ul
              role="listbox"
              aria-label="Упомянуть участника"
              className="absolute bottom-full left-0 z-50 mb-1.5 max-h-56 w-full min-w-[14rem] overflow-auto rounded-xl border border-border bg-popover p-1 shadow-md"
            >
              {suggestions.map((user, index) => (
                <li key={user.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={index === highlightIndex}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition-colors",
                      index === highlightIndex
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-muted/60",
                    )}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      pickMention(user);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    <span
                      aria-hidden
                      className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary"
                    >
                      {getPersonInitials(user.name)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {user.name}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <Textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => {
              const value = event.target.value;
              setText(value);
              syncMentionFromCaret(value, event.target.selectionStart ?? 0, {
                resetIndex: true,
              });
            }}
            onClick={(event) => {
              syncMentionFromCaret(
                event.currentTarget.value,
                event.currentTarget.selectionStart ?? 0,
              );
            }}
            onKeyUp={(event) => {
              if (
                event.key === "ArrowLeft" ||
                event.key === "ArrowRight" ||
                event.key === "Home" ||
                event.key === "End"
              ) {
                syncMentionFromCaret(
                  event.currentTarget.value,
                  event.currentTarget.selectionStart ?? 0,
                );
              }
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder="Сообщение…"
            rows={1}
            className={cn("min-h-8 max-h-28 w-full resize-none py-1.5 text-sm")}
            disabled={busy}
          />
        </div>
        {editingMessage ? (
          <Button
            type="button"
            size="icon-sm"
            className="size-8 shrink-0"
            onClick={() => void handleSaveEdit()}
            disabled={busy || !text.trim()}
            aria-label="Сохранить"
          >
            <Check className="size-4" />
          </Button>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            className="size-8 shrink-0"
            onClick={() => void handleSend()}
            disabled={busy || (!text.trim() && files.length === 0 && !pollOpen)}
            aria-label="Отправить"
          >
            <Send className="size-4" />
          </Button>
        )}
      </div>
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
    <div className="mb-2 flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-xs">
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
