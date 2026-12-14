import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, Paperclip, Pencil, Reply, Send, X } from "lucide-react";
import { toast } from "sonner";
import {
  assertMessengerFileAllowed,
  editMessengerMessage,
  sendMessengerMessage,
  setMessengerDraft,
  useActiveMessengerChatId,
  useMessengerDraft,
  useMessengerMessages,
} from "@/entities/messenger";
import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/lib/cn";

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
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const replyMessage = draft.replyToId
    ? messages.find((item) => item.id === draft.replyToId)
    : null;
  // Only messages of the open chat can be edited: switching chats or deleting
  // the message silently returns the compose box to the draft.
  const editingMessage = editing
    ? messages.find((item) => item.id === editing.messageId)
    : undefined;
  const editingMessageId = editingMessage?.id;

  useEffect(() => {
    const el = textareaRef.current;
    if (!editingMessageId || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editingMessageId]);

  if (!chatId) return null;

  const text = editing && editingMessage ? editing.text : draft.text;

  function onPickFiles(list: FileList | null) {
    if (!list?.length) return;
    const next: File[] = [];
    for (const file of Array.from(list)) {
      try {
        assertMessengerFileAllowed(file);
        next.push(file);
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Не удалось загрузить файл",
        );
      }
    }
    setFiles((current) => [...current, ...next]);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function handleSend() {
    if (!chatId) return;
    const body = draft.text.trim();
    if (!body && files.length === 0) return;
    setBusy(true);
    try {
      await sendMessengerMessage({ chatId, body, files });
      setFiles([]);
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

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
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
          title="Ответ"
          text={replyMessage.body || "Вложение"}
          closeLabel="Отменить ответ"
          onClose={() => setMessengerDraft(chatId, { replyToId: null })}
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

      <div className="flex items-end gap-1.5">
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
          disabled={busy || Boolean(editingMessage)}
        >
          <Paperclip className="size-4" />
        </Button>
        <Textarea
          ref={textareaRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Сообщение…"
          rows={1}
          className={cn("min-h-8 max-h-28 flex-1 resize-none py-1.5 text-sm")}
          disabled={busy}
        />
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
            disabled={busy || (!text.trim() && files.length === 0)}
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
