import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChartGantt, ChevronDown, ChevronRight } from "lucide-react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { isWeekendDayNumber, toDayNumber } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import {
  collectDistinctBrowseFilterValueIds,
  entityBrowseFacetFieldIds,
  formatEntityDecimalTotal,
  getEntityFieldValueKind,
  getEntityListOption,
  getEntityTimelineDates,
  getEntityTimelineSetup,
  getRecordFieldIds,
  resolveEntityListFieldOptions,
  resolveRelationRecordLabel,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { Loader } from "@/shared/ui/loader";
import {
  buildTimelineGroups,
  TIMELINE_COLUMN_WIDTH,
  timelineItemInColumn,
  type TimelineGroup,
  type TimelineItem,
} from "@/pages/entity/lib/timeline-layout";
import {
  EntityBrowseFilters,
  getEntityBrowseFilterFields,
  recordMatchesFilters,
  recordMatchesSearch,
  type EntityFiltersState,
} from "@/pages/entity/ui/EntityBrowseFilters";
import { TimelineGroupRecordsDialog } from "@/pages/entity/ui/TimelineGroupRecordsDialog";
import { loadDdsSettings } from "../../finance-dashboards/api/dds-settings-api";
import { moneyOrDash } from "../../deal-card/model/format";
import { useDdsWalletTimelineBalances } from "../../dds-registry/lib/use-dds-balances";
import { useDdsRegisterBound } from "../../dds-registry/lib/use-dds-register";
import {
  PAYMENT_GRAPH_LIMIT,
  usePaymentGraphRecords,
} from "../lib/use-payment-graph-records";
import { DdsWalletTimelinePeriodBalances } from "../../dds/wallet-summary/timeline-period-balances";
import { DdsWalletTimelineSection } from "../../dds/wallet-summary/timeline-section";
import {
  getCalendarArticleGroupField,
  type PaymentCalendarSources,
} from "../match";
import {
  getPaymentAmountValue,
  paymentDeviation,
  type PaymentAmountMode,
} from "../model/amounts";
import { createDdsOperationReader } from "../model/collect";
import {
  buildGraphColumns,
  findGraphColumn,
  getGraphMonthBands,
  matchesGraphPeriod,
  type GraphColumn,
  type GraphPeriod,
  type GraphScale,
} from "../model/graph";
import { STATUS_COLORS, STATUS_VIEW } from "../model/labels";
import { summarizeFactCell, summarizePlanCell } from "../model/plan-graph";
import { createPlanRecordFactory } from "../model/plan-records";
import type { CalendarReceipt, PaymentRow } from "../model/types";
import { GraphCellDetails, type GraphCellSelection } from "./GraphCellDetails";
import { CalendarSection } from "./CalendarSection";
import { PaymentDeviationValue } from "./PaymentDeviationValue";
import { PaymentDisplayControls } from "./PaymentDisplayControls";
import type { OpenRecord } from "./types";

const ROW_HEIGHT = 28;
const HEADER_ROW = 24;
const LIST_WIDTH = 280;
const DEFAULT_CELL_COLOR = "#3b82f6";
const FACT_COLOR = "#10b981";
const ROW_LABEL_CLASS =
  "text-[11px] font-normal leading-none tracking-normal normal-case";
const LABEL_STICKY_CLASS =
  "sticky left-0 z-10 flex h-full shrink-0 items-center gap-1.5 border-r border-border pr-2 text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]";
const EMPTY_GROUPS: TimelineGroup[] = [];
const EMPTY_RECORD_IDS: readonly string[] = [];
const GRAPH_FILTERS_STORAGE_KEY = "payment-calendar:graph-state:v1";

type PersistedGraphState = {
  period: GraphPeriod;
  search: string;
  filters: EntityFiltersState;
};

const DEFAULT_GRAPH_STATE: PersistedGraphState = {
  period: { from: "", to: "" },
  search: "",
  filters: {},
};

function parseGraphState(value: unknown): PersistedGraphState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const p =
    raw.period && typeof raw.period === "object" && !Array.isArray(raw.period)
      ? (raw.period as Record<string, unknown>)
      : {};
  return {
    period: {
      from: typeof p.from === "string" ? p.from : "",
      to: typeof p.to === "string" ? p.to : "",
    },
    search: typeof raw.search === "string" ? raw.search : "",
    filters:
      raw.filters &&
      typeof raw.filters === "object" &&
      !Array.isArray(raw.filters)
        ? (raw.filters as EntityFiltersState)
        : {},
  };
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
  renderCell: (column: GraphColumn) => ReactNode;
};

