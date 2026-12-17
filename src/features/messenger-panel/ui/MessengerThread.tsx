import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowLeft,
  Copy,
  EllipsisVertical,
  ExternalLink,
  ImageIcon,
  LogOut,
  Pencil,
  Pin,
  Reply,
  Settings,
  Trash2,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { toast } from "sonner";
import { canEntity, useCurrentRole } from "@/entities/access";
import { getSystemUserNameByAuthId, useEntityConfig } from "@/entities/entity";
import {
  archiveMessengerChat,
  buildMessengerReplyDraftText,
  deleteMessengerMessage,
  downloadMessengerFileBlob,
  formatMessengerDayLabel,
  formatMessengerMessageTime,
  formatMessengerSystemBody,
  getMessengerCrmNavigateLabel,
  hideMessengerMessage,
  isMessengerImageAttachment,
  leaveMessengerChat,
  loadOlderMessengerMessages,
  messengerMessageDayKey,
  pinMessengerChat,
  pinMessengerMessage,
  renameMessengerChat,
  setMessengerDraft,
  setMessengerSoundEnabled,
  uploadMessengerAvatar,
  useActiveMessengerChatId,
  useMessengerChats,
  useMessengerDraft,
  useMessengerHasMore,
  useMessengerMembers,
  useMessengerMessages,
  useMessengerMessagesStatus,
  useMessengerSoundEnabled,
  type MessengerMessage,
} from "@/entities/messenger";
import { useSessionUser } from "@/entities/session";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { downloadBlobAsFile } from "@/shared/lib/download-file";
import { getPersonInitials } from "@/shared/lib/person";
import { pluralRu } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/cn";
import { RecordLink } from "@/shared/ui/app-location-link";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { MessengerBindDialog } from "./MessengerBindDialog";
import { MessengerCompose, type MessengerEditing } from "./MessengerCompose";
import { MessengerPollBlock } from "./MessengerPollBlock";
import { MessengerMessageAttachments } from "./MessengerMessageAttachments";
import { MessengerMessageBody } from "./MessengerMessageBody";
import {
  MessengerReactionChips,
  MessengerReactionPicker,
} from "./MessengerMessageReactions";
import { MessengerParticipantsDialog } from "./MessengerParticipantsDialog";
import { MessengerReadReceipts } from "./MessengerReadReceipts";

