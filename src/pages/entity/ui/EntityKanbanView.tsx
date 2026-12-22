import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import { Columns3, Play, Square } from "lucide-react";
import { RecordLink } from "@/shared/ui/app-location-link";
import { cn } from "@/shared/lib/cn";
import {
  ENTITY_KANBAN_EMPTY_COLUMN_ID,
  formatRecordFieldValue,
  getEntityRecordTitle,
  getEntityHiddenListOptionIds,
  getEntityKanbanColumns,
  getEntityKanbanGroupFields,
  getEntityRelationTargetId,
  getEntityListOption,
  getEntityRecordKanbanColumnId,
  isRecordValueDecorated,
  RecordValue,
  resolveEntityKanbanCardFields,
  resolveEntityKanbanFieldId,
  resolveEntityListFieldOptions,
  resolveEntityListFieldPresentation,
  serializeEntityKanbanColumnValue,
  updateEntityRecord,
  useEntityConfig,
  useErDisplayValueContext,
  useErOptions,
  useErRecordsPage,
  toEntityRecord,
  type Entity,
  type EntityField,
  type EntityKanbanColumn,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { canField, useCurrentRole } from "@/entities/access";
import {
  applyHiddenBrowseFilterFields,
  EntityBrowseFilters,
  entityBrowseFilterStorageKeys,
  getEntityBrowseFilterFields,
  usePersistedEntityBrowseFilters,
} from "./EntityBrowseFilters";
import { filtersToEr } from "./use-entity-table-page";
import {
  useKanbanColumnFieldSum,
  useKanbanColumnSummary,
} from "./use-kanban-column-summary";
import { useRecordListChange } from "./use-record-list-change";
import { useRecordTimers, type RecordTimers } from "./use-record-timers";
import { TimerElapsed } from "./RecordTimer";
import { HiddenRecordsBar } from "./HiddenRecordsBar";

const KANBAN_MIME = "application/x-ipk-kanban-record";

type KanbanDragPayload = {
  recordId: string;
  fromColumnId: string;
};

type EntityKanbanViewProps = {
  entity: Entity;
  /** Операции, скрытые реестром ДДС для зрителя (исключаются до LIMIT). */
  ddsHiddenRecordIds?: ReadonlySet<string>;
  /** Personal prefs: host field ids hidden from the filter bar. */
  hiddenFilterFieldIds?: ReadonlySet<string>;
  title: string;
  onOpenRecord?: (record: EntityRecord) => void;
};

function getRecordTitle(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
) {
  return getEntityRecordTitle(ctx, entity, record);
}

function KanbanCardFieldValue({
  ctx,
  entity,
  record,
  field,
  value,
  entities,
}: {
  ctx: EntityValueContext;
  entity: Entity;
  record: EntityRecord;
  field: EntityField;
  value: string;
  entities: Entity[];
}) {
  if (isRecordValueDecorated(field)) {
    return (
      <RecordValue
        ctx={ctx}
        entity={entity}
        record={record}
        field={field}
        className="text-xs leading-snug"
      />
    );
  }

  if (field.type === "list") {
    const { listUseColors } = resolveEntityListFieldPresentation(
      field,
      entities,
    );
    const option = getEntityListOption(
      resolveEntityListFieldOptions(field, entities),
      value,
    );
    if (listUseColors && option) {
      return (
        <span
          className="inline-flex max-w-full truncate rounded-md border border-black/5 px-1.5 py-0.5 text-[11px] font-medium leading-none text-foreground"
          style={{ backgroundColor: `${option.color}28` }}
          title={option.name}
        >
          {option.name}
        </span>
      );
    }
  }

  return (
    <span
      className="block truncate text-xs leading-snug text-foreground"
      title={value}
    >
      {value}
    </span>
  );
}

function parseDragPayload(event: DragEvent): KanbanDragPayload | null {
  const raw =
    event.dataTransfer.getData(KANBAN_MIME) ||
    event.dataTransfer.getData("text/plain");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<KanbanDragPayload>;
    if (
      typeof parsed.recordId !== "string" ||
      typeof parsed.fromColumnId !== "string"
    ) {
      return null;
    }
    return {
      recordId: parsed.recordId,
      fromColumnId: parsed.fromColumnId,
    };
  } catch {
    return null;
  }
}

