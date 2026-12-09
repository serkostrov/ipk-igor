import { useMemo, useState } from "react";
import { ListTodo, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import { useCurrentUserRecordId } from "../hooks/use-entity";
import { updateEntityRecord } from "../store/entity-store";
import {
  ENTITY_TAB_CHECKLIST_TITLE_MAX,
  getEntityTabChecklistProgress,
  getEntityTabChecklistValueKey,
  parseEntityTabChecklistItems,
  serializeEntityTabChecklistItems,
  type Entity,
  type EntityRecord,
  type EntityTab,
  type EntityTabChecklistItem,
} from "../model/types";

type RecordChecklistEditorProps = {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  /** Cap listed items (task preview). */
  limit?: number;
  /** Compact chrome for embedding in task dialogs. */
  compact?: boolean;
  /** When true, hide add/toggle/delete controls. */
  readOnly?: boolean;
  className?: string;
};

export function RecordChecklistEditor({
  entity,
  record,
  tab,
  limit,
  compact = false,
  readOnly = false,
  className,
}: RecordChecklistEditorProps) {
  const currentUserRecordId = useCurrentUserRecordId();
  const valueKey = getEntityTabChecklistValueKey(tab.id);
  const items = useMemo(
    () => parseEntityTabChecklistItems(record.values[valueKey]),
    [record.values, valueKey],
  );
  const shown = limit != null ? items.slice(0, limit) : items;
  const rest = limit != null ? Math.max(0, items.length - shown.length) : 0;
  const progress = getEntityTabChecklistProgress(items);

  const [title, setTitle] = useState("");
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canAdd =
    !readOnly && !busy && title.trim().length > 0 && pendingItemId == null;

  async function persist(next: EntityTabChecklistItem[]) {
    setBusy(true);
    setError(null);
    try {
      await updateEntityRecord(entity.id, record.id, {
        ...record.values,
        [valueKey]: serializeEntityTabChecklistItems(next),
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Не удалось сохранить чек-лист",
      );
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd() {
    const nextTitle = title.trim().slice(0, ENTITY_TAB_CHECKLIST_TITLE_MAX);
    if (!nextTitle || readOnly || busy) return;
    const maxOrder = items.reduce(
      (max, item) => Math.max(max, item.sortOrder),
      -1,
    );
    const entry: EntityTabChecklistItem = {
      id: crypto.randomUUID(),
      title: nextTitle,
      isDone: false,
      sortOrder: maxOrder + 1,
      createdAt: new Date().toISOString(),
      updatedAt: null,
    };
    setTitle("");
    try {
      await persist([...items, entry]);
    } catch {
      setTitle(nextTitle);
    }
  }

  async function handleToggle(item: EntityTabChecklistItem) {
    if (readOnly || pendingItemId) return;
    setPendingItemId(item.id);
    const now = new Date().toISOString();
    const next = items.map((entry) =>
      entry.id === item.id
        ? {
            ...entry,
            isDone: !entry.isDone,
            updatedAt: now,
            doneById: currentUserRecordId,
          }
        : entry,
    );
    try {
      await persist(next);
    } finally {
      setPendingItemId(null);
    }
  }

  async function handleDelete(item: EntityTabChecklistItem) {
    if (readOnly || pendingItemId) return;
    setPendingItemId(item.id);
    try {
      await persist(items.filter((entry) => entry.id !== item.id));
    } finally {
      setPendingItemId(null);
    }
  }

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {!compact && progress.total > 0 ? (
        <p className="text-xs text-muted-foreground">
          Выполнено {progress.done} из {progress.total}
        </p>
      ) : null}

      {!readOnly ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleAdd();
          }}
        >
          <Input
            value={title}
            maxLength={ENTITY_TAB_CHECKLIST_TITLE_MAX}
            placeholder="Новый пункт чек-листа"
            aria-label="Новый пункт чек-листа"
            disabled={busy}
            onChange={(event) => setTitle(event.target.value)}
          />
          <Button type="submit" disabled={!canAdd}>
            Добавить
          </Button>
        </form>
      ) : null}

      {shown.length === 0 ? (
        <div
          className={cn(
            "flex flex-col items-center justify-center gap-1.5 text-center",
            compact
              ? "py-4"
              : "rounded-md border border-dashed border-border py-8",
          )}
        >
          {!compact ? (
            <ListTodo className="size-5 text-muted-foreground" aria-hidden />
          ) : null}
          <p className="text-sm text-muted-foreground">Пунктов пока нет.</p>
        </div>
      ) : (
        <div className="divide-y rounded-md border border-border">
          {shown.map((item) => {
            const rowBusy = pendingItemId === item.id || busy;
            return (
              <div
                key={item.id}
                className="flex items-center gap-3 px-3 py-2.5"
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 rounded border border-input accent-primary disabled:opacity-50"
                  checked={item.isDone}
                  disabled={readOnly || rowBusy}
                  aria-label={
                    item.isDone
                      ? "Вернуть пункт в работу"
                      : "Отметить пункт выполненным"
                  }
                  onChange={() => void handleToggle(item)}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 text-sm",
                    item.isDone
                      ? "text-muted-foreground line-through"
                      : "text-foreground",
                  )}
                >
                  {item.title}
                </span>
                {!readOnly ? (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label="Удалить пункт чек-листа"
                    disabled={rowBusy}
                    onClick={() => void handleDelete(item)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {rest > 0 ? (
        <p className="text-xs text-muted-foreground">
          Ещё {rest} {rest === 1 ? "пункт" : rest < 5 ? "пункта" : "пунктов"}…
        </p>
      ) : null}

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
