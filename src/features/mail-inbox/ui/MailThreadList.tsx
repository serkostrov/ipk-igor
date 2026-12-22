import { useMemo, useState } from "react";
import { Check, PenLine, Trash2 } from "lucide-react";
import {
  formatMailDate,
  type MailFolder,
  type MailThread,
} from "@/entities/mail";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { cn } from "@/shared/lib/cn";

const MAIL_FOLDERS: { id: MailFolder; label: string }[] = [
  { id: "inbox", label: "Входящие" },
  { id: "sent", label: "Отправленные" },
  { id: "spam", label: "Спам" },
];

function MailSelectCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  "aria-label": ariaLabel,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  "aria-label": string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={checked}
      aria-checked={indeterminate ? "mixed" : checked}
      role="checkbox"
      onClick={(event) => {
        event.stopPropagation();
        onChange();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
        checked || indeterminate
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border/80 bg-background hover:border-foreground/30",
        disabled && "cursor-not-allowed opacity-50",
      )}
    >
      {checked ? (
        <Check className="size-2.5" strokeWidth={3} aria-hidden />
      ) : indeterminate ? (
        <span className="block h-0.5 w-2 rounded-full bg-primary-foreground" />
      ) : null}
    </button>
  );
}

export function MailThreadList({
  threads,
  selectedId,
  checkedIds,
  folder,
  composeDisabled,
  onFolderChange,
  onCompose,
  onSelect,
  onCheckedChange,
  onDeleteChecked,
  onDelete,
  emptyText = "Писем нет",
  emptyError = false,
}: {
  threads: MailThread[];
  selectedId: string | null;
  checkedIds: string[];
  folder: MailFolder;
  composeDisabled?: boolean;
  onFolderChange: (folder: MailFolder) => void;
  onCompose: () => void;
  onSelect: (threadId: string) => void;
  onCheckedChange: (ids: string[]) => void;
  onDeleteChecked?: () => void;
  onDelete?: (thread: MailThread) => void;
  emptyText?: string | null;
  emptyError?: boolean;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return threads;
    return threads.filter((thread) => {
      const people = thread.participants
        .map((item) => `${item.name ?? ""} ${item.email}`)
        .join(" ");
      return `${thread.subject} ${thread.snippet} ${people}`
        .toLowerCase()
        .includes(needle);
    });
  }, [query, threads]);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const visibleIds = useMemo(
    () => visible.map((thread) => thread.id),
    [visible],
  );
  const allVisibleChecked =
    visibleIds.length > 0 && visibleIds.every((id) => checkedSet.has(id));
  const someVisibleChecked =
    !allVisibleChecked && visibleIds.some((id) => checkedSet.has(id));
  const checkedCount = checkedIds.length;

  function toggleOne(threadId: string) {
    if (checkedSet.has(threadId)) {
      onCheckedChange(checkedIds.filter((id) => id !== threadId));
      return;
    }
    onCheckedChange([...checkedIds, threadId]);
  }

  function toggleVisible() {
    if (allVisibleChecked) {
      const visibleSet = new Set(visibleIds);
      onCheckedChange(checkedIds.filter((id) => !visibleSet.has(id)));
      return;
    }
    const next = new Set(checkedIds);
    for (const id of visibleIds) next.add(id);
    onCheckedChange([...next]);
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            placeholder="Поиск по теме и адресу"
            className="min-w-[9rem] flex-1"
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={composeDisabled}
            onClick={onCompose}
          >
            <PenLine className="size-3.5" />
            Написать
          </Button>
        </div>
        <Tabs
          value={folder}
          onValueChange={(value) => {
            if (value === "inbox" || value === "sent" || value === "spam") {
              onFolderChange(value);
            }
          }}
        >
          <div className="overflow-x-auto">
            <TabsList className="inline-flex h-9 w-max min-w-full">
              {MAIL_FOLDERS.map((item) => (
                <TabsTrigger
                  key={item.id}
                  value={item.id}
                  className="shrink-0 px-2.5 text-xs"
                >
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        </Tabs>
        <div className="flex items-center gap-2">
          <MailSelectCheckbox
            checked={allVisibleChecked}
            indeterminate={someVisibleChecked}
            disabled={visibleIds.length === 0}
            aria-label={
              allVisibleChecked ? "Снять выбор со всех" : "Выбрать все видимые"
            }
            onChange={toggleVisible}
          />
          <span className="min-w-0 flex-1 text-xs text-muted-foreground">
            {checkedCount > 0 ? `Выбрано: ${checkedCount}` : "Выбрать письма"}
          </span>
          {checkedCount > 0 && onDeleteChecked ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onDeleteChecked}
            >
              <Trash2 className="size-3.5" />
              Удалить
            </Button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {visible.length === 0 ? (
          <p
            className={
              emptyError
                ? "px-4 py-6 text-sm text-destructive"
                : "px-4 py-6 text-sm text-muted-foreground"
            }
          >
            {emptyText || "Писем нет"}
          </p>
        ) : (
          visible.map((thread) => {
            const checked = checkedSet.has(thread.id);
            return (
              <div
                key={thread.id}
                className={cn(
                  "group flex w-full items-start gap-2 border-b border-border hover:bg-muted/60",
                  selectedId === thread.id && "bg-muted",
                  checked && "bg-muted/40",
                )}
              >
                <div className="flex items-start pt-3.5 pl-3">
                  <MailSelectCheckbox
                    checked={checked}
                    aria-label={
                      checked
                        ? `Снять выбор: ${thread.subject}`
                        : `Выбрать: ${thread.subject}`
                    }
                    onChange={() => toggleOne(thread.id)}
                  />
                </div>
                <button
                  type="button"
                  className="min-w-0 flex-1 py-3 pr-2 text-left"
                  onClick={() => onSelect(thread.id)}
                >
                  <span className="flex items-baseline justify-between gap-3">
                    <span
                      className={cn(
                        "truncate text-sm",
                        !thread.isRead && "font-semibold",
                      )}
                    >
                      {thread.subject}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatMailDate(thread.lastMessageAt)}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-xs text-muted-foreground">
                    {thread.snippet || " "}
                  </span>
                </button>
                {onDelete ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    className="mt-2 mr-2 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label="Удалить письмо"
                    title="Удалить"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDelete(thread);
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