function hasKanbanMime(event: DragEvent) {
  return [...event.dataTransfer.types].includes(KANBAN_MIME);
}

function EmptyState({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-h-72 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}

function KanbanTimerButton({
  record,
  timers,
}: {
  record: EntityRecord;
  timers: RecordTimers;
}) {
  const running = timers.runningRecordId === record.id ? timers.running : null;
  if (!running && !timers.canStart(record)) return null;
  return (
    <button
      type="button"
      draggable={false}
      aria-label={running ? "Остановить таймер" : "Запустить таймер"}
      title={running ? "Остановить таймер" : "Запустить таймер"}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-1.5 text-[11px] font-medium transition-[opacity,color,background-color]",
        running
          ? "bg-primary text-primary-foreground"
          : "text-muted-foreground opacity-0 group-hover/card:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100",
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        timers.toggle(record);
      }}
    >
      {running ? (
        <>
          <TimerElapsed startedAt={running.startedAt} />
          <Square className="size-2.5 fill-current" />
        </>
      ) : (
        <Play className="size-3 fill-current" />
      )}
    </button>
  );
}

function KanbanCard({
  ctx,
  entity,
  record,
  columnId,
  previewFields,
  entities,
  timers,
  dragging,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  ctx: EntityValueContext;
  entity: Entity;
  record: EntityRecord;
  columnId: string;
  previewFields: EntityField[];
  entities: Entity[];
  timers: RecordTimers;
  dragging: boolean;
  onOpen?: () => void;
  onDragStart: (event: DragEvent) => void;
  onDragEnd: () => void;
}) {
  const didDragRef = useRef(false);
  const title = getRecordTitle(ctx, entity, record);
  const metaRows = previewFields.flatMap((field) => {
    const value = formatRecordFieldValue(ctx, entity, record, field);
    if (!value.trim() || value === "—") return [];
    return [{ field, value }];
  });

  return (
    <article
      draggable
      onDragStart={(event) => {
        didDragRef.current = true;
        onDragStart(event);
        event.dataTransfer.effectAllowed = "move";
        const payload = JSON.stringify({
          recordId: record.id,
          fromColumnId: columnId,
        } satisfies KanbanDragPayload);
        event.dataTransfer.setData(KANBAN_MIME, payload);
        // Fallback for browsers that only expose text/* on drop.
        event.dataTransfer.setData("text/plain", payload);
      }}
      onDragEnd={onDragEnd}
      onClick={() => {
        if (didDragRef.current) {
          didDragRef.current = false;
          return;
        }
        if (dragging) return;
        onOpen?.();
      }}
      className={cn(
        "group/card cursor-grab rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-xs transition-[opacity,box-shadow,border-color,transform] active:cursor-grabbing",
        dragging
          ? "opacity-45 shadow-none"
          : "hover:border-foreground/20 hover:shadow-sm",
      )}
    >
      <div className="flex items-start gap-2">
        {onOpen ? (
          <RecordLink
            entityId={entity.id}
            recordId={record.id}
            onNavigate={onOpen}
            onClick={(event) => event.stopPropagation()}
            className="min-w-0 flex-1 text-sm font-semibold tracking-tight break-all text-foreground"
          >
            {title}
          </RecordLink>
        ) : (
          <p className="min-w-0 flex-1 text-sm font-semibold tracking-tight break-all text-foreground">
            {title}
          </p>
        )}
        {timers.enabled ? (
          <KanbanTimerButton record={record} timers={timers} />
        ) : null}
      </div>
      {metaRows.length > 0 ? (
        <div className="mt-1.5 space-y-1">
          {metaRows.map(({ field, value }) => (
            <div key={field.id} className="min-w-0">
              <KanbanCardFieldValue
                ctx={ctx}
                entity={entity}
                record={record}
                field={field}
                value={value}
                entities={entities}
              />
            </div>
          ))}
        </div>
      ) : null}
    </article>
  );
}

