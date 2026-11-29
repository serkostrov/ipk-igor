import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChartGantt, ChevronDown, ChevronRight } from "lucide-react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  isWeekendDayNumber,
  todayIsoDate,
  toDayNumber,
} from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import { DatePicker } from "@/shared/ui/date-picker";
import {
  formatEntityDecimalTotal,
  formatEntityFieldScalarValue,
  formatRecordFieldValue,
  getEntityFieldValueKind,
  getEntityListOption,
  getEntityTimelineDates,
  getEntityTimelineSetup,
  getRecordFieldIds,
  getRecordFieldNumber,
  resolveEntityListFieldOptions,
  resolveRelationRecordLabel,
  useEntityConfig,
  useEntityValueContext,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import {
  buildTimelineGroups,
  timelineItemInColumn,
  type TimelineGroup,
  type TimelineItem,
  type TimelineSegment,
} from "@/pages/entity/lib/timeline-layout";
import {
  EntityBrowseFilters,
  getEntityBrowseFilterFields,
  recordMatchesFilters,
  recordMatchesSearch,
  type EntityFiltersState,
} from "@/pages/entity/ui/EntityBrowseFilters";
import { TimelineGroupRecordsDialog } from "@/pages/entity/ui/TimelineGroupRecordsDialog";
import { moneyOrDash } from "../../deal-card/model/format";
import { DdsWalletTimelineSection } from "../../dds/wallet-summary/timeline-section";
import { resolveDdsWalletSummarySetup } from "../../dds/wallet-summary/model";
import {
  getCalendarArticleGroupField,
  type PaymentCalendarSources,
} from "../match";
import {
  buildGraphColumns,
  findGraphColumn,
  type GraphScale,
} from "../model/graph";
import { STATUS_COLORS, STATUS_VIEW } from "../model/labels";
import { summarizePlanCell } from "../model/plan-graph";
import { createPlanRecordFactory } from "../model/plan-records";
import type { CalendarReceipt, PaymentRow } from "../model/types";
import { GraphCellDetails, type GraphCellSelection } from "./GraphCellDetails";
import { CalendarSection } from "./CalendarSection";
import type { OpenRecord } from "./types";

const ROW_HEIGHT = 28;
const HEADER_ROW = 24;
const LIST_WIDTH = 280;
/** Wide enough for a «план | факт» pair of sums like «1 225 000». */
const COLUMN_WIDTH = 140;
const DEFAULT_CELL_COLOR = "#3b82f6";
const FACT_COLOR = "#10b981";
const ROW_LABEL_CLASS =
  "text-[11px] font-normal leading-none tracking-normal normal-case";
const LABEL_STICKY_CLASS =
  "sticky left-0 z-10 flex h-full shrink-0 items-center gap-1.5 border-r border-border pr-2 text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]";
const EMPTY_GROUPS: TimelineGroup[] = [];
const EMPTY_RECORD_IDS: readonly string[] = [];

function filtersWithoutField(
  filters: EntityFiltersState,
  fieldId: string,
): EntityFiltersState {
  if (!(fieldId in filters)) return filters;
  const next = { ...filters };
  delete next[fieldId];
  return next;
}

type DisplayRow = {
  key: string;
  label: string;
  depth: number;
  expandable: boolean;
  collapsed: boolean;
  /** Background of the whole row (cluster / split colors). */
  tint?: string;
  /** Muted row («Без значения»). */
  empty?: boolean;
  onLabelClick?: () => void;
  renderCell: (column: TimelineSegment) => ReactNode;
};

function CellValue({
  label,
  color,
  title,
  onClick,
}: {
  label: string;
  color: string;
  title?: string;
  onClick?: () => void;
}) {
  const className = cn(
    "flex size-full min-w-0 items-center justify-center border-0 px-1.5 text-center text-[11px] leading-none font-normal tabular-nums outline-none",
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

/**
 * Graph of the payment calendar — the DDS graph (same grouping, filters,
 * wallet balances, drill-down) with both plan and fact on each row.
 */
export function PaymentGraph({
  entity,
  sources,
  records,
  rows,
  receiptsById,
  today,
  scale,
  onOpenRecord,
  onReceive,
}: {
  /** The ДДС operations entity. */
  entity: Entity;
  sources: PaymentCalendarSources;
  /** ДДС operations visible to the user. */
  records: readonly EntityRecord[];
  rows: readonly PaymentRow[];
  receiptsById: ReadonlyMap<string, CalendarReceipt>;
  today: string;
  scale: GraphScale;
  onOpenRecord?: OpenRecord;
  onReceive?: (row: PaymentRow) => void;
}) {
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const setup = useMemo(() => getEntityTimelineSetup(entity), [entity]);
  const [collapsedKeys, setCollapsedKeys] = useState(() => new Set<string>());
  /** Cluster / split collapse by default open; «Строки» hierarchy default closed. */
  const [expandedRowKeys, setExpandedRowKeys] = useState(
    () => new Set<string>(),
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledWindow = useRef<string | null>(null);
  const [focusDate, setFocusDate] = useState(todayIsoDate);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<EntityFiltersState>({});
  const [selection, setSelection] = useState<GraphCellSelection | null>(null);
  const [browse, setBrowse] = useState<{
    recordIds: string[];
    title: string;
    cellLabel: string;
  } | null>(null);

  const filterFields = useMemo(
    () => getEntityBrowseFilterFields(entity),
    [entity],
  );

  const filteredRecords = useMemo(
    () =>
      records.filter(
        (record) =>
          recordMatchesSearch(valueContext, entity, record, search) &&
          recordMatchesFilters(
            valueContext,
            entity,
            record,
            filterFields,
            filters,
          ),
      ),
    [entity, filterFields, filters, records, search, valueContext],
  );

  const planRecordOf = useMemo(
    () => createPlanRecordFactory(entity, sources, setup, entities),
    [entity, sources, setup, entities],
  );
  const articleGroupField = getCalendarArticleGroupField(
    entity,
    sources.article,
    setup,
    entities,
  );
  const { plansById, planRecords, planArticleIds } = useMemo(() => {
    const plansById = new Map<string, PaymentRow>();
    const planRecords: EntityRecord[] = [];
    const planArticleIds = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.dueDate) continue;
      const record = planRecordOf(row);
      if (
        !recordMatchesSearch(valueContext, entity, record, search) ||
        !recordMatchesFilters(
          valueContext,
          entity,
          record,
          filterFields,
          filters,
        )
      )
        continue;
      plansById.set(record.id, row);
      planRecords.push(record);
      if (articleGroupField?.type === "lookup" && row.stage.articleId) {
        planArticleIds.set(record.id, [row.stage.articleId]);
      }
    }
    return { plansById, planRecords, planArticleIds };
  }, [
    rows,
    planRecordOf,
    valueContext,
    entity,
    search,
    filterFields,
    filters,
    articleGroupField,
  ]);

  const factRecords = useMemo(
    () =>
      filteredRecords.filter((record) => {
        const receipt = receiptsById.get(record.id);
        return !receipt || receipt.date <= today;
      }),
    [filteredRecords, receiptsById, today],
  );
  const factIds = useMemo(
    () => new Set(factRecords.map((record) => record.id)),
    [factRecords],
  );

  const walletSetup = useMemo(
    () => resolveDdsWalletSummarySetup(entity, entities),
    [entity, entities],
  );
  const walletHistoryRecords = useMemo(() => {
    if (!walletSetup) return [];
    const historyFilters = filtersWithoutField(
      filters,
      walletSetup.cashFlow.dateFieldId,
    );
    return records.filter(
      (record) =>
        recordMatchesSearch(valueContext, entity, record, search) &&
        recordMatchesFilters(
          valueContext,
          entity,
          record,
          filterFields,
          historyFilters,
        ),
    );
  }, [
    walletSetup,
    entity,
    filterFields,
    filters,
    records,
    search,
    valueContext,
  ]);

  const groupsValue = useAsyncValue(
    () =>
      setup
        ? buildTimelineGroups(
            valueContext,
            entity,
            setup,
            [...factRecords, ...planRecords],
            planArticleIds,
          )
        : Promise.resolve<TimelineGroup[]>([]),
    [entity, factRecords, planArticleIds, planRecords, setup, valueContext],
  );
  const groups =
    groupsValue.status === "ready" ? groupsValue.value : EMPTY_GROUPS;

  const columns = useMemo(() => {
    const dates: string[] = [];
    if (setup) {
      for (const record of factRecords) {
        const range = getEntityTimelineDates(setup, record);
        if (range) dates.push(range.start, range.end);
      }
    }
    for (const row of plansById.values()) {
      if (row.dueDate) dates.push(row.dueDate);
    }
    return buildGraphColumns(scale, dates, focusDate);
  }, [scale, focusDate, setup, factRecords, plansById]);

  const showBand = scale === "day" || scale === "week";
  const headerHeight = HEADER_ROW * (showBand ? 3 : 2);
  const chartWidth = columns.length * COLUMN_WIDTH;

  useEffect(() => {
    const windowKey = `${scale}:${focusDate}:${columns[0]?.key ?? ""}`;
    if (scrolledWindow.current === windowKey || columns.length === 0) return;
    const root = scrollRef.current;
    const focusColumn = findGraphColumn(columns, focusDate);
    if (!root || !focusColumn) return;
    root.scrollLeft = Math.max(
      0,
      LIST_WIDTH +
        columns.indexOf(focusColumn) * COLUMN_WIDTH -
        Math.max(root.clientWidth * 0.35, COLUMN_WIDTH * 2),
    );
    scrolledWindow.current = windowKey;
  }, [columns, focusDate, scale]);

  function toggle(setter: typeof setCollapsedKeys, key: string) {
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function cellColor(record: EntityRecord) {
    const field = setup?.colorField;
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

  function cellLabel(record: EntityRecord) {
    const field = setup?.labelField;
    if (!field) return recordTitle(record);
    const text = formatRecordFieldValue(valueContext, entity, record, field);
    return text === "—" ? recordTitle(record) : text;
  }

  const labelField = setup?.labelField;
  const numericLabel =
    labelField &&
    getEntityFieldValueKind(entity, labelField, valueContext.entities) ===
      "number"
      ? labelField
      : null;

  function factCellLabel(items: TimelineItem[]) {
    if (numericLabel) {
      let sum: number | null = null;
      for (const { record } of items) {
        const value = getRecordFieldNumber(
          valueContext,
          entity,
          record,
          numericLabel,
        );
        if (value != null) sum = (sum ?? 0) + value;
      }
      if (sum == null) return null;
      const formatted = formatEntityFieldScalarValue(numericLabel, String(sum));
      return formatted === "—" ? null : formatted;
    }
    if (items.length === 1) return cellLabel(items[0]!.record);
    return items.length > 0 ? String(items.length) : null;
  }

  function renderPaymentCell(
    items: TimelineItem[],
    column: TimelineSegment,
    label: string,
    factColor?: string,
  ) {
    const planRows: PaymentRow[] = [];
    const facts: TimelineItem[] = [];
    for (const item of items) {
      if (!timelineItemInColumn(item, column)) continue;
      const plan = plansById.get(item.record.id);
      if (plan) planRows.push(plan);
      else if (factIds.has(item.record.id)) facts.push(item);
    }

    const plan = summarizePlanCell(planRows);
    const fact = factCellLabel(facts);
    if (!plan && !fact) return null;
    return (
      <div className="flex size-full">
        <div className="flex w-1/2 min-w-0 items-stretch border-r border-border/30">
          {plan ? (
            <CellValue
              label={formatEntityDecimalTotal(plan.amount)}
              color={STATUS_COLORS[plan.status]}
              title={`План: ${moneyOrDash(plan.amount)} · ${STATUS_VIEW[plan.status].label}`}
              onClick={() =>
                setSelection({ rows: planRows, label, period: column.label })
              }
            />
          ) : null}
        </div>
        <div className="flex w-1/2 min-w-0 items-stretch">
          {fact ? (
            <CellValue
              label={fact}
              color={factColor ?? cellColor(facts[0]!.record)}
              title={`Факт: ${fact}`}
              onClick={() =>
                setBrowse({
                  recordIds: facts.map((item) => item.record.id),
                  title: label,
                  cellLabel: fact,
                })
              }
            />
          ) : null}
        </div>
      </div>
    );
  }

  const displayRows: DisplayRow[] = [];

  function appendRecordRow(item: TimelineItem, depth: number) {
    const { record } = item;
    const plan = plansById.get(record.id);
    if (!plan && !factIds.has(record.id)) return;
    const label = plan
      ? [plan.stage.contract?.name, plan.stage.name].filter(Boolean).join(" · ")
      : recordTitle(record);
    const recordEntityId = plan ? sources.stage?.id : entity.id;
    displayRows.push({
      key: record.id,
      label,
      depth,
      expandable: false,
      collapsed: false,
      onLabelClick: recordEntityId
        ? () => onOpenRecord?.(recordEntityId, plan?.stage.id ?? record.id)
        : undefined,
      renderCell: (column) => renderPaymentCell([item], column, label),
    });
  }

  function appendGroup(group: TimelineGroup) {
    if (!setup?.groupField) {
      for (const item of group.items) appendRecordRow(item, group.depth);
      return;
    }
    const hasChildren = group.children.length > 0;
    const isCollapsed =
      hasChildren &&
      (group.kind === "row"
        ? !expandedRowKeys.has(group.key)
        : collapsedKeys.has(group.key));
    const empty = group.optionId === "__none__";
    const tint =
      !empty &&
      group.color &&
      (group.kind === "cluster" || group.kind === "split")
        ? `${group.color}22`
        : undefined;
    const factColor =
      group.kind === "row"
        ? undefined
        : empty
          ? "#94a3b8"
          : (group.color ?? DEFAULT_CELL_COLOR);
    const onlyRecord =
      !hasChildren && group.items.length === 1 ? group.items[0]!.record : null;
    displayRows.push({
      key: `group-${group.key}`,
      label: group.label,
      depth: group.depth,
      expandable: hasChildren,
      collapsed: isCollapsed,
      tint,
      empty,
      onLabelClick: hasChildren
        ? () =>
            toggle(
              group.kind === "row" ? setExpandedRowKeys : setCollapsedKeys,
              group.key,
            )
        : onlyRecord && factIds.has(onlyRecord.id)
          ? () => onOpenRecord?.(entity.id, onlyRecord.id)
          : undefined,
      renderCell: (column) =>
        renderPaymentCell(group.items, column, group.label, factColor),
    });
    if (!isCollapsed) {
      for (const child of group.children) appendGroup(child);
    }
  }
  for (const group of groups) appendGroup(group);
  if (!setup) {
    for (const record of planRecords) {
      const date = plansById.get(record.id)?.dueDate;
      const day = date ? toDayNumber(date) : null;
      appendRecordRow({ record, start: day, end: day }, 0);
    }
  }

  const todayDay = toDayNumber(today);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        <CalendarSection
          title="Фильтры"
          storageKey="payment-calendar:graph-filters-open"
          defaultOpen
          className="min-w-0 flex-1"
        >
          <EntityBrowseFilters
            entity={entity}
            fields={filterFields}
            entities={entities}
            search={search}
            onSearchChange={setSearch}
            filters={filters}
            onFiltersChange={setFilters}
          />
        </CalendarSection>
        <DatePicker
          aria-label="Перейти к дате графика"
          value={focusDate}
          onChange={(date) => setFocusDate(date || todayIsoDate())}
        />
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="size-2.5 rounded-sm"
            style={{ backgroundColor: `${DEFAULT_CELL_COLOR}66` }}
          />
          План (цвет — статус платежа)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="size-2.5 rounded-sm"
            style={{ backgroundColor: `${FACT_COLOR}66` }}
          />
          Факт — операции ДДС
        </span>
        {!setup ? (
          <span className="inline-flex items-center gap-1.5">
            <ChartGantt className="size-3" aria-hidden />
            График ДДС не настроен — фактические операции ДДС не показаны.
          </span>
        ) : null}
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs"
      >
        <div className="relative" style={{ width: LIST_WIDTH + chartWidth }}>
          <div
            className="sticky top-0 z-20 flex border-b border-border bg-card"
            style={{ height: headerHeight }}
          >
            <div
              className="sticky left-0 z-30 flex h-full shrink-0 items-center border-r border-border bg-card px-3 text-[11px] leading-none font-semibold tracking-wide text-muted-foreground uppercase shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]"
              style={{ width: LIST_WIDTH }}
            >
              Записи
            </div>
            <div className="relative shrink-0" style={{ width: chartWidth }}>
              {showBand
                ? columns.map((column, index) =>
                    index > 0 &&
                    columns[index - 1]!.band === column.band ? null : (
                      <div
                        key={`band-${column.key}`}
                        className="absolute top-0 flex items-center border-l border-border/70 px-2 text-[11px] font-medium text-foreground/80"
                        style={{
                          left: index * COLUMN_WIDTH,
                          height: HEADER_ROW,
                        }}
                      >
                        <span className="truncate">{column.band}</span>
                      </div>
                    ),
                  )
                : null}
              {columns.map((column, index) => (
                <div
                  key={column.key}
                  className={cn(
                    "absolute flex items-center justify-center border-l border-border/60 text-[11px] text-muted-foreground tabular-nums",
                    showBand && "border-t",
                    scale === "day" &&
                      isWeekendDayNumber(column.start) &&
                      "bg-muted/50",
                    todayDay != null &&
                      todayDay >= column.start &&
                      todayDay < column.start + column.days &&
                      "font-semibold text-foreground",
                  )}
                  style={{
                    top: showBand ? HEADER_ROW : 0,
                    left: index * COLUMN_WIDTH,
                    width: COLUMN_WIDTH,
                    height: HEADER_ROW * 2,
                  }}
                >
                  <div className="flex size-full flex-col text-center">
                    <span className="flex flex-1 items-center justify-center">
                      {column.label}
                    </span>
                    <div className="grid flex-1 grid-cols-2 items-stretch border-t border-border/50 text-[10px] font-normal text-muted-foreground">
                      <span className="flex items-center justify-center border-r border-border/30">
                        План
                      </span>
                      <span className="flex items-center justify-center">
                        Факт
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="relative">
            {walletSetup ? (
              <DdsWalletTimelineSection
                splitPlanFact
                entity={entity}
                historyRecords={walletHistoryRecords}
                columns={columns}
                listWidth={LIST_WIDTH}
                chartWidth={chartWidth}
                columnWidth={COLUMN_WIDTH}
                rowHeight={ROW_HEIGHT}
                isWeekendColumn={
                  scale === "day"
                    ? (column) => isWeekendDayNumber(column.start)
                    : undefined
                }
              />
            ) : null}
            {displayRows.map((row) => (
              <div
                key={row.key}
                className={cn(
                  "flex shrink-0 border-b border-border/50",
                  row.empty && "bg-muted/80",
                )}
                style={{ height: ROW_HEIGHT, backgroundColor: row.tint }}
              >
                <button
                  type="button"
                  className={cn(
                    LABEL_STICKY_CLASS,
                    ROW_LABEL_CLASS,
                    row.empty
                      ? "bg-muted text-muted-foreground"
                      : "bg-card text-foreground",
                    row.onLabelClick && "hover:bg-muted/40",
                  )}
                  style={{
                    width: LIST_WIDTH,
                    paddingLeft: 8 + row.depth * 14,
                    ...(row.tint
                      ? {
                          backgroundImage: `linear-gradient(${row.tint}, ${row.tint})`,
                        }
                      : {}),
                  }}
                  aria-expanded={row.expandable ? !row.collapsed : undefined}
                  title={row.label}
                  onClick={row.onLabelClick}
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
                  <span className="min-w-0 flex-1 truncate leading-none">
                    {row.label}
                  </span>
                </button>
                <div
                  className="flex h-full shrink-0"
                  style={{ width: chartWidth }}
                >
                  {columns.map((column) => (
                    <div
                      key={column.key}
                      className={cn(
                        "flex h-full items-stretch border-l border-border/40 p-0",
                        scale === "day" &&
                          isWeekendDayNumber(column.start) &&
                          !row.tint &&
                          "bg-muted/30",
                      )}
                      style={{ width: COLUMN_WIDTH }}
                    >
                      {row.renderCell(column)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {displayRows.length === 0 && !walletSetup ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                Нет данных для графика.
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {selection && (
        <GraphCellDetails
          selection={selection}
          onClose={() => setSelection(null)}
          entity={entity}
          stageEntityId={sources.stage?.id}
          planRecordOf={planRecordOf}
          onOpenRecord={onOpenRecord}
          onReceive={onReceive}
        />
      )}
      <TimelineGroupRecordsDialog
        open={browse != null && browse.recordIds.length > 0}
        onOpenChange={(open) => {
          if (!open) setBrowse(null);
        }}
        entity={entity}
        recordIds={browse?.recordIds ?? EMPTY_RECORD_IDS}
        visibleRecords={factRecords}
        groupLabel={browse?.title ?? ""}
        cellLabel={browse?.cellLabel}
      />
    </div>
  );
}