function CellValue({
  value,
  color,
  title,
  onClick,
}: {
  value: number | null;
  color: string;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="flex size-full min-w-0 cursor-pointer items-center justify-center border-0 px-1.5 text-[11px] leading-none text-foreground tabular-nums outline-none hover:brightness-[0.97] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      style={{ backgroundColor: `${color}28` }}
      title={title}
      onClick={onClick}
    >
      <span className="truncate">
        {value == null ? "—" : formatEntityDecimalTotal(value)}
      </span>
    </button>
  );
}

/**
 * Graph of the payment calendar — the DDS graph (same grouping, filters,
 * wallet balances, drill-down) with both plan and fact on each row.
 */
export function PaymentGraph({
  entity,
  sources,
  effectiveDdsIds = null,
  hasStatusField = false,
  rows,
  receiptsById,
  today,
  scale,
  amountMode,
  onAmountModeChange,
  showDeviations,
  onShowDeviationsChange,
  onOpenRecord,
  onReceive,
}: {
  /** The ДДС operations entity. */
  entity: Entity;
  sources: PaymentCalendarSources;
  /** Effective visible non-archived DDS record IDs from `dds_registry_rows`. */
  effectiveDdsIds?: ReadonlySet<string> | null;
  /** True when `dds_settings.operations.status` defines conducted fact on the server. */
  hasStatusField?: boolean;
  rows: readonly PaymentRow[];
  receiptsById: ReadonlyMap<string, CalendarReceipt>;
  today: string;
  scale: GraphScale;
  amountMode: PaymentAmountMode;
  onAmountModeChange: (mode: PaymentAmountMode) => void;
  showDeviations: boolean;
  onShowDeviationsChange: (checked: boolean) => void;
  onOpenRecord?: OpenRecord;
  onReceive?: (row: PaymentRow) => void;
}) {
  const { entities } = useEntityConfig();
  const setup = useMemo(() => getEntityTimelineSetup(entity), [entity]);
  const planRecordOf = useMemo(
    () => createPlanRecordFactory(entity, sources, setup),
    [entity, sources, setup],
  );
  const graph = usePaymentGraphRecords(
    entity,
    sources,
    setup,
    rows,
    planRecordOf,
  );
  const { records, rowRecords, valueContext } = graph;
  const [collapsedKeys, setCollapsedKeys] = useState(() => new Set<string>());
  /** Cluster / split collapse by default open; «Строки» hierarchy default closed. */
  const [expandedRowKeys, setExpandedRowKeys] = useState(
    () => new Set<string>(),
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledWindow = useRef<string | null>(null);
  const [graphState, setGraphState] = useLocalStorageState(
    GRAPH_FILTERS_STORAGE_KEY,
    parseGraphState,
    DEFAULT_GRAPH_STATE,
  );
  const { period, search, filters } = graphState;
  const setPeriod = (next: GraphPeriod) =>
    setGraphState({ ...graphState, period: next });
  const setSearch = (next: string) =>
    setGraphState({ ...graphState, search: next });
  const setFilters = (next: EntityFiltersState) =>
    setGraphState({ ...graphState, filters: next });
  const [selection, setSelection] = useState<GraphCellSelection | null>(null);
  const [browse, setBrowse] = useState<{
    recordIds: string[];
    title: string;
    cellLabel: string;
  } | null>(null);

  const filterFields = useMemo(
    () =>
      getEntityBrowseFilterFields(entity).filter(
        (field) => getEntityFieldValueKind(entity, field, entities) !== "date",
      ),
    [entity, entities],
  );

  const effectiveRecords = useMemo(
    () =>
      effectiveDdsIds
        ? records.filter((record) => effectiveDdsIds.has(record.id))
        : records,
    [effectiveDdsIds, records],
  );

  // Filter options come from the loaded operations (server mode of the bar).
  const facetValueIds = useMemo(() => {
    const facetIds = new Set(entityBrowseFacetFieldIds(filterFields));
    const out: Record<string, string[]> = {};
    for (const field of filterFields) {
      if (!facetIds.has(field.id)) continue;
      out[field.id] = [
        ...collectDistinctBrowseFilterValueIds(
          valueContext,
          entity,
          field,
          effectiveRecords,
        ),
      ];
    }
    return out;
  }, [effectiveRecords, entity, filterFields, valueContext]);

  const filteredRecords = useMemo(
    () =>
      effectiveRecords.filter(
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
    [effectiveRecords, entity, filterFields, filters, search, valueContext],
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
      if (!row.dueDate || !matchesGraphPeriod(row.dueDate, period)) continue;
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
    period,
    articleGroupField,
  ]);

  const factRecords = useMemo(
    () =>
      filteredRecords.filter((record) => {
        const receipt = receiptsById.get(record.id);
        if (!hasStatusField && receipt && receipt.date > today) return false;
        const date = setup
          ? getEntityTimelineDates(setup, record)?.start
          : null;
        return matchesGraphPeriod(date ?? null, period);
      }),
    [filteredRecords, hasStatusField, period, receiptsById, setup, today],
  );
  const factIds = useMemo(
    () => new Set(factRecords.map((record) => record.id)),
    [factRecords],
  );
  const factOperations = useMemo(() => {
    const read = createDdsOperationReader(valueContext, sources);
    return new Map(
      factRecords.map((record) => {
        const receipt = receiptsById.get(record.id);
        return [
          record.id,
          receipt
            ? { ...receipt, direction: "income" as const }
            : read?.(record),
        ];
      }),
    );
  }, [factRecords, receiptsById, sources, valueContext]);
  const formatFactAmount = useCallback(
    (record: EntityRecord) =>
      moneyOrDash(
        getPaymentAmountValue(factOperations.get(record.id), amountMode),
      ),
    [amountMode, factOperations],
  );

  const ddsSettingsQuery = useAsyncValue(() => loadDdsSettings(), []);
  const articleSortFieldId = useMemo(() => {
    const sortPath =
      ddsSettingsQuery.status === "ready"
        ? ddsSettingsQuery.value?.articles.sort?.path
        : undefined;
    return sortPath?.length === 1 ? sortPath[0]! : null;
  }, [ddsSettingsQuery]);

  const groupsValue = useAsyncValue(
    () =>
      setup
        ? buildTimelineGroups(
            valueContext,
            entity,
            setup,
            [...factRecords, ...planRecords],
            planArticleIds,
            { rowSortFieldId: articleSortFieldId, rowRecords },
          )
        : Promise.resolve<TimelineGroup[]>([]),
    [
      articleSortFieldId,
      entity,
      factRecords,
      planArticleIds,
      planRecords,
      rowRecords,
      setup,
      valueContext,
    ],
  );
  const groups =
    groupsValue.status === "ready" ? groupsValue.value : EMPTY_GROUPS;

  const columns = useMemo(() => {
    const dates: string[] = [];
    if (setup) {
      for (const record of factRecords) {
        const range = getEntityTimelineDates(setup, record);
        if (!range) continue;
        dates.push(range.start);
        if (!period.from && !period.to) dates.push(range.end);
      }
    }
    for (const row of plansById.values()) {
      if (row.dueDate) dates.push(row.dueDate);
    }
    return buildGraphColumns(scale, dates, period, today);
  }, [scale, period, today, setup, factRecords, plansById]);

  // Balance strips: the operations entity bound in the DDS settings has
  // wallet balances, read from the server for every column at once.
  const ddsBound = useDdsRegisterBound(entity.id);
  const { balances: walletBalances, loading: walletBalancesLoading } =
    useDdsWalletTimelineBalances({ columns, enabled: ddsBound });

  const monthBands = useMemo(() => getGraphMonthBands(columns), [columns]);
  const showBand = monthBands.length > 0;
  const headerHeight = HEADER_ROW * (showBand ? 3 : 2);
  const columnWidth = TIMELINE_COLUMN_WIDTH * (showDeviations ? 3 : 2);
  const chartWidth = columns.length * columnWidth;
  const amountGridColumns = showDeviations ? "grid-cols-3" : "grid-cols-2";

  useEffect(() => {
    const first = columns[0];
    if (!first) return;
    const windowKey = `${scale}:${columnWidth}:${period.from}:${period.to}:${first.key}:${columns.at(-1)?.key}`;
    if (scrolledWindow.current === windowKey) return;
    const root = scrollRef.current;
    if (!root) return;
    const focusColumn =
      period.from || period.to
        ? first
        : (findGraphColumn(columns, today) ?? first);
    const visibleWidth = root.clientWidth - LIST_WIDTH;
    const offset = Math.max(0, (visibleWidth - columnWidth) / 2);
    root.scrollLeft = Math.max(
      0,
      columns.indexOf(focusColumn) * columnWidth - offset,
    );
    scrolledWindow.current = windowKey;
  }, [columns, columnWidth, period, scale, today]);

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
    return (
      resolveRelationRecordLabel(entity, record.id, entities, valueContext) ??
      "Без названия"
    );
  }

  function renderPaymentCell(
    items: TimelineItem[],
    column: GraphColumn,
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
    if (!plan && facts.length === 0) return null;
    const cellPeriod = scale === "week" ? column.dateRange : column.label;
    const operations = facts.map(({ record }) => factOperations.get(record.id));
    const fact = summarizeFactCell(operations);
    const planAmount = plan ? getPaymentAmountValue(plan, amountMode) : 0;
    const signedPlan = showDeviations
      ? summarizePlanCell(planRows, true)
      : null;
    const signedPlanAmount = signedPlan
      ? getPaymentAmountValue(signedPlan, amountMode)
      : 0;
    const factAmount = getPaymentAmountValue(fact, amountMode);
    const deviation = showDeviations
      ? paymentDeviation(
          signedPlanAmount,
          getPaymentAmountValue(
            summarizeFactCell(operations, true),
            amountMode,
          ),
        )
      : null;
    return (
      <div className={cn("grid size-full", amountGridColumns)}>
        <div className="min-w-0 border-r border-border/30">
          {plan ? (
            <CellValue
              color={STATUS_COLORS[plan.status]}
              value={planAmount}
              title={`План: ${moneyOrDash(planAmount)} · ${STATUS_VIEW[plan.status].label}`}
              onClick={() =>
                setSelection({ rows: planRows, label, period: cellPeriod })
              }
            />
          ) : null}
        </div>
        {showDeviations ? (
          <div
            className="flex min-w-0 items-center justify-center border-r border-border/30 px-1.5 text-[11px] tabular-nums"
            title={
              deviation == null
                ? "Отклонение требует суммы и типа движения ДДС"
                : moneyOrDash(deviation)
            }
          >
            <PaymentDeviationValue value={deviation} compact />
          </div>
        ) : null}
        <div className="min-w-0">
          {facts.length > 0 ? (
            <CellValue
              color={factColor ?? cellColor(facts[0]!.record)}
              value={factAmount}
              title={`Факт: ${moneyOrDash(factAmount)}`}
              onClick={() =>
                setBrowse({
                  recordIds: facts.map((item) => item.record.id),
                  title: label,
                  cellLabel: `Факт · ${cellPeriod} · ${moneyOrDash(factAmount)}`,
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
      ? plan.kind === "request"
        ? plan.stage.name
        : [plan.stage.contract?.name, plan.stage.name]
            .filter(Boolean)
            .join(" · ")
      : recordTitle(record);
    const recordEntityId = plan
      ? (plan.sourceEntityId ?? sources.stage?.id)
      : entity.id;
    const openRecordId = plan
      ? (plan.sourceRecordId ?? plan.stage.id)
      : record.id;
    displayRows.push({
      key: record.id,
      label,
      depth,
      expandable: false,
      collapsed: false,
      onLabelClick: recordEntityId
        ? () => onOpenRecord?.(recordEntityId, openRecordId)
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <CalendarSection
        title="Фильтры"
        storageKey="payment-calendar:graph-filters-open"
        defaultOpen
      >
        <EntityBrowseFilters
          entity={entity}
          fields={filterFields}
          entities={entities}
          facetValueIds={facetValueIds}
          pageLabels={graph.labels}
          search={search}
          onSearchChange={setSearch}
          filters={filters}
          onFiltersChange={setFilters}
          periodFilter={{
            id: "payment-graph-period",
            label: "Период",
            from: period.from,
            to: period.to,
            onChange: (from, to) => setPeriod({ from, to }),
          }}
        />
      </CalendarSection>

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
        {graph.truncated ? (
          <span>Показаны первые {PAYMENT_GRAPH_LIMIT} операций ДДС.</span>
        ) : null}
        {!setup ? (
          <span className="inline-flex items-center gap-1.5">
            <ChartGantt className="size-3" aria-hidden />
            График ДДС не настроен — фактические операции ДДС не показаны.
          </span>
        ) : null}
        <PaymentDisplayControls
          className="ml-auto"
          amountMode={amountMode}
          onAmountModeChange={onAmountModeChange}
          showDeviations={showDeviations}
          onShowDeviationsChange={onShowDeviationsChange}
        />
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs"
      >
        {!graph.ready ? <Loader block label="Загрузка…" /> : null}
        {graph.ready && columns.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            Дата начала периода должна быть раньше даты окончания или совпадать
            с ней.
          </p>
        ) : null}
        <div
          hidden={!graph.ready || columns.length === 0}
          className="relative"
          style={{ width: LIST_WIDTH + chartWidth }}
        >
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
              {monthBands.map(({ label, startIndex, count }) => (
                <div
                  key={label}
                  className="absolute top-0 flex items-center border-l border-border/70 px-2 text-[11px] font-medium text-foreground/80"
                  style={{
                    left: startIndex * columnWidth,
                    width: count * columnWidth,
                    height: HEADER_ROW,
                  }}
                >
                  <span
                    className="sticky truncate"
                    style={{ left: LIST_WIDTH + 8 }}
                  >
                    {label}
                  </span>
                </div>
              ))}
              {columns.map((column, index) => (
                <div
                  key={column.key}
                  className={cn(
                    "absolute grid grid-rows-2 border-l border-border/60 text-[11px] text-muted-foreground tabular-nums",
                    showBand && "border-t",
                    scale === "day" &&
                      isWeekendDayNumber(column.start) &&
                      "bg-muted/50",
                  )}
                  style={{
                    top: showBand ? HEADER_ROW : 0,
                    left: index * columnWidth,
                    width: columnWidth,
                    height: HEADER_ROW * 2,
                  }}
                >
                  <span
                    className="flex min-w-0 items-center justify-center px-2 font-normal"
                    title={column.dateRange}
                  >
                    {column.label}
                  </span>
                  <div
                    className={cn(
                      "grid items-stretch border-t border-border/50 text-[10px] font-normal text-muted-foreground",
                      amountGridColumns,
                    )}
                  >
                    <span className="flex items-center justify-center border-r border-border/30">
                      План
                    </span>
                    {showDeviations ? (
                      <span
                        className="flex items-center justify-center border-r border-border/30"
                        title="Факт минус план с учетом направления движения ДДС"
                      >
                        Отклонение
                      </span>
                    ) : null}
                    <span className="flex items-center justify-center">
                      Факт
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="relative">
            {ddsBound && columns.length > 0 ? (
              <DdsWalletTimelineSection
                paymentColumnCount={showDeviations ? 3 : 2}
                metric="opening"
                title="Остаток на начало периода"
                balances={walletBalances}
                loading={walletBalancesLoading}
                columns={columns}
                listWidth={LIST_WIDTH}
                chartWidth={chartWidth}
                columnWidth={columnWidth}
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
                    row.onLabelClick && "hover:bg-muted",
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
                      style={{ width: columnWidth }}
                    >
                      {row.renderCell(column)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {ddsBound && columns.length > 0 ? (
              <DdsWalletTimelinePeriodBalances
                paymentColumnCount={showDeviations ? 3 : 2}
                balances={walletBalances}
                loading={walletBalancesLoading}
                columns={columns}
                listWidth={LIST_WIDTH}
                chartWidth={chartWidth}
                columnWidth={columnWidth}
                rowHeight={ROW_HEIGHT}
                isWeekendColumn={
                  scale === "day"
                    ? (column) => isWeekendDayNumber(column.start)
                    : undefined
                }
              />
            ) : null}
            {displayRows.length === 0 && !ddsBound ? (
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
          amountMode={amountMode}
          onClose={() => setSelection(null)}
          entity={entity}
          stageEntityId={sources.stage?.id}
          planRecordOf={planRecordOf}
          valueContext={valueContext}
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
        valueContext={valueContext}
        groupLabel={browse?.title ?? ""}
        cellLabel={browse?.cellLabel}
        formatAmount={formatFactAmount}
      />
    </div>
  );
}
