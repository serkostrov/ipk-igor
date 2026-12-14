import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartGantt, ChevronDown, ChevronRight } from "lucide-react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { RecordLink } from "@/shared/ui/app-location-link";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { isWeekendDayNumber } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import {
  formatEntityFieldScalarValue,
  formatRecordFieldValue,
  getEntityFieldValueKind,
  getEntityListOption,
  getEntityTimelineRowsLabel,
  getEntityTimelineSetup,
  getRecordFieldIds,
  getRecordFieldNumber,
  resolveEntityListFieldOptions,
  resolveRelationRecordLabel,
  useEntityConfig,
  type Entity,
  type EntityField,
  type EntityRecord,
} from "@/entities/entity";
import {
  buildTimelineGroups,
  getTimelineColumns,
  getTimelineMonths,
  getTimelineRange,
  parseTimelineScale,
  TIMELINE_COLUMN_WIDTH,
  timelineItemInColumn,
  type TimelineGroup,
  type TimelineGroupKind,
  type TimelineItem,
  type TimelineScale,
  type TimelineSegment,
} from "../lib/timeline-layout";
import { useCurrentRole, useDisplayValueContext } from "@/entities/access";
import {
  applyHiddenBrowseFilterFields,
  EntityBrowseFilters,
  entityBrowseFilterStorageKeys,
  getEntityBrowseFilterFields,
  recordMatchesFilters,
  recordMatchesSearch,
  roleHiddenFieldIds,
  usePersistedEntityBrowseFilters,
} from "./EntityBrowseFilters";
import { TimelineGroupRecordsDialog } from "./TimelineGroupRecordsDialog";

/** Stable identity for the loading fallback so downstream memos don't churn. */
const EMPTY_TIMELINE_GROUPS: TimelineGroup[] = [];

const ROW_HEIGHT = 28;
const HEADER_ROW = 24;
const LIST_WIDTH = 280;
const DEFAULT_CELL_COLOR = "#3b82f6";
const ROW_LABEL_CLASS =
  "text-[11px] font-normal leading-none tracking-normal normal-case";

const SCALE_LABELS: Record<TimelineScale, string> = {
  day: "День",
  week: "Неделя",
  month: "Месяц",
  year: "Год",
};

