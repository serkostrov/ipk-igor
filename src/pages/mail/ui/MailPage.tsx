import { useCallback, useEffect, useRef, useState } from "react";
import { PenLine, PlugZap, RefreshCw, Trash2, Unplug } from "lucide-react";
import { toast } from "sonner";
import {
  deleteMailThread,
  deleteMailThreads,
  disconnectMailAccount,
  markMailRead,
  syncMailAccount,
  useMailAccounts,
  useMailThread,
  useMailThreads,
  type MailFolder,
  type MailMessage,
  type MailThread,
} from "@/entities/mail";
import { ConnectMailDialog } from "@/features/connect-mail";
import { MailComposeDialog } from "@/features/mail-compose";
import { MailCrmLinks } from "@/features/mail-crm-bind";
import { MailThreadList, MailThreadView } from "@/features/mail-inbox";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { cn } from "@/shared/lib/cn";

/** Интервал фонового IMAP-sync на открытой странице. */
const MAIL_AUTO_SYNC_MS = 60 * 1000;

function mailStatusError(text: string | null): string | null {
  if (!text) return null;
  if (/connection not available|Unexpected close/i.test(text)) {
    return "Почтовый сервер оборвал соединение. Нажмите «Обновить»";
  }
  return text;
}

function isSoftSyncError(text: string): boolean {
  return /connection not available|Unexpected close|WorkerRequestCancelled|cancelled by supervisor/i.test(
    text,
  );
}