function KanbanColumn({
  ctx,
  column,
  groupFieldId,
  records,
  entity,
  previewFields,
  entities,
  timers,
  draggingId,
  dropActive,
  dropDisabled,
  onOpenRecord,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  ctx: EntityValueContext;
  column: EntityKanbanColumn;
  groupFieldId: string;
  records: EntityRecord[];
  entity: Entity;
  previewFields: EntityField[];
  entities: Entity[];
  timers: RecordTimers;
  draggingId: string | null;
  dropActive: boolean;
  /** The dragged card cannot move here (status process). */
  dropDisabled: boolean;
  onOpenRecord?: (record: EntityRecord) => void;
  onDragStart: (recordId: string) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent) => void;
}) {
  const summary = useKanbanColumnSummary(
    ctx,
    entity,
    groupFieldId,
    column.id,
    records,
  );
  const fieldSum = useKanbanColumnFieldSum(ctx, entity, records);
  const color = column.color;
  const columnStyle = color
    ? {
        backgroundColor: dropActive ? `${color}28` : `${color}14`,
        borderColor: dropActive ? `${color}66` : `${color}33`,
      }
    : undefined;

  return (
    <section
      className={cn(
        "flex h-full min-h-72 w-72 shrink-0 flex-col rounded-xl border transition-[border-color,background-color,opacity]",
        color
          ? null
          : dropActive
            ? "border-foreground/25 bg-muted/45"
            : "border-border/70 bg-muted/25",
        dropDisabled && "opacity-45",
      )}
      title={dropDisabled ? "Переход в этот статус недоступен" : undefined}
      style={columnStyle}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <header
        className={cn(
          "flex shrink-0 flex-col gap-1.5 border-b px-3 py-2.5",
          color ? "border-black/5" : "border-border/60",
        )}
        style={color ? { backgroundColor: `${color}22` } : undefined}
      >
        <div className="flex items-center gap-2">
          <h3 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
            {column.label}
          </h3>
          <span
            className={cn(
              "tabular-nums text-[11px]",
              color ? "text-foreground/70" : "text-muted-foreground",
            )}
          >
            {summary}
          </span>
        </div>
        {fieldSum != null ? (
          <div
            className={cn(
              "inline-flex max-w-full self-start truncate rounded-full px-2.5 py-1 text-[11px] font-medium tabular-nums leading-none",
              color
                ? "bg-foreground/12 text-foreground"
                : "bg-foreground/8 text-foreground",
            )}
            title={fieldSum}
          >
            {fieldSum}
          </div>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {records.map((record) => (
          <KanbanCard
            key={record.id}
            ctx={ctx}
            entity={entity}
            record={record}
            columnId={column.id}
            previewFields={previewFields}
            entities={entities}
            timers={timers}
            dragging={draggingId === record.id}
            onOpen={onOpenRecord ? () => onOpenRecord(record) : undefined}
            onDragStart={() => onDragStart(record.id)}
            onDragEnd={onDragEnd}
          />
        ))}
        {records.length === 0 ? (
          <div
            className={cn(
              "flex flex-1 items-center justify-center rounded-lg border border-dashed px-3 py-6 text-center text-xs text-muted-foreground/80",
              dropActive
                ? "border-foreground/20 bg-background/50"
                : "border-transparent",
            )}
          >
            Перетащите сюда
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function EntityKanbanView({
  entity,
  ddsHiddenRecordIds,
  hiddenFilterFieldIds,
  title,
  onOpenRecord,
}: EntityKanbanViewProps) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  // Контекст значений из серверных ячеек (B-06).
  const [showHidden, setShowHidden] = useState(false);
  const { requestListChange, dialog: listChangeDialog } = useRecordListChange();
  const timers = useRecordTimers(entity);
  const groupFields = getEntityKanbanGroupFields(entity);
  const activeFieldId = resolveEntityKanbanFieldId(
    entity.fields,
    entity.kanbanFieldId,
  );
  const groupField =
    groupFields.find((field) => field.id === activeFieldId) ?? null;
  const showFilters = entity.kanbanShowFilters !== false;

  const { search, setSearch, filters, setFilters } =
    usePersistedEntityBrowseFilters(entityBrowseFilterStorageKeys(entity.id));
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropColumnId, setDropColumnId] = useState<string | null>(null);

  const filterFields = useMemo(
    () =>
      applyHiddenBrowseFilterFields(
        getEntityBrowseFilterFields(entity, role),
        hiddenFilterFieldIds,
      ),
    [entity, hiddenFilterFieldIds, role],
  );

  // Поиск и фильтры — на сервере: маппим в ErFilter (B-06).
  const [debouncedSearch, setDebouncedSearch] = useState(search.trim());
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const erFilters = useMemo(
    () => filtersToEr(filters, filterFields),
    [filters, filterFields],
  );

  // Скрытые опции списков — из определения (не из стора).
  const hiddenListOptionIds = useMemo(() => {
    const map = getEntityHiddenListOptionIds(entity, entities);
    const out: Record<string, string[]> = {};
    for (const [fieldId, ids] of map) {
      const list = [...ids];
      if (list.length > 0) out[fieldId] = list;
    }
    return out;
  }, [entity, entities]);

  const page = useErRecordsPage(entity.id, {
    search: debouncedSearch || null,
    filters: erFilters.length > 0 ? erFilters : undefined,
    limit: 1000,
    showHidden: showHidden || undefined,
    hiddenOptionIds:
      Object.keys(hiddenListOptionIds).length > 0
        ? hiddenListOptionIds
        : undefined,
    excludeRecordIds:
      ddsHiddenRecordIds && ddsHiddenRecordIds.size > 0
        ? [...ddsHiddenRecordIds]
        : undefined,
  });

  const records = useMemo(
    () => (page.data ? page.data.items.map(toEntityRecord) : []),
    [page.data],
  );
  const valueContext = useErDisplayValueContext(
    page.data ? [{ kind: "page", entityId: entity.id, data: page.data }] : null,
    page.data?.labels ?? null,
  );

  // Поле-связь: колонки из серверного пикера (useErOptions), не из стора.
  const relationTargetId =
    groupField?.type === "relation"
      ? getEntityRelationTargetId(groupField)
      : null;
  const columnOptions = useErOptions(relationTargetId, { limit: 100 });
  const relationColumns = useMemo(
    () =>
      columnOptions.data?.items.map((item) => ({
        id: item.id,
        label: item.label,
      })) ?? null,
    [columnOptions.data],
  );

  const hiddenColumnIds = groupField
    ? hiddenListOptionIds[groupField.id]
    : undefined;
  const columns = useMemo(() => {
    if (!groupField) return [];
    // Поле-список: колонки из определения (getEntityKanbanColumns).
    // Поле-связь: колонки из серверного пикера.
    const base =
      groupField.type === "relation" && relationColumns
        ? relationColumns.map((c) => ({ id: c.id, label: c.label }))
        : getEntityKanbanColumns(groupField, entities);
    const known = new Set(base.map((c) => c.id));
    const orphans: EntityKanbanColumn[] = [];
    for (const record of records) {
      const columnId = getEntityRecordKanbanColumnId(
        groupField,
        record.values[groupField.id],
      );
      if (known.has(columnId)) continue;
      known.add(columnId);
      orphans.push({ id: columnId, label: "Недоступно" });
    }
    const empty = base.find((c) => c.id === ENTITY_KANBAN_EMPTY_COLUMN_ID);
    const rest = base.filter((c) => c.id !== ENTITY_KANBAN_EMPTY_COLUMN_ID);
    const all = empty ? [empty, ...rest, ...orphans] : [...rest, ...orphans];
    return all.filter((c) => !hiddenColumnIds?.includes(c.id));
  }, [groupField, relationColumns, entities, records, hiddenColumnIds]);

  const recordsByColumn = useMemo(() => {
    const map = new Map<string, EntityRecord[]>();
    if (!groupField) return map;
    for (const column of columns) {
      map.set(column.id, []);
    }
    for (const record of records) {
      const columnId = getEntityRecordKanbanColumnId(
        groupField,
        record.values[groupField.id],
      );
      const bucket = map.get(columnId);
      if (bucket) {
        bucket.push(record);
      } else {
        map.get(ENTITY_KANBAN_EMPTY_COLUMN_ID)?.push(record);
      }
    }
    return map;
  }, [columns, records, groupField]);
  const previewFields = groupField
    ? resolveEntityKanbanCardFields(entity, groupField.id)
    : [];
  const hiddenCount = page.data?.total.hidden ?? 0;
  const showHiddenBar = hiddenCount > 0 || showHidden;
  function moveRecord(recordId: string, toColumnId: string) {
    if (!groupField) return;
    if (!canField(role, entity.id, groupField.id, "edit")) return;
    // Текущее значение поля-группировки берём из загруженных строк (B-06):
    // повторное чтение getEntityRecordById не нужно.
    const record = records.find((item) => item.id === recordId);
    if (!record) return;

    const fromColumnId = getEntityRecordKanbanColumnId(
      groupField,
      record.values[groupField.id],
    );
    if (fromColumnId === toColumnId) return;

    const nextValue = serializeEntityKanbanColumnValue(groupField, toColumnId);
    if (groupField.type === "list") {
      void requestListChange(entity, record, groupField, nextValue);
      return;
    }
    void updateEntityRecord(entity.id, recordId, {
      [groupField.id]: nextValue,
    });
  }

  if (!groupField) {
    return (
      <EmptyState
        icon={<Columns3 className="size-5" aria-hidden />}
        title="Канбан недоступен"
        description={`Добавьте поле «Список» (один выбор) или «Связь», чтобы группировать «${title}» по колонкам.`}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {showHiddenBar ? (
        <HiddenRecordsBar
          count={hiddenCount}
          showHidden={showHidden}
          onToggle={setShowHidden}
        />
      ) : null}
      {showFilters ? (
        <div className="shrink-0">
          <EntityBrowseFilters
            entity={entity}
            fields={filterFields}
            entities={entities}
            scopeRecords={records}
            search={search}
            onSearchChange={setSearch}
            filters={filters}
            onFiltersChange={setFilters}
          />
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-1">
        {columns.map((column) => (
          <KanbanColumn
            ctx={valueContext}
            key={column.id}
            timers={timers}
            column={column}
            groupFieldId={groupField.id}
            records={recordsByColumn.get(column.id) ?? []}
            entity={entity}
            previewFields={previewFields}
            entities={entities}
            draggingId={draggingId}
            dropActive={dropColumnId === column.id}
            dropDisabled={false}
            onOpenRecord={onOpenRecord}
            onDragStart={setDraggingId}
            onDragEnd={() => {
              setDraggingId(null);
              setDropColumnId(null);
            }}
            onDragOver={(event) => {
              if (!hasKanbanMime(event)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropColumnId(column.id);
            }}
            onDragLeave={() => {
              setDropColumnId((current) =>
                current === column.id ? null : current,
              );
            }}
            onDrop={async (event) => {
              event.preventDefault();
              setDropColumnId(null);
              setDraggingId(null);
              const payload = parseDragPayload(event);
              if (!payload) return;
              await moveRecord(payload.recordId, column.id);
            }}
          />
        ))}
      </div>
      {listChangeDialog}
      {timers.dialog}
    </div>
  );
}
