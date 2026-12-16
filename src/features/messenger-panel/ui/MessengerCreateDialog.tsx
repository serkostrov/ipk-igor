import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { useEntityConfig } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  createMessengerGroup,
  filterMessengerUserOptions,
  listMessengerUserOptions,
  openOrCreateDirectChat,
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

export function MessengerCreateDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { entities } = useEntityConfig();
  const sessionUser = useSessionUser();
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const userOptions = useAsyncValue(() => {
    const exclude = new Set(
      sessionUser?.id ? [sessionUser.id] : ([] as string[]),
    );
    return listMessengerUserOptions(entities, exclude);
  }, [entities, sessionUser]);
  const options = useMemo(() => {
    const base =
      userOptions.status === "ready"
        ? userOptions.value
        : EMPTY_MESSENGER_USER_OPTIONS;
    return filterMessengerUserOptions(base, query);
  }, [userOptions, query]);

  const selectedNames = useMemo(() => {
    const base =
      userOptions.status === "ready"
        ? userOptions.value
        : EMPTY_MESSENGER_USER_OPTIONS;
    return selected
      .map((id) => base.find((user) => user.authUserId === id)?.name)
      .filter((name): name is string => Boolean(name));
  }, [selected, userOptions]);

  const isGroup = selected.length >= 2;

  function reset() {
    setQuery("");
    setTitle("");
    setSelected([]);
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  function toggleUser(authUserId: string) {
    setSelected((current) =>
      current.includes(authUserId)
        ? current.filter((id) => id !== authUserId)
        : [...current, authUserId],
    );
  }

  async function handleSubmit() {
    if (selected.length === 0) {
      toast.error("Выберите хотя бы одного участника");
      return;
    }
    setBusy(true);
    try {
      if (selected.length === 1) {
        await openOrCreateDirectChat(selected[0]!);
      } else {
        const fallbackTitle =
          selectedNames.length > 0
            ? selectedNames.slice(0, 3).join(", ")
            : "Групповой чат";
        await createMessengerGroup({
          title: title.trim() || fallbackTitle,
          memberIds: selected,
        });
      }
      handleOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось создать чат",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="w-full min-w-[min(100%,28rem)] max-w-[min(92vw,32rem)] gap-4 sm:max-w-[min(92vw,32rem)]">
        <DialogHeader>
          <DialogTitle>Создать чат</DialogTitle>
          <DialogDescription>
            Один участник — личная переписка, несколько — группа
          </DialogDescription>
        </DialogHeader>

        {isGroup ? (
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Название группы (необязательно)"
          />
        ) : null}

        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по ФИО"
          autoFocus
        />

        <div className="h-72 overflow-y-auto rounded-xl border border-border">
          {options.length === 0 ? (
            <div className="flex h-full items-center justify-center px-3">
              <p className="text-center text-sm text-muted-foreground">
                Никого не найдено
              </p>
            </div>
          ) : (
            options.map((user) => {
              const active = selected.includes(user.authUserId);
              return (
                <button
                  key={user.authUserId}
                  type="button"
                  onClick={() => toggleUser(user.authUserId)}
                  aria-pressed={active}
                  className={cn(
                    "flex w-full items-center gap-2.5 border-b border-border px-3 py-2.5 text-left text-sm last:border-b-0 transition-colors",
                    active
                      ? "bg-primary/10 text-foreground"
                      : "hover:bg-muted/60",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border/80 bg-background",
                    )}
                    aria-hidden
                  >
                    {active ? (
                      <Check className="size-2.5" strokeWidth={3} />
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-muted-foreground",
                    )}
                    aria-hidden
                  >
                    {getPersonInitials(user.name)}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      active && "font-medium",
                    )}
                  >
                    {user.name}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          {selected.length === 0
            ? "Выберите участников"
            : selected.length === 1
              ? "Будет открыт личный чат"
              : `Группа · ${selected.length} ${pluralRu(selected.length, "участник", "участника", "участников")} (вы тоже войдёте)`}
        </p>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleOpenChange(false)}
            disabled={busy}
          >
            Отмена
          </Button>
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={busy || selected.length === 0}
          >
            {selected.length <= 1 ? "Открыть" : "Создать"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