export function MailPage({
  onOpenRecord,
}: {
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const { accounts, status, error, reload } = useMailAccounts();
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [folder, setFolder] = useState<MailFolder>("inbox");
  const [threadPick, setThreadPick] = useState<{
    scope: string;
    id: string;
  } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [connectOpen, setConnectOpen] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [compose, setCompose] = useState<{
    mode: "new" | "reply" | "forward";
    message: MailMessage | null;
  } | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<MailThread[] | null>(null);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const markedRef = useRef(new Set<string>());
  const syncingRef = useRef(false);
  const selected =
    accounts.find((account) => account.id === pickedId) ??
    accounts.find((account) => account.status !== "disconnected") ??
    accounts[0] ??
    null;
  const selectedId = selected?.id ?? null;
  const threadScope = `${selectedId ?? ""}:${folder}`;
  const threadId = threadPick?.scope === threadScope ? threadPick.id : null;
  const threads = useMailThreads(selectedId, folder, reloadKey);
  const detail = useMailThread(threadId, reloadKey);
  const syncing = syncingId === selectedId && selectedId != null;
  const selectedError = mailStatusError(selected?.lastError ?? null);
  const refresh = () => setReloadKey((value) => value + 1);
  const deleteCount = deleteTargets?.length ?? 0;

  const runSync = useCallback(
    async (accountId: string, options?: { silent?: boolean }) => {
      if (syncingRef.current) return;
      syncingRef.current = true;
      setSyncingId(accountId);
      try {
        const result = await syncMailAccount(accountId);
        if (!options?.silent) {
          if (result.saved > 0) {
            toast.success(
              result.saved === 1
                ? "Синхронизировано 1 письмо"
                : `Синхронизировано писем: ${result.saved}`,
            );
          } else {
            toast.info("Новых писем нет");
          }
        }
      } catch (reason: unknown) {
        const text =
          reason instanceof Error ? reason.message : "Синхронизация не удалась";
        if (!options?.silent && !isSoftSyncError(text)) {
          toast.error(
            /connection not available|Unexpected close|оборвал соединение/i.test(
              text,
            )
              ? "Почтовый сервер оборвал соединение. Нажмите «Обновить» ещё раз"
              : text,
          );
        }
      } finally {
        syncingRef.current = false;
        setSyncingId((current) => (current === accountId ? null : current));
        setReloadKey((value) => value + 1);
        reload();
      }
    },
    [reload],
  );

  const checkedScope = `${selectedId ?? ""}:${folder}`;
  const [checkedScopeKey, setCheckedScopeKey] = useState(checkedScope);
  if (checkedScopeKey !== checkedScope) {
    setCheckedScopeKey(checkedScope);
    setCheckedIds([]);
  }

  // Автосинк: при открытии, по интервалу и при возврате на вкладку.
  useEffect(() => {
    if (!selectedId || selected?.status === "disconnected") return;

    const syncIfDue = (force = false) => {
      if (document.visibilityState === "hidden") return;
      const syncedAt = selected.lastSyncAt
        ? Date.parse(selected.lastSyncAt)
        : NaN;
      const fresh =
        Number.isFinite(syncedAt) &&
        Date.now() - syncedAt < MAIL_AUTO_SYNC_MS * 0.75;
      if (!force && fresh) return;
      void runSync(selectedId, { silent: true });
    };

    syncIfDue(false);
    const timer = window.setInterval(() => syncIfDue(true), MAIL_AUTO_SYNC_MS);
    const onVisible = () => syncIfDue(false);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [runSync, selected?.lastSyncAt, selected?.status, selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const unread = detail.messages.filter(
      (message) => !message.isRead && !markedRef.current.has(message.id),
    );
    for (const message of unread) {
      markedRef.current.add(message.id);
      void markMailRead(selectedId, message.id).catch(() => {
        markedRef.current.delete(message.id);
      });
    }
  }, [detail.messages, selectedId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Почта</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Личные ящики: чтение и отправка
            {syncing ? " · синхронизация…" : ""}
          </p>
        </div>
        <Button
          type="button"
          size="icon"
          variant="outline"
          disabled={!selected || selected.status === "disconnected" || syncing}
          aria-label="Обновить"
          title="Обновить"
          onClick={() => {
            if (!selected) return;
            void runSync(selected.id, { silent: false });
          }}
        >
          <RefreshCw className={cn("size-4", syncing && "animate-spin")} />
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="flex max-h-64 shrink-0 flex-col gap-2 overflow-auto border-b border-border p-3 lg:max-h-none lg:w-64 lg:border-r lg:border-b-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => setConnectOpen(true)}
          >
            Подключить ящик
          </Button>
          {status === "loading" ? (
            <p className="px-1 text-sm text-muted-foreground">Загрузка…</p>
          ) : null}
          {status === "error" ? (
            <p className="px-1 text-sm text-destructive">{error}</p>
          ) : null}
          {accounts.map((account) => {
            const active = account.id === selectedId;
            const errorText = active ? selectedError : null;
            return (
              <div
                key={account.id}
                className={cn(
                  "rounded-md hover:bg-muted/70",
                  active && "bg-muted",
                )}
              >
                <div className="flex items-start gap-1">
                  <button
                    type="button"
                    className="min-w-0 flex-1 px-2 py-2 text-left"
                    onClick={() => setPickedId(account.id)}
                  >
                    <span className="block truncate text-sm font-medium">
                      {account.displayName}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      IMAP
                      {" · "}
                      {account.status === "error"
                        ? "Нужно переподключить"
                        : account.status === "disconnected"
                          ? "Отключён"
                          : "Подключён"}
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 pr-1 pt-1.5">
                    {account.status !== "disconnected" ? (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Отключить ящик"
                        title="Отключить"
                        onClick={(event) => {
                          event.stopPropagation();
                          setPickedId(account.id);
                          void disconnectMailAccount(account.id, false)
                            .then(() => {
                              toast.success("Ящик отключён");
                              reload();
                            })
                            .catch((reason: unknown) => {
                              toast.error(
                                reason instanceof Error
                                  ? reason.message
                                  : "Не удалось отключить",
                              );
                            });
                        }}
                      >
                        <Unplug className="size-3.5" />
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        aria-label="Переподключить ящик"
                        title="Переподключить"
                        onClick={(event) => {
                          event.stopPropagation();
                          setPickedId(account.id);
                          setConnectOpen(true);
                        }}
                      >
                        <PlugZap className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Удалить ящик"
                      title="Удалить ящик"
                      onClick={(event) => {
                        event.stopPropagation();
                        void disconnectMailAccount(account.id, true)
                          .then(() => {
                            toast.success("Ящик удалён");
                            setPickedId((current) =>
                              current === account.id ? null : current,
                            );
                            reload();
                          })
                          .catch((reason: unknown) => {
                            toast.error(
                              reason instanceof Error
                                ? reason.message
                                : "Не удалось удалить",
                            );
                          });
                      }}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
                {errorText ? (
                  <p className="px-2 pb-2 text-xs text-destructive">
                    {errorText}
                  </p>
                ) : null}
              </div>
            );
          })}
        </aside>

        <section className="flex min-h-72 w-full shrink-0 flex-col border-b border-border lg:min-h-0 lg:w-80 lg:border-r lg:border-b-0">
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <div className="flex min-w-0 flex-1 gap-2">
              {(["inbox", "sent"] as const).map((item) => (
                <Button
                  key={item}
                  type="button"
                  size="sm"
                  variant={folder === item ? "default" : "outline"}
                  onClick={() => setFolder(item)}
                >
                  {item === "inbox" ? "Входящие" : "Отправленные"}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              size="icon-sm"
              disabled={!selected || selected.status !== "connected"}
              aria-label="Написать"
              title="Написать"
              onClick={() => setCompose({ mode: "new", message: null })}
            >
              <PenLine className="size-3.5" />
            </Button>
          </div>
          {threads.status === "loading" ? (
            <p className="p-4 text-sm text-muted-foreground">Загрузка…</p>
          ) : threads.status === "error" ? (
            <p className="p-4 text-sm text-destructive">{threads.error}</p>
          ) : (
            <MailThreadList
              threads={threads.threads}
              selectedId={threadId}
              checkedIds={checkedIds}
              onCheckedChange={setCheckedIds}
              onSelect={(id) => setThreadPick({ scope: threadScope, id })}
              onDelete={(thread) => setDeleteTargets([thread])}
              onDeleteChecked={() => {
                const selectedThreads = threads.threads.filter((thread) =>
                  checkedIds.includes(thread.id),
                );
                if (selectedThreads.length > 0) {
                  setDeleteTargets(selectedThreads);
                }
              }}
            />
          )}
        </section>

        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!threadId ? (
            <p className="p-6 text-sm text-muted-foreground">
              Выберите письмо или подключите ящик
            </p>
          ) : detail.status === "loading" ? (
            <p className="p-6 text-sm text-muted-foreground">Загрузка…</p>
          ) : detail.status === "error" ? (
            <p className="p-6 text-sm text-destructive">{detail.error}</p>
          ) : (
            <>
              <MailThreadView
                messages={detail.messages}
                attachments={detail.attachments}
                onReply={(message) => setCompose({ mode: "reply", message })}
                onForward={(message) =>
                  setCompose({ mode: "forward", message })
                }
                onDelete={() => {
                  const thread = threads.threads.find(
                    (item) => item.id === threadId,
                  );
                  if (thread) setDeleteTargets([thread]);
                }}
              />
              <MailCrmLinks
                threadId={threadId}
                links={detail.links}
                onChanged={refresh}
                onOpenRecord={onOpenRecord}
              />
            </>
          )}
        </section>
      </div>

      <ConnectMailDialog
        open={connectOpen}
        onOpenChange={setConnectOpen}
        onConnected={() => {
          reload();
          refresh();
        }}
      />
      <ConfirmDialog
        open={deleteTargets != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTargets(null);
        }}
        title={
          deleteCount > 1
            ? `Удалить письма (${deleteCount})?`
            : "Удалить письмо?"
        }
        description={
          deleteCount > 1
            ? "Выбранные письма исчезнут из CRM. На почтовом сервере они останутся."
            : "Письмо исчезнет из CRM. На почтовом сервере оно останется."
        }
        confirmLabel="Удалить"
        onConfirm={async () => {
          if (!selected || !deleteTargets || deleteTargets.length === 0) return;
          const ids = deleteTargets.map((thread) => thread.id);
          try {
            if (ids.length === 1) {
              await deleteMailThread(selected.id, ids[0]!);
            } else {
              await deleteMailThreads(selected.id, ids);
            }
            if (threadId && ids.includes(threadId)) setThreadPick(null);
            setCheckedIds((current) =>
              current.filter((id) => !ids.includes(id)),
            );
            setDeleteTargets(null);
            toast.success(
              ids.length > 1 ? `Удалено: ${ids.length}` : "Письмо удалено",
            );
            refresh();
          } catch (reason: unknown) {
            toast.error(
              reason instanceof Error
                ? reason.message
                : "Не удалось удалить письма",
            );
            throw reason;
          }
        }}
      />
      {selected && compose ? (
        <MailComposeDialog
          open
          accountId={selected.id}
          mode={compose.mode}
          message={compose.message}
          onOpenChange={(open) => {
            if (!open) setCompose(null);
          }}
          onSent={() => {
            setFolder("sent");
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}