export function MessengerThread({
  onBack,
  onOpenRecord,
}: {
  onBack?: () => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const chatId = useActiveMessengerChatId();
  const chats = useMessengerChats();
  const messages = useMessengerMessages();
  const draft = useMessengerDraft();
  const hasMore = useMessengerHasMore();
  const members = useMessengerMembers();
  const status = useMessengerMessagesStatus();
  const soundEnabled = useMessengerSoundEnabled();
  const { entities } = useEntityConfig();
  const sessionUser = useSessionUser();
  const role = useCurrentRole();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const [participantsOpen, setParticipantsOpen] = useState(false);
  const [bindOpen, setBindOpen] = useState(false);
  const [editing, setEditing] = useState<MessengerEditing | null>(null);
  const [deleting, setDeleting] = useState<MessengerMessage | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<
    string | null
  >(null);
  const stickToBottomRef = useRef(true);
  const highlightTimeoutRef = useRef<number | null>(null);
  const prevChatIdRef = useRef<string | null>(null);
  const prevLastMessageIdRef = useRef<string | null>(null);
  const prevMessageCountRef = useRef(0);
  const prevScrollHeightRef = useRef(0);

  const activeChat = chats.find((item) => item.id === chatId) ?? null;
  const pinned = activeChat?.pinnedMessageId
    ? messages.find((item) => item.id === activeChat.pinnedMessageId)
    : null;

  const resolveName = (userId: string | null) =>
    userId
      ? (getSystemUserNameByAuthId(entities, userId) ?? userId.slice(0, 8))
      : "Система";

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    const chatChanged = prevChatIdRef.current !== chatId;
    if (chatChanged) {
      prevChatIdRef.current = chatId;
      stickToBottomRef.current = true;
      prevLastMessageIdRef.current = null;
      prevMessageCountRef.current = 0;
      prevScrollHeightRef.current = 0;
    }

    const lastMessage = messages[messages.length - 1];
    const lastId = lastMessage?.id ?? null;
    const prevLastId = prevLastMessageIdRef.current;
    const prevCount = prevMessageCountRef.current;
    const prevHeight = prevScrollHeightRef.current;
    const prepended =
      prevCount > 0 &&
      messages.length > prevCount &&
      lastId != null &&
      lastId === prevLastId;
    const appended =
      lastId != null && lastId !== prevLastId && messages.length > 0;
    const ownNewMessage =
      appended &&
      lastMessage != null &&
      lastMessage.authorId != null &&
      lastMessage.authorId === sessionUser?.id;

    if (prepended && prevHeight > 0) {
      el.scrollTop += el.scrollHeight - prevHeight;
    } else if (chatChanged || ownNewMessage || stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    }

    prevLastMessageIdRef.current = lastId;
    prevMessageCountRef.current = messages.length;
    prevScrollHeightRef.current = el.scrollHeight;
  }, [messages, chatId, sessionUser?.id, status, activeChat?.id]);

  useEffect(() => {
    const el = scrollerRef.current;
    const content = threadContentRef.current;
    if (!el || !content) return;

    const keepBottomIfStuck = () => {
      if (!stickToBottomRef.current) return;
      el.scrollTop = el.scrollHeight;
      prevScrollHeightRef.current = el.scrollHeight;
    };

    const resizeObserver = new ResizeObserver(keepBottomIfStuck);
    resizeObserver.observe(el);
    resizeObserver.observe(content);

    return () => resizeObserver.disconnect();
  }, [chatId, status, activeChat?.id, messages.length]);

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current != null) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  function scrollToMessage(messageId: string) {
    const el = document.getElementById(`messenger-msg-${messageId}`);
    if (!el) {
      toast.error("Сообщение ещё не загружено в ленту");
      return;
    }
    stickToBottomRef.current = false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMessageId(messageId);
    if (highlightTimeoutRef.current != null) {
      window.clearTimeout(highlightTimeoutRef.current);
    }
    highlightTimeoutRef.current = window.setTimeout(() => {
      setHighlightedMessageId((current) =>
        current === messageId ? null : current,
      );
      highlightTimeoutRef.current = null;
    }, 1600);
  }

  if (!chatId || !activeChat) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
        <p className="text-sm font-medium text-foreground">Выберите чат</p>
        <p className="text-sm text-muted-foreground">
          Переписка откроется в этой области
        </p>
      </div>
    );
  }

  const currentChat = activeChat;
  const currentChatId = currentChat.id;

  const title =
    currentChat.kind === "direct"
      ? resolveName(
          currentChat.memberIds.find((id) => id !== sessionUser?.id) ?? null,
        )
      : currentChat.title || currentChat.entityTitle || "Групповой чат";

  const crmEntity = currentChat.entityId
    ? entities.find((item) => item.id === currentChat.entityId)
    : null;
  const canOpenCrm =
    currentChat.entityId &&
    currentChat.recordId &&
    crmEntity &&
    canEntity(role, currentChat.entityId, "read");

  async function onOpenAttachment(storagePath: string, fileName?: string) {
    try {
      const blob = await downloadMessengerFileBlob(storagePath);
      downloadBlobAsFile(blob, fileName?.trim() || "file");
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось скачать файл",
      );
    }
  }

  async function runDelete(action: () => Promise<void>) {
    try {
      await action();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось удалить",
      );
      throw error;
    }
  }

  function startReply(message: MessengerMessage) {
    const previousReply = draft.replyToId
      ? messages.find((item) => item.id === draft.replyToId)
      : null;
    const previousAuthorName =
      previousReply?.authorId && previousReply.authorId !== sessionUser?.id
        ? resolveName(previousReply.authorId)
        : null;
    const authorName =
      message.authorId && message.authorId !== sessionUser?.id
        ? resolveName(message.authorId)
        : null;
    const text = authorName
      ? buildMessengerReplyDraftText(draft.text, authorName, previousAuthorName)
      : draft.text;
    setMessengerDraft(currentChatId, {
      replyToId: message.id,
      text,
    });
    setEditing(null);
  }

  function renderMessage(
    message: MessengerMessage,
    options: { showAuthor: boolean; groupStart: boolean },
  ) {
    if (message.kind === "system") {
      return (
        <div className="mx-auto max-w-[90%] px-2 py-1 text-center text-[11px] text-muted-foreground">
          {formatMessengerSystemBody(message.body, resolveName)}
        </div>
      );
    }

    const mine = message.authorId === sessionUser?.id;
    const authorName = resolveName(message.authorId);
    const showAuthor = options.showAuthor && currentChat.kind === "group";
    const bodyText = message.body.trim();
    const hasBody = Boolean(bodyText);
    const hasPoll = message.poll != null;
    const hasImages = message.attachments.some((item) =>
      isMessengerImageAttachment(item.mimeType, item.extension),
    );
    const imageOnly = hasImages && !hasBody && !hasPoll && !message.replyToId;
    const copyText =
      bodyText ||
      (message.poll?.question ? `Опрос: ${message.poll.question}` : "");
    const replyTarget = message.replyToId
      ? (messages.find((item) => item.id === message.replyToId) ?? null)
      : null;
    const replyAuthorLabel = replyTarget
      ? replyTarget.authorId === sessionUser?.id
        ? "Вы"
        : resolveName(replyTarget.authorId)
      : "Сообщение";
    const replyPreview = replyTarget
      ? messengerReplyPreviewText(replyTarget)
      : "Недоступно";
    const isHighlighted = highlightedMessageId === message.id;

    return (
      <div
        id={`messenger-msg-${message.id}`}
        className={cn(
          "group flex gap-2 px-3 transition-[background-color] duration-500",
          mine ? "flex-row-reverse" : "flex-row",
          options.groupStart ? "mt-3" : "mt-1",
          isHighlighted && "rounded-2xl bg-primary/8",
        )}
      >
        {!mine && currentChat.kind === "group" ? (
          showAuthor ? (
            <span
              className={cn(
                "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tracking-wide",
                messengerAvatarTone(message.authorId ?? authorName),
              )}
              title={authorName}
              aria-hidden
            >
              {getPersonInitials(authorName)}
            </span>
          ) : (
            <span className="size-8 shrink-0" aria-hidden />
          )
        ) : null}

        <div
          className={cn(
            "flex min-w-0 flex-col gap-1",
            hasImages || hasPoll
              ? "w-[min(78%,22rem)]"
              : "max-w-[min(72%,26rem)]",
            mine ? "items-end" : "items-start",
          )}
        >
          {!mine && showAuthor ? (
            <span className="truncate px-1 text-xs font-semibold text-foreground">
              {authorName}
            </span>
          ) : null}

          <div className="relative max-w-full">
            <div
              className={cn(
                "max-w-full rounded-2xl text-sm text-foreground transition-shadow duration-500",
                hasImages && "overflow-hidden",
                hasImages || hasPoll ? "w-full" : "w-fit min-w-[5.5rem]",
                mine
                  ? "bg-[color-mix(in_oklab,var(--primary)_8%,var(--background))]"
                  : "bg-muted/70",
                imageOnly ? "p-0" : "px-3.5 py-2",
                hasImages && !imageOnly && "pb-0",
                isHighlighted &&
                  "ring-2 ring-primary/30 ring-offset-1 ring-offset-background",
              )}
            >
              {message.replyToId ? (
                <button
                  type="button"
                  className={cn(
                    "mb-1 flex w-full min-w-0 items-stretch gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors",
                    mine
                      ? "bg-background/45 hover:bg-background/70"
                      : "bg-background/35 hover:bg-background/55",
                  )}
                  onClick={() => scrollToMessage(message.replyToId!)}
                  aria-label={`Перейти к сообщению: ${replyAuthorLabel}`}
                >
                  <span
                    className="w-0.5 shrink-0 rounded-full bg-primary"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[11px] font-semibold leading-tight text-primary">
                      {replyAuthorLabel}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">
                      {replyPreview}
                    </span>
                  </span>
                </button>
              ) : null}

              {hasBody ? (
                <MessengerMessageBody
                  text={message.body}
                  onOpenRecord={onOpenRecord}
                />
              ) : null}

              {message.poll ? (
                <div className={cn(hasBody && "mt-2")}>
                  <MessengerPollBlock poll={message.poll} />
                </div>
              ) : null}

              <MessengerMessageAttachments
                attachments={message.attachments}
                hasBody={hasBody || hasPoll}
                flush={!imageOnly && hasImages}
                onOpenFile={(storagePath, fileName) =>
                  void onOpenAttachment(storagePath, fileName)
                }
              />

              <div
                className={cn(
                  "flex items-center justify-end gap-1.5 text-[10px] leading-none text-muted-foreground",
                  imageOnly
                    ? "absolute right-2 bottom-2 rounded-md bg-background/90 px-1.5 py-1 shadow-sm backdrop-blur-sm"
                    : hasImages
                      ? "py-1.5"
                      : "mt-1.5",
                )}
              >
                {message.editedAt ? (
                  <span className="shrink-0">изм.</span>
                ) : null}
                <span className="shrink-0 tabular-nums">
                  {formatMessengerMessageTime(message.createdAt)}
                </span>
                {mine ? <MessengerReadReceipts messageId={message.id} /> : null}
              </div>
            </div>

            <div
              className={cn(
                "absolute top-0 z-20 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 has-focus-visible:opacity-100 has-data-popup-open:opacity-100",
                mine ? "right-full mr-1.5" : "left-full ml-1.5",
              )}
            >
              <MessengerReactionPicker
                messageId={message.id}
                align={mine ? "end" : "start"}
              />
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
                <DropdownMenuContent align={mine ? "end" : "start"}>
                  <DropdownMenuItem onClick={() => startReply(message)}>
                    <Reply className="size-3.5" />
                    Ответить
                  </DropdownMenuItem>
                  {copyText ? (
                    <DropdownMenuItem
                      onClick={() => {
                        void copyTextToClipboard(copyText).then(
                          () => toast.success("Скопировано"),
                          () => toast.error("Не удалось скопировать"),
                        );
                      }}
                    >
                      <Copy className="size-3.5" />
                      Копировать текст
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    onClick={() => {
                      void pinMessengerMessage(currentChatId, message.id).catch(
                        (error: unknown) =>
                          toast.error(
                            error instanceof Error
                              ? error.message
                              : "Не удалось закрепить",
                          ),
                      );
                    }}
                  >
                    <Pin className="size-3.5" />
                    Закрепить
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {mine && message.kind !== "poll" ? (
                    <DropdownMenuItem
                      onClick={() =>
                        setEditing({
                          messageId: message.id,
                          text: message.body,
                        })
                      }
                    >
                      <Pencil className="size-3.5" />
                      Редактировать
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => setDeleting(message)}
                  >
                    <Trash2 className="size-3.5" />
                    Удалить
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <MessengerReactionChips
            messageId={message.id}
            reactions={message.reactions ?? []}
            myUserId={sessionUser?.id ?? null}
            align={mine ? "end" : "start"}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-2.5">
        {onBack ? (
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="size-8 shrink-0 md:hidden"
            onClick={onBack}
            aria-label="К списку"
          >
            <ArrowLeft className="size-4" />
          </Button>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{title}</p>
          {currentChat.kind === "group" || currentChat.entityTitle ? (
            <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              {currentChat.kind === "group" ? (
                <button
                  type="button"
                  onClick={() => setParticipantsOpen(true)}
                  className="truncate rounded-sm text-left underline-offset-2 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {members.length}{" "}
                  {pluralRu(
                    members.length,
                    "участник",
                    "участника",
                    "участников",
                  )}
                </button>
              ) : null}
              {currentChat.entityTitle ? (
                <span className="min-w-0 truncate">
                  {currentChat.kind === "group" ? "· " : null}
                  {currentChat.entityTitle}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {canOpenCrm &&
        currentChat.entityId &&
        currentChat.recordId &&
        crmEntity ? (
          <RecordLink
            entityId={currentChat.entityId}
            recordId={currentChat.recordId}
            onNavigate={() =>
              onOpenRecord?.(currentChat.entityId!, currentChat.recordId!)
            }
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            <ExternalLink className="size-3.5" />
            {getMessengerCrmNavigateLabel(crmEntity)}
          </RecordLink>
        ) : null}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="size-8"
              />
            }
          >
            <Settings className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" searchable={false}>
            {currentChat.kind === "group" ? (
              <>
                <DropdownMenuItem onClick={() => setParticipantsOpen(true)}>
                  <Users className="size-3.5" />
                  Участники
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                void pinMessengerChat(currentChat.id, !currentChat.myIsPinned);
              }}
            >
              <Pin className="size-3.5" />
              {currentChat.myIsPinned ? "Открепить чат" : "Закрепить чат"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => setMessengerSoundEnabled(!soundEnabled)}
            >
              {soundEnabled ? (
                <VolumeX className="size-3.5" />
              ) : (
                <Volume2 className="size-3.5" />
              )}
              {soundEnabled ? "Выключить звук" : "Включить звук"}
            </DropdownMenuItem>
            {currentChat.kind === "group" && currentChat.myRole === "admin" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    const next = window.prompt(
                      "Название чата",
                      currentChat.title,
                    );
                    if (next == null) return;
                    void renameMessengerChat(currentChat.id, next).catch(
                      (error: unknown) =>
                        toast.error(
                          error instanceof Error
                            ? error.message
                            : "Не удалось переименовать",
                        ),
                    );
                  }}
                >
                  <Pencil className="size-3.5" />
                  Переименовать
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = "image/*";
                    input.onchange = () => {
                      const file = input.files?.[0];
                      if (!file) return;
                      void uploadMessengerAvatar(currentChat.id, file).catch(
                        (error: unknown) =>
                          toast.error(
                            error instanceof Error
                              ? error.message
                              : "Не удалось загрузить аватар",
                          ),
                      );
                    };
                    input.click();
                  }}
                >
                  <ImageIcon className="size-3.5" />
                  Аватар группы
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setBindOpen(true)}>
              <ExternalLink className="size-3.5" />
              Привязать к CRM
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                void archiveMessengerChat(
                  currentChat.id,
                  currentChat.status !== "archived",
                ).catch((error: unknown) =>
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Не удалось изменить архив",
                  ),
                );
              }}
            >
              <Archive className="size-3.5" />
              {currentChat.status === "archived" ? "Из архива" : "В архив"}
            </DropdownMenuItem>
            {currentChat.pinnedMessageId ? (
              <DropdownMenuItem
                onClick={() => {
                  void pinMessengerMessage(currentChatId, null);
                }}
              >
                <Pin className="size-3.5" />
                Открепить сообщение
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => {
                void leaveMessengerChat(currentChat.id).catch(
                  (error: unknown) =>
                    toast.error(
                      error instanceof Error
                        ? error.message
                        : "Не удалось выйти из чата",
                    ),
                );
              }}
            >
              <LogOut className="size-3.5" />
              Выйти из чата
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {pinned ? (
        <button
          type="button"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-left text-xs"
          onClick={() => scrollToMessage(pinned.id)}
        >
          <Pin className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            {messengerReplyPreviewText(pinned)}
          </span>
        </button>
      ) : null}

      <div
        ref={scrollerRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto py-2"
        onScroll={(event) => {
          const el = event.currentTarget;
          stickToBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 96;
          if (el.scrollTop < 40 && hasMore) {
            void loadOlderMessengerMessages();
          }
        }}
      >
        <div ref={threadContentRef} className="flex min-h-0 flex-1 flex-col">
          {status === "loading" && messages.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-3 py-10">
              <p className="text-sm text-muted-foreground">Загрузка…</p>
            </div>
          ) : messages.length === 0 ? (
            <div className="flex flex-1 items-center justify-center px-3 py-10">
              <p className="text-sm text-muted-foreground">
                Напишите первое сообщение
              </p>
            </div>
          ) : (
            messages.map((message, index) => {
              const day = messengerMessageDayKey(message.createdAt);
              const prev = index > 0 ? messages[index - 1] : undefined;
              const prevDay = prev
                ? messengerMessageDayKey(prev.createdAt)
                : null;
              const showDay = Boolean(day && day !== prevDay);
              const groupStart =
                message.kind !== "system" &&
                (showDay ||
                  !prev ||
                  prev.kind === "system" ||
                  prev.authorId !== message.authorId);
              return (
                <Fragment key={message.id}>
                  {showDay && day ? (
                    <div
                      className="mt-2 flex items-center gap-3 px-4 py-2 first:mt-0"
                      role="separator"
                      aria-label={formatMessengerDayLabel(day)}
                    >
                      <div className="h-px flex-1 bg-border" />
                      <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {formatMessengerDayLabel(day)}
                      </span>
                      <div className="h-px flex-1 bg-border" />
                    </div>
                  ) : null}
                  {renderMessage(message, {
                    showAuthor: groupStart,
                    groupStart,
                  })}
                </Fragment>
              );
            })
          )}
        </div>
      </div>

      <MessengerCompose editing={editing} onEditingChange={setEditing} />

      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(null);
          }}
          title="Удалить сообщение?"
          description={
            deleting.authorId === sessionUser?.id
              ? "Можно удалить только у себя или у всех участников чата."
              : "Сообщение пропадёт только у вас, у остальных участников оно останется."
          }
          confirmLabel="Удалить у меня"
          onConfirm={() => runDelete(() => hideMessengerMessage(deleting.id))}
          {...(deleting.authorId === sessionUser?.id
            ? {
                secondaryConfirmLabel: "Удалить у всех",
                onSecondaryConfirm: () =>
                  runDelete(() => deleteMessengerMessage(deleting.id)),
              }
            : {})}
        />
      ) : null}

      <MessengerParticipantsDialog
        open={participantsOpen}
        onOpenChange={setParticipantsOpen}
        chatId={currentChat.id}
        isAdmin={currentChat.myRole === "admin"}
        kind={currentChat.kind}
      />
      <MessengerBindDialog
        open={bindOpen}
        onOpenChange={setBindOpen}
        chatId={currentChat.id}
      />
    </div>
  );
}

const MESSENGER_AVATAR_TONES = [
  "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
  "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-200",
  "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200",
  "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950 dark:text-fuchsia-200",
] as const;

/** Stable soft color for a sender avatar so people are easier to tell apart. */
function messengerAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return MESSENGER_AVATAR_TONES[
    Math.abs(hash) % MESSENGER_AVATAR_TONES.length
  ]!;
}

function messengerReplyPreviewText(message: MessengerMessage): string {
  const body = message.body.trim();
  if (body) return body;
  if (message.poll?.question) return `Опрос: ${message.poll.question}`;
  if (message.attachments.length === 0) return "Сообщение";
  const images = message.attachments.filter((item) =>
    isMessengerImageAttachment(item.mimeType, item.extension),
  );
  if (images.length === message.attachments.length) {
    return images.length > 1 ? `Фото · ${images.length}` : "Фото";
  }
  const first = message.attachments[0];
  return first?.fileName?.trim() || "Вложение";
}