/** Compact day/week/month/year switch for the page header description row. */
export function TimelineScaleTabs({
  value,
  onChange,
  className,
}: {
  value: TimelineScale;
  onChange: (value: TimelineScale) => void;
  className?: string;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const parsed = parseTimelineScale(next);
        if (parsed) onChange(parsed);
      }}
      className={cn("gap-0", className)}
    >
      <TabsList variant="line" className="!h-auto gap-3 bg-transparent p-0">
        {(Object.keys(SCALE_LABELS) as TimelineScale[]).map((option) => (
          <TabsTrigger
            key={option}
            value={option}
            className="h-5 rounded-none px-0 py-0 text-[11px] leading-5 font-normal text-muted-foreground shadow-none after:bottom-0 data-active:bg-transparent data-active:text-foreground data-active:shadow-none"
          >
            {SCALE_LABELS[option]}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

type TimelineRow =
  | {
      kind: "group";
      key: string;
      label: string;
      color: string | null;
      groupKind: TimelineGroupKind;
      empty: boolean;
      count: number;
      collapsed: boolean;
      expandable: boolean;
      depth: number;
      items: TimelineItem[];
    }
  | { kind: "item"; item: TimelineItem; depth: number };

function CellValue({
  label,
  color,
  muted,
  onClick,
  title,
}: {
  label: string;
  color: string;
  muted?: boolean;
  onClick?: () => void;
  title?: string;
}) {
  const className = cn(
    "flex size-full min-w-0 items-center justify-center border-0 px-1.5 text-center text-[11px] font-normal leading-none tabular-nums outline-none",
    muted && "opacity-90",
    onClick &&
      "cursor-pointer hover:brightness-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
  );
  const style = {
    backgroundColor: `${color}28`,
    color: "var(--foreground)",
  } as const;

  if (onClick) {
    return (
      <button
        type="button"
        className={className}
        style={style}
        title={title}
        onClick={onClick}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    );
  }

  return (
    <span className={className} style={style} title={title}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </span>
  );
}

export function EntityTimelineView({
  entity,
  records,
  scale,
  onOpenRecord,
  onConfigure,
  headerSlot,
  className,
  hiddenFilterFieldIds,
}: {
  entity: Entity;
  records: EntityRecord[];
  scale: TimelineScale;
  onOpenRecord?: (record: EntityRecord) => void;
  /** Opens timeline settings from the empty state. */
  onConfigure?: () => void;
  /** Optional chrome above the grid (below filters). */
  headerSlot?: ReactNode;
  className?: string;
  /** Personal prefs: host field ids hidden from the filter bar. */
  hiddenFilterFieldIds?: ReadonlySet<string>;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const valueContext = useDisplayValueContext(entity);
  const setup = useMemo(() => getEntityTimelineSetup(entity), [entity]);
  /** Cluster / split: collapsed when present (default expanded). */
  const [collapsedClusterIds, setCollapsedClusterIds] = useState(
    () => new Set<string>(),
  );
  /** Belonging / nested «Строки»: expanded when present (default collapsed). */
  const [expandedRowIds, setExpandedRowIds] = useState(() => new Set<string>());
  const scrollRef = useRef<HTMLDivElement>(null);
  const didScrollToToday = useRef(false);
  const listWidth = LIST_WIDTH;
  const { search, setSearch, filters, setFilters } =
    usePersistedEntityBrowseFilters(entityBrowseFilterStorageKeys(entity.id));
  const [browse, setBrowse] = useState<{
    recordIds: string[];
    title: string;
    cellLabel: string;
  } | null>(null);

  const hiddenFieldIds = useMemo(
    () => roleHiddenFieldIds(role, entity),
    [entity, role],
  );
  const filterFields = useMemo(
    () =>
      applyHiddenBrowseFilterFields(
        getEntityBrowseFilterFields(entity, role),
        hiddenFilterFieldIds,
      ),
    [entity, hiddenFilterFieldIds, role],
  );

  const filteredRecords = useMemo(
    () =>
      records.filter(
        (record) =>
          recordMatchesSearch(
            valueContext,
            entity,
            record,
            search,
            hiddenFieldIds,
          ) &&
          recordMatchesFilters(
            valueContext,
            entity,
            record,
            filterFields,
            filters,
          ),
      ),
    [
      entity,
      filterFields,
      filters,
      hiddenFieldIds,
      records,
      search,
      valueContext,
    ],
  );

  const groupsValue = useAsyncValue(
    () =>
      setup
        ? buildTimelineGroups(valueContext, entity, setup, filteredRecords)
        : Promise.resolve<TimelineGroup[]>([]),
    [entity, filteredRecords, setup, valueContext],
  );
  const groups =
    groupsValue.status === "ready" ? groupsValue.value : EMPTY_TIMELINE_GROUPS;
  const range = useMemo(() => getTimelineRange(groups, scale), [groups, scale]);
  const columns = useMemo(
    () => getTimelineColumns(scale, range),
    [scale, range],
  );
  const monthBands = useMemo(() => {
    // Month / year columns are the header themselves — no secondary band.
    if (scale === "month" || scale === "year") return [];
    return getTimelineMonths(range);
  }, [scale, range]);

  useEffect(() => {
    didScrollToToday.current = false;
  }, [entity.id, scale]);

  useEffect(() => {
    if (didScrollToToday.current || columns.length === 0) return;
    const root = scrollRef.current;
    if (!root) return;
    const todayIndex = columns.findIndex(
      (column) =>
        range.today >= column.start && range.today < column.start + column.days,
    );
    if (todayIndex < 0) return;
    const target =
      listWidth +
      todayIndex * TIMELINE_COLUMN_WIDTH -
      Math.max(root.clientWidth * 0.35, TIMELINE_COLUMN_WIDTH * 2);
    root.scrollLeft = Math.max(0, target);
    didScrollToToday.current = true;
  }, [columns, listWidth, range.today]);

  if (!setup) {
    return (
      <div
        className={cn(
          "flex min-h-72 flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card/40 px-6 py-12 text-center",
          className,
        )}
      >
        <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
          <ChartGantt className="size-5" aria-hidden />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">График не настроен</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            Укажите поля начала и окончания — записи появятся в ячейках по
            датам.
          </p>
        </div>
        {onConfigure ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onConfigure}
          >
            Настроить график
          </Button>
        ) : null}
      </div>
    );
  }

  const timelineSetup = setup;
  const numberLabelField =
    timelineSetup.labelField &&
    getEntityFieldValueKind(
      entity,
      timelineSetup.labelField,
      valueContext.entities,
    ) === "number"
      ? timelineSetup.labelField
      : null;
  const chartWidth = columns.length * TIMELINE_COLUMN_WIDTH;
  const headerHeight = monthBands.length > 0 ? HEADER_ROW * 2 : HEADER_ROW;

  const rows: TimelineRow[] = [];
  function appendGroup(group: TimelineGroup) {
    const hasChildren = group.children.length > 0;
    // Cluster / split / nested «Строки» (table parent hierarchy) expand.
    // Leaf article rows stay aggregates — operations are not listed under them.
    const expandable = hasChildren;
    const isCollapsed =
      expandable &&
      (group.kind === "row"
        ? !expandedRowIds.has(group.key)
        : collapsedClusterIds.has(group.key));
    if (timelineSetup.groupField) {
      rows.push({
        kind: "group",
        key: group.key,
        label: group.label,
        color: group.color,
        groupKind: group.kind,
        empty: group.optionId === "__none__",
        count: group.items.length,
        collapsed: isCollapsed,
        expandable,
        depth: group.depth,
        items: group.items,
      });
    }
    if (isCollapsed) return;
    if (hasChildren) {
      for (const child of group.children) appendGroup(child);
      return;
    }
    // Flat chart (no «Строки»): each record is its own row.
    if (!timelineSetup.groupField) {
      for (const item of group.items) {
        rows.push({ kind: "item", item, depth: group.depth });
      }
    }
  }
  for (const group of groups) appendGroup(group);

  function cellColor(record: EntityRecord) {
    const field = timelineSetup.colorField;
    if (!field) return DEFAULT_CELL_COLOR;
    const id = getRecordFieldIds(valueContext, entity, record, field)[0];
    const option = getEntityListOption(
      resolveEntityListFieldOptions(field, valueContext.entities),
      id,
    );
    return option?.color ?? DEFAULT_CELL_COLOR;
  }

  function recordTitle(record: EntityRecord) {
    return resolveRelationRecordLabel(entity, record.id) ?? "Без названия";
  }

  function formatAmount(field: EntityField, value: number) {
    return formatEntityFieldScalarValue(field, String(value));
  }

  function cellLabel(record: EntityRecord) {
    const field = timelineSetup.labelField;
    if (!field) return recordTitle(record);
    const text = formatRecordFieldValue(valueContext, entity, record, field);
    return text === "—" ? recordTitle(record) : text;
  }

  /** Text of a cell with grouped records; its title is the exact amount. */
  function groupCellText(
    items: TimelineItem[],
    column: TimelineSegment,
  ): { label: string; title: string } | null {
    const inColumn = items.filter((item) => timelineItemInColumn(item, column));
    if (inColumn.length === 0) return null;

    const field = numberLabelField;
    if (field) {
      let sum = 0;
      let any = false;
      for (const item of inColumn) {
        const value = getRecordFieldNumber(
          valueContext,
          entity,
          item.record,
          field,
        );
        if (value == null) continue;
        sum += value;
        any = true;
      }
      if (!any) return null;
      const label = formatAmount(field, sum);
      if (label === "—") return null;
      return { label, title: label };
    }

    if (inColumn.length === 1) {
      const label = cellLabel(inColumn[0]!.record);
      return { label, title: label };
    }
    const count = String(inColumn.length);
    return { label: count, title: count };
  }

  function groupCellColor(items: TimelineItem[], column: TimelineSegment) {
    const first = items.find((item) => timelineItemInColumn(item, column));
    return first
      ? cellColor(first.record)
      : timelineSetup.groupField
        ? null
        : DEFAULT_CELL_COLOR;
  }

  function toggleGroup(key: string, kind: TimelineGroupKind) {
    if (kind === "row") {
      setExpandedRowIds((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    setCollapsedClusterIds((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function columnLeft(column: TimelineSegment) {
    const index = columns.findIndex((item) => item.key === column.key);
    return index * TIMELINE_COLUMN_WIDTH;
  }

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-3", className)}>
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
      {headerSlot}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs"
      >
        <div className="relative" style={{ width: listWidth + chartWidth }}>
          <div
            className="sticky top-0 z-20 flex border-b border-border bg-card"
            style={{ height: headerHeight }}
          >
            <div
              className="sticky left-0 z-30 flex h-full shrink-0 items-center border-r border-border bg-card px-3 text-[11px] font-semibold leading-none tracking-wide text-muted-foreground uppercase shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]"
              style={{ width: listWidth }}
            >
              {getEntityTimelineRowsLabel(entity)}
            </div>
            <div className="relative shrink-0" style={{ width: chartWidth }}>
              {monthBands.map((month) => {
                const startIndex = columns.findIndex(
                  (column) =>
                    column.start >= month.start &&
                    column.start < month.start + month.days,
                );
                const endIndex = columns.reduce((last, column, index) => {
                  if (
                    column.start >= month.start &&
                    column.start < month.start + month.days
                  ) {
                    return index;
                  }
                  return last;
                }, -1);
                if (startIndex < 0 || endIndex < 0) return null;
                const width =
                  (endIndex - startIndex + 1) * TIMELINE_COLUMN_WIDTH;
                return (
                  <div
                    key={month.key}
                    className="absolute top-0 flex items-center border-l border-border/70 px-2 text-[11px] font-medium text-foreground/80"
                    style={{
                      left: startIndex * TIMELINE_COLUMN_WIDTH,
                      width,
                      height: HEADER_ROW,
                    }}
                  >
                    <span className="truncate">{month.label}</span>
                  </div>
                );
              })}
              {columns.map((column) => (
                <div
                  key={column.key}
                  className={cn(
                    "absolute flex items-center justify-center border-l border-border/60 text-[11px] text-muted-foreground tabular-nums",
                    monthBands.length > 0 && "border-t",
                    scale === "day" &&
                      isWeekendDayNumber(column.start) &&
                      "bg-muted/50",
                  )}
                  style={{
                    top: monthBands.length > 0 ? HEADER_ROW : 0,
                    left: columnLeft(column),
                    width: TIMELINE_COLUMN_WIDTH,
                    height: HEADER_ROW,
                  }}
                >
                  {column.label}
                </div>
              ))}
            </div>
          </div>

          <div className="relative">
            {rows.map((row) => {
              if (row.kind === "group") {
                const tint =
                  !row.empty &&
                  row.color &&
                  (row.groupKind === "cluster" || row.groupKind === "split")
                    ? `${row.color}22`
                    : undefined;
                const cellTone = row.empty
                  ? "#94a3b8"
                  : (row.color ?? DEFAULT_CELL_COLOR);

                const canOpenGroupRecord =
                  !row.expandable &&
                  row.items.length === 1 &&
                  Boolean(onOpenRecord);

                return (
                  <div
                    key={`group-${row.key}`}
                    className={cn(
                      "flex h-7 shrink-0 border-b border-border/50",
                      row.empty && "bg-muted/80",
                    )}
                    style={{
                      height: ROW_HEIGHT,
                      backgroundColor: tint,
                    }}
                  >
                    <button
                      type="button"
                      data-timeline-row-label
                      className={cn(
                        "sticky left-0 z-10 flex h-full shrink-0 items-center gap-1.5 border-r border-border pr-2 text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]",
                        ROW_LABEL_CLASS,
                        row.empty
                          ? "bg-muted text-muted-foreground"
                          : "bg-card text-foreground",
                        canOpenGroupRecord &&
                          "hover:bg-muted/40 hover:text-foreground",
                      )}
                      style={{
                        width: listWidth,
                        paddingLeft: 8 + row.depth * 14,
                        ...(tint
                          ? {
                              backgroundImage: `linear-gradient(${tint}, ${tint})`,
                            }
                          : {}),
                      }}
                      aria-expanded={
                        row.expandable ? !row.collapsed : undefined
                      }
                      title={row.label}
                      onClick={() => {
                        if (row.expandable) {
                          toggleGroup(row.key, row.groupKind);
                          return;
                        }
                        const only = row.items[0];
                        if (only) onOpenRecord?.(only.record);
                      }}
                    >
                      {row.expandable ? (
                        row.collapsed ? (
                          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                        )
                      ) : (
                        <span className="size-3.5 shrink-0" aria-hidden />
                      )}
                      <span
                        data-timeline-row-label-text
                        className="min-w-0 flex-1 truncate leading-none"
                      >
                        {row.label}
                      </span>
                    </button>
                    <div
                      className="flex h-full shrink-0"
                      style={{ width: chartWidth }}
                    >
                      {columns.map((column) => {
                        const inColumn = row.items.filter((item) =>
                          timelineItemInColumn(item, column),
                        );
                        const cell = groupCellText(row.items, column);
                        const label = cell?.label ?? null;
                        const color =
                          row.groupKind === "row"
                            ? (groupCellColor(row.items, column) ??
                              row.color ??
                              DEFAULT_CELL_COLOR)
                            : cellTone;
                        const openGroupCell =
                          inColumn.length > 0 && label
                            ? () => {
                                setBrowse({
                                  recordIds: inColumn.map(
                                    (item) => item.record.id,
                                  ),
                                  title: row.label,
                                  cellLabel: label,
                                });
                              }
                            : undefined;
                        return (
                          <div
                            key={column.key}
                            className={cn(
                              "flex h-full items-stretch border-l border-border/40 p-0",
                              scale === "day" &&
                                isWeekendDayNumber(column.start) &&
                                !tint &&
                                "bg-muted/30",
                            )}
                            style={{ width: TIMELINE_COLUMN_WIDTH }}
                          >
                            {cell ? (
                              <CellValue
                                label={cell.label}
                                color={color}
                                title={cell.title}
                                onClick={openGroupCell}
                              />
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              const { item } = row;
              const record = item.record;
              const title = recordTitle(record);
              const label = cellLabel(record);
              const color = cellColor(record);

              return (
                <div
                  key={record.id}
                  className="flex h-7 shrink-0 border-b border-border/40"
                  style={{ height: ROW_HEIGHT }}
                >
                  {onOpenRecord ? (
                    <RecordLink
                      entityId={entity.id}
                      recordId={record.id}
                      onNavigate={() => onOpenRecord(record)}
                      className={cn(
                        "sticky left-0 z-10 flex h-full shrink-0 items-center border-r border-border bg-card pr-2 text-left text-muted-foreground shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)] hover:bg-muted/40 hover:text-foreground",
                        ROW_LABEL_CLASS,
                      )}
                      style={{
                        width: listWidth,
                        paddingLeft: 8 + row.depth * 14,
                      }}
                      title={title}
                    >
                      <span className="truncate leading-none">{title}</span>
                    </RecordLink>
                  ) : (
                    <div
                      className={cn(
                        "sticky left-0 z-10 flex h-full shrink-0 items-center border-r border-border bg-card pr-2 text-left text-muted-foreground shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]",
                        ROW_LABEL_CLASS,
                      )}
                      style={{
                        width: listWidth,
                        paddingLeft: 8 + row.depth * 14,
                      }}
                      title={title}
                    >
                      <span className="truncate leading-none">{title}</span>
                    </div>
                  )}
                  <div
                    className="flex h-full shrink-0"
                    style={{ width: chartWidth }}
                  >
                    {columns.map((column) => {
                      const active = timelineItemInColumn(item, column);
                      return (
                        <div
                          key={column.key}
                          className={cn(
                            "flex h-full items-stretch border-l border-border/40 p-0",
                            scale === "day" &&
                              isWeekendDayNumber(column.start) &&
                              "bg-muted/30",
                          )}
                          style={{ width: TIMELINE_COLUMN_WIDTH }}
                        >
                          {active ? (
                            <CellValue
                              label={label}
                              color={color}
                              title={`${title}: ${label}`}
                              onClick={() => onOpenRecord?.(record)}
                            />
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <TimelineGroupRecordsDialog
        open={browse != null && (browse.recordIds.length ?? 0) > 0}
        onOpenChange={(open) => {
          if (!open) setBrowse(null);
        }}
        entity={entity}
        recordIds={browse?.recordIds ?? []}
        groupLabel={browse?.title ?? ""}
        cellLabel={browse?.cellLabel}
      />
    </div>
  );
}
