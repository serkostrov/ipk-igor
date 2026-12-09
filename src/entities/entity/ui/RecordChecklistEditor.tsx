import { useMemo, useState } from "react";
import { Check, ListTodo, Pencil, Trash2, X } from "lucide-react";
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
  /** When true, hide add/toggle/edit/delete controls. */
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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [pendingItemId, setPendingItemId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Drop edit mode if the item disappeared (deleted / filtered out).
  const editingExists =
    editingId != null && items.some((item) => item.id === editingId);
  if (editingId != null && !editingExists) {
    setEditingId(null);
    setEditDraft("");
  }
  const activeEditingId = editingExists ? editingId : null;

  const canAdd =
    !readOnly &&
    !busy &&
    title.trim().length > 0 &&
    pendingItemId == null &&
    activeEditingId == null;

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

  function beginEdit(item: EntityTabChecklistItem) {
    if (readOnly || busy || pendingItemId) return;
    if (editingId === item.id) return;
    setEditingId(item.id);
    setEditDraft(item.title);
    setError(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditDraft("");
  }

  async function commitEdit(item: EntityTabChecklistItem) {
    if (activeEditingId !== item.id) return;
    const nextTitle = editDraft.trim().slice(0, ENTITY_TAB_CHECKLIST_TITLE_MAX);
    if (!nextTitle) {
      cancelEdit();
      return;
    }
    if (nextTitle === item.title) {
      cancelEdit();
      return;
    }
    setPendingItemId(item.id);
    const now = new Date().toISOString();
    const next = items.map((entry) =>
      entry.id === item.id
        ? {
            ...entry,
            title: nextTitle,
            updatedAt: now,
            doneById: currentUserRecordId,
          }
        : entry,
    );
    try {
      await persist(next);
      cancelEdit();
    } finally {
      setPendingItemId(null);
    }
  }

  async function handleAdd() {
    const nextTitle = title.trim().slice(0, ENTITY_TAB_CHECKLIST_TITLE_MAX);
    if (!nextTitle || readOnly || busy || activeEditingId) return;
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
    if (readOnly || pendingItemId || activeEditingId) return;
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
    if (editingId === item.id) cancelEdit();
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
            disabled={busy || activeEditingId != null}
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
            const isEditing = activeEditingId === item.id;
            const canCommitEdit =
              editDraft.trim().length > 0 &&
              editDraft.trim() !== item.title &&
              !rowBusy;

            return (
              <div
                key={item.id}
                className={cn(
                  "group flex items-center gap-2 px-3 py-2",
                  isEditing && "bg-muted/30",
                )}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 rounded border border-input accent-primary disabled:opacity-50"
                  checked={item.isDone}
                  disabled={readOnly || rowBusy || isEditing}
                  aria-label={
                    item.isDone
                      ? "Вернуть пункт в работу"
                      : "Отметить пункт выполненным"
                  }
                  onChange={() => void handleToggle(item)}
                />

                {isEditing ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <Input
                      autoFocus
                      value={editDraft}
                      maxLength={ENTITY_TAB_CHECKLIST_TITLE_MAX}
                      aria-label="Текст пункта чек-листа"
                      disabled={rowBusy}
                      className="h-8"
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setEditDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          cancelEdit();
                          return;
                        }
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void commitEdit(item);
                        }
                      }}
                      onBlur={() => {
                        // Let click on save/cancel land first.
                        window.setTimeout(() => {
                          if (activeEditingId !== item.id) return;
                          void commitEdit(item);
                        }, 0);
                      }}
                    />
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 text-primary"
                      aria-label="Сохранить пункт"
                      disabled={!canCommitEdit}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void commitEdit(item)}
                    >
                      <Check className="size-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="size-8 shrink-0 text-muted-foreground"
                      aria-label="Отменить редактирование"
                      disabled={rowBusy}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={cancelEdit}
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className={cn(
                        "min-w-0 flex-1 rounded-sm px-1 py-0.5 text-left text-sm transition-colors",
                        item.isDone
                          ? "text-muted-foreground line-through"
                          : "text-foreground",
                        !readOnly &&
                          "hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none",
                        readOnly && "cursor-default",
                      )}
                      disabled={readOnly || rowBusy}
                      title={readOnly ? item.title : "Нажмите, чтобы изменить"}
                      onClick={() => beginEdit(item)}
                    >
                      <span className="block truncate">{item.title}</span>
                    </button>
                    {!readOnly ? (
                      <div className="flex shrink-0 items-center opacity-100 sm:opacity-0 sm:transition-opacity sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-8 text-muted-foreground hover:text-foreground"
                          aria-label="Изменить пункт чек-листа"
                          disabled={rowBusy || activeEditingId != null}
                          onClick={() => beginEdit(item)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="size-8 text-muted-foreground hover:text-destructive"
                          aria-label="Удалить пункт чек-листа"
                          disabled={rowBusy || activeEditingId != null}
                          onClick={() => void handleDelete(item)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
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
