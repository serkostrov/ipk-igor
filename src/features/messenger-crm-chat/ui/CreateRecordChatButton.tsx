import { useMemo, useState } from "react";
import { Check, MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  filterMessengerUserOptions,
  formatMessengerCrmChatTitle,
  isMessengerCrmEntity,
  listMessengerUserOptions,
  openOrCreateCrmChat,
  selectMessengerChat,
  useMessengerChats,
  type MessengerUserOption,
} from "@/entities/messenger";

const EMPTY_MESSENGER_USER_OPTIONS: MessengerUserOption[] = [];
import {
  resolveRelationRecordLabel,
  useEntityConfig,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import { useAppNavigate } from "@/shared/lib/navigation";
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
import { cn } from "@/shared/lib/cn";

/** The record's name as its card shows it — through the card's context, not the store. */
function recordTitle(
  entity: Entity,
  record: EntityRecord,
  entities: readonly Entity[],
  valueContext: EntityValueContext,
): string {
  return (
    resolveRelationRecordLabel(
      entity,
      record.id,
      entities,
      valueContext,
    )?.trim() || record.id.slice(0, 8)
  );
}

export function CreateRecordChatButton({
  entity,
  record,
  valueContext,
  className,
}: {
  entity: Entity;
  record: EntityRecord;
  /** Значения и метки карточки, на которой стоит кнопка. */
  valueContext: EntityValueContext;
  className?: string;
}) {
  const { entities } = useEntityConfig();
  const sessionUser = useSessionUser();
  const { go } = useAppNavigate();
  const chats = useMessengerChats();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const eligible = isMessengerCrmEntity(entity);

  const existing = useMemo(
    () =>
      chats.find(
        (chat) =>
          chat.entityId === entity.id &&
          chat.recordId === record.id &&
          chat.status !== "deleted",
      ),
    [chats, entity.id, record.id],
  );

  const title = formatMessengerCrmChatTitle(
    entity,
    recordTitle(entity, record, entities, valueContext),
  );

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

  if (!eligible) return null;

  async function handleOpenExisting() {
    if (!existing) return;
    await selectMessengerChat(existing.id);
    go({ type: "chats" });
  }

  async function handleCreate() {
    setBusy(true);
    try {
      await openOrCreateCrmChat({
        entityId: entity.id,
        recordId: record.id,
        entityTitle: title,
        memberIds: selected,
      });
      setOpen(false);
      setSelected([]);
      setQuery("");
      go({ type: "chats" });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось создать чат",
      );
    } finally {
      setBusy(false);
    }
  }

  const label = existing ? "Открыть чат" : "Создать чат";

  return (
    <>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className={cn("text-foreground", className)}
        aria-label={label}
        title={label}
        onClick={() => {
          if (existing) {
            void handleOpenExisting();
            return;
          }
          setOpen(true);
        }}
      >
        <MessageCircle />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md gap-4">
          <DialogHeader>
            <DialogTitle>Чат по записи</DialogTitle>
            <DialogDescription>
              Будет создан чат «{title}». Выберите участников.
            </DialogDescription>
          </DialogHeader>
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Поиск сотрудников"
          />
          <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
            {options.map((user) => {
              const active = selected.includes(user.authUserId);
              return (
                <button
                  key={user.authUserId}
                  type="button"
                  onClick={() =>
                    setSelected((current) =>
                      current.includes(user.authUserId)
                        ? current.filter((id) => id !== user.authUserId)
                        : [...current, user.authUserId],
                    )
                  }
                  aria-pressed={active}
                  className={cn(
                    "flex w-full items-center gap-2.5 border-b border-border px-3 py-2 text-left text-sm last:border-b-0 transition-colors",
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
                      "min-w-0 flex-1 truncate",
                      active && "font-medium",
                    )}
                  >
                    {user.name}
                  </span>
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={busy}
            >
              Отмена
            </Button>
            <Button
              type="button"
              disabled={busy || selected.length === 0}
              onClick={() => void handleCreate()}
            >
              Создать
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
