import { useMemo, useState } from "react";
import {
  Plus,
  Search,
  Shield,
  ShieldOff,
  Trash2,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { getSystemUserNameByAuthId, useEntityConfig } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  addMessengerMembers,
  filterMessengerUserOptions,
  listMessengerUserOptions,
  removeMessengerMember,
  setMessengerAdmin,
  useMessengerMembers,
  type MessengerChatKind,
  type MessengerUserOption,
} from "@/entities/messenger";

const EMPTY_MESSENGER_USER_OPTIONS: MessengerUserOption[] = [];
import { useSessionUser } from "@/entities/session";
import { getPersonInitials } from "@/shared/lib/person";
import { pluralRu } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

export function MessengerParticipantsDialog({
  open,
  onOpenChange,
  chatId,
  isAdmin,
  kind,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chatId: string;
  isAdmin: boolean;
  kind: MessengerChatKind;
}) {
  const members = useMessengerMembers();
  const { entities } = useEntityConfig();
  const sessionUser = useSessionUser();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);

  function handleOpenChange(next: boolean) {
    if (!next) {
      setQuery("");
      setAdding(false);
    }
    onOpenChange(next);
  }

  function handleAddingChange(next: boolean) {
    setAdding(next);
    if (!next) setQuery("");
  }

  const memberIds = useMemo(
    () => new Set(members.map((item) => item.userId)),
    [members],
  );

  const userOptions = useAsyncValue(
    () => listMessengerUserOptions(entities, memberIds),
    [entities, memberIds],
  );
  const candidates = useMemo(() => {
    const base =
      userOptions.status === "ready"
        ? userOptions.value
        : EMPTY_MESSENGER_USER_OPTIONS;
    return filterMessengerUserOptions(base, query);
  }, [userOptions, query]);

  const sortedMembers = useMemo(() => {
    return [...members].sort((a, b) => {
      if (a.userId === sessionUser?.id) return -1;
      if (b.userId === sessionUser?.id) return 1;
      if (a.role === "admin" && b.role !== "admin") return -1;
      if (b.role === "admin" && a.role !== "admin") return 1;
      const nameA = getSystemUserNameByAuthId(entities, a.userId) ?? a.userId;
      const nameB = getSystemUserNameByAuthId(entities, b.userId) ?? b.userId;
      return nameA.localeCompare(nameB, "ru", { sensitivity: "base" });
    });
  }, [members, entities, sessionUser?.id]);

  async function handleAdd(authUserId: string) {
    setBusy(true);
    try {
      await addMessengerMembers(chatId, [authUserId]);
      setQuery("");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось добавить участника",
      );
    } finally {
      setBusy(false);
    }
  }

  const canManage = kind === "group" && isAdmin;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="w-full min-w-[min(100%,28rem)] max-w-[min(92vw,36rem)] gap-4 sm:max-w-[min(92vw,36rem)]">
        <DialogHeader>
          <DialogTitle>Участники</DialogTitle>
          <DialogDescription>
            {members.length}{" "}
            {pluralRu(members.length, "человек", "человека", "человек")}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-80 space-y-0.5 overflow-y-auto rounded-xl border border-border bg-muted/20 p-1.5">
          {sortedMembers.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
              Пока никого нет
            </p>
          ) : (
            sortedMembers.map((member) => {
              const name =
                getSystemUserNameByAuthId(entities, member.userId) ??
                member.userId.slice(0, 8);
              const isSelf = member.userId === sessionUser?.id;
              const memberIsAdmin = member.role === "admin";
              return (
                <div
                  key={member.id}
                  className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors hover:bg-background/80"
                >
                  <span
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tracking-wide",
                      memberIsAdmin
                        ? "bg-primary/10 text-primary"
                        : "bg-muted text-muted-foreground",
                    )}
                    aria-hidden
                  >
                    {getPersonInitials(name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex min-w-0 items-center gap-1.5 truncate text-sm font-medium">
                      <span className="truncate">{name}</span>
                      {isSelf ? (
                        <span className="shrink-0 font-normal text-muted-foreground">
                          (вы)
                        </span>
                      ) : null}
                      {memberIsAdmin ? (
                        <Shield
                          className="size-3.5 shrink-0 text-primary"
                          aria-label="Администратор"
                        />
                      ) : null}
                    </p>
                    {memberIsAdmin ? (
                      <p className="text-[11px] text-muted-foreground">
                        Администратор
                      </p>
                    ) : null}
                  </div>
                  {canManage && !isSelf ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="size-8"
                        disabled={busy}
                        title={
                          memberIsAdmin
                            ? "Снять администратора"
                            : "Назначить администратором"
                        }
                        aria-label={
                          memberIsAdmin
                            ? "Снять администратора"
                            : "Назначить администратором"
                        }
                        onClick={() => {
                          void setMessengerAdmin(
                            chatId,
                            member.userId,
                            !memberIsAdmin,
                          ).catch((error: unknown) =>
                            toast.error(
                              error instanceof Error
                                ? error.message
                                : "Не удалось изменить роль",
                            ),
                          );
                        }}
                      >
                        {memberIsAdmin ? (
                          <ShieldOff className="size-3.5 text-muted-foreground" />
                        ) : (
                          <Shield className="size-3.5" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="size-8 text-destructive hover:text-destructive"
                        disabled={busy}
                        title="Удалить из чата"
                        aria-label="Удалить из чата"
                        onClick={() => {
                          void removeMessengerMember(
                            chatId,
                            member.userId,
                          ).catch((error: unknown) =>
                            toast.error(
                              error instanceof Error
                                ? error.message
                                : "Не удалось удалить участника",
                            ),
                          );
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })
          )}
        </div>

        {canManage ? (
          <Popover open={adding} onOpenChange={handleAddingChange}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center gap-2"
                />
              }
            >
              <UserPlus className="size-4" />
              Добавить участников
            </PopoverTrigger>
            <PopoverContent
              align="start"
              side="top"
              sideOffset={8}
              className="w-(--anchor-width) max-w-none gap-2 p-2"
            >
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Поиск по ФИО…"
                  autoFocus
                  className="h-9 pl-8"
                />
              </div>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
                {candidates.length === 0 ? (
                  <p className="px-3 py-5 text-center text-xs text-muted-foreground">
                    {query.trim() ? "Никого не найдено" : "Начните вводить ФИО"}
                  </p>
                ) : (
                  candidates.slice(0, 20).map((user) => (
                    <button
                      key={user.authUserId}
                      type="button"
                      disabled={busy}
                      className="flex w-full items-center gap-2.5 border-b border-border px-2.5 py-2 text-left text-sm last:border-b-0 transition-colors hover:bg-muted/60 disabled:opacity-60"
                      onClick={() => void handleAdd(user.authUserId)}
                    >
                      <span
                        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground"
                        aria-hidden
                      >
                        {getPersonInitials(user.name)}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {user.name}
                      </span>
                      <Plus
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    </button>
                  ))
                )}
              </div>
            </PopoverContent>
          </Popover>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleOpenChange(false)}
          >
            Закрыть
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
