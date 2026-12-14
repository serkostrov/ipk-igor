import { canEntity, useCurrentRole } from "@/entities/access";
import { PAYMENT_CALENDAR_LABEL } from "@/entities/menu";
import { paymentReceiptPreset } from "../model/plan-records";
import type { PlanLinkItem } from "../model/plan-links";
import type { PaymentDirection, PaymentRow } from "../model/types";
import { useMemo, useState } from "react";
import { ChartGantt, Table2 } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Alert } from "@/shared/ui/alert";
import { Loader } from "@/shared/ui/loader";
import { TablePagination } from "@/shared/ui/table-pagination";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useEntityRecordScope } from "@/pages/entity/ui/use-entity-record-scope";
import {
  DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  ENTITY_TABLE_PAGE_SIZES,
  ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
  type Entity,
  isEntityTablePageSize,
  parseEntityTablePageSize,
} from "@/entities/entity";
import { DealEmptyState } from "../../deal-card/ui/shared";
import { useCalendarSection } from "../lib/use-calendar-section";
import { usePaymentCalendar } from "../lib/use-payment-calendar";
import { listMissingPaymentCalendarSources } from "../match";
import {
  getPaymentAmountDeviation,
  type PaymentAmountMode,
} from "../model/amounts";
import {
  countByStatus,
  EMPTY_PAYMENT_FILTERS,
  filterPaymentRows,
  filterReceiptRows,
  filterUnallocated,
  summarizePayments,
  summarizePaymentPeriod,
  summarizeUnallocated,
} from "../model/filters";
import { GRAPH_SCALES, parseGraphScale, type GraphScale } from "../model/graph";
import { buildReceiptRows, summarizeReceiptRows } from "../model/receipt-rows";
import type { PaymentCalendarFilters, RecordRef } from "../model/types";
import { PaymentFilterBar } from "./PaymentFilterBar";
import {
  CalendarSectionContent,
  CalendarSectionToggle,
} from "./CalendarSection";
import { PaymentDeviationValue } from "./PaymentDeviationValue";
import { PaymentDisplayControls } from "./PaymentDisplayControls";
import { formatPaymentAmount } from "./format-payment-amount";
import { PaymentGraph } from "./PaymentGraph";
import { PaymentTable } from "./PaymentTable";
import { PaymentPlanTree } from "./PaymentPlanTree";
import { ReceiptTable } from "./ReceiptTable";
import { UnallocatedTable } from "./UnallocatedTable";
import type { OpenRecord } from "./types";

type CalendarView = "table" | "graph";

const TABLE_MODES = [
  { value: "plan", label: "По плану" },
  { value: "receipts", label: "По поступлениям" },
  { value: "unallocated", label: "Нераспределённые" },
] as const;

type TableMode = (typeof TABLE_MODES)[number]["value"];

const VIEW_OPTIONS = [
  { value: "table", label: "Таблица", Icon: Table2 },
  { value: "graph", label: "График", Icon: ChartGantt },
] as const;

function uniqueRefs(refs: Array<RecordRef | null>): RecordRef[] {
  const byId = new Map<string, RecordRef>();
  for (const ref of refs) if (ref) byId.set(ref.id, ref);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
}

/** Day / week / month / year switch, same as the DDS graph. */
function ScaleTabs({
  value,
  onChange,
}: {
  value: GraphScale;
  onChange: (value: GraphScale) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const parsed = parseGraphScale(next);
        if (parsed) onChange(parsed);
      }}
      className={cn("gap-0")}
    >
      <TabsList variant="line" className="!h-auto gap-3 bg-transparent p-0">
        {GRAPH_SCALES.map((option) => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            className="h-5 rounded-none px-0 py-0 text-[11px] leading-5 font-normal text-muted-foreground shadow-none after:bottom-0 data-active:bg-transparent data-active:text-foreground data-active:shadow-none"
          >
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

export type ReceiptDraft = {
  entity: Entity;
  values: Record<string, string>;
  links: PlanLinkItem[];
  direction?: PaymentDirection;
};

const PAYMENT_CALENDAR_STATE_KEY = "payment-calendar:state:v1";

type PersistedPaymentCalendarState = {
  tableMode: TableMode;
  amountMode: PaymentAmountMode;
  showDeviations: boolean;
  scale: GraphScale;
  filters: PaymentCalendarFilters;
};

const DEFAULT_CALENDAR_STATE: PersistedPaymentCalendarState = {
  tableMode: "plan",
  amountMode: "net",
  showDeviations: false,
  scale: "week",
  filters: EMPTY_PAYMENT_FILTERS,
};

function parsePaymentCalendarState(
  value: unknown,
): PersistedPaymentCalendarState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const tableMode: TableMode =
    raw.tableMode === "plan" ||
    raw.tableMode === "receipts" ||
    raw.tableMode === "unallocated"
      ? raw.tableMode
      : "plan";
  const amountMode: PaymentAmountMode =
    raw.amountMode === "gross" || raw.amountMode === "net"
      ? raw.amountMode
      : "net";
  const showDeviations = raw.showDeviations === true;
  const scale = parseGraphScale(raw.scale) ?? "week";
  const f =
    raw.filters &&
    typeof raw.filters === "object" &&
    !Array.isArray(raw.filters)
      ? (raw.filters as Record<string, unknown>)
      : {};
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const opt = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim() : null;
  const status = opt(f.status) as PaymentCalendarFilters["status"];
  return {
    tableMode,
    amountMode,
    showDeviations,
    scale,
    filters: {
      search: str(f.search),
      dateFrom: str(f.dateFrom),
      dateTo: str(f.dateTo),
      legalId: opt(f.legalId),
      counterpartyId: opt(f.counterpartyId),
      contractId: opt(f.contractId),
      stageId: opt(f.stageId),
      status,
    },
  };
}

export function PaymentCalendarPage({
  onOpenRecord,
  onCreateReceipt,
}: {
  onOpenRecord?: OpenRecord;
  onCreateReceipt?: (draft: ReceiptDraft) => void;
}) {
  const role = useCurrentRole();
  const [view, setView] = useState<CalendarView>("table");
  const {
    sources,
    ready,
    calendar,
    today,
    loadingSettings,
    configIssues,
    effectiveDdsIds,
    hasStatusField,
  } = usePaymentCalendar({ includeEffectiveIds: true });
  const { records: ddsRecords } = useEntityRecordScope(
    view === "graph" ? (sources?.dds ?? null) : null,
  );
  const [calendarState, setCalendarState] = useLocalStorageState(
    PAYMENT_CALENDAR_STATE_KEY,
    parsePaymentCalendarState,
    DEFAULT_CALENDAR_STATE,
  );
  const { tableMode, amountMode, showDeviations, scale, filters } =
    calendarState;
  const setTableMode = (next: TableMode) =>
    setCalendarState((prev) => ({ ...prev, tableMode: next }));
  const setAmountMode = (next: PaymentAmountMode) =>
    setCalendarState((prev) => ({ ...prev, amountMode: next }));
  const setShowDeviations = (next: boolean) =>
    setCalendarState((prev) => ({ ...prev, showDeviations: next }));
  const setScale = (next: GraphScale) =>
    setCalendarState((prev) => ({ ...prev, scale: next }));
  const filtersSection = useCalendarSection(
    "payment-calendar:table-filters-open",
    true,
  );
  const planSection = useCalendarSection("payment-calendar:plan-tree-open");
  const summarySection = useCalendarSection(
    "payment-calendar:period-summary-open",
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLocalStorageState(
    ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
    parseEntityTablePageSize,
    DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  );

  const rows = useMemo(() => calendar?.rows ?? [], [calendar]);
  const unallocated = useMemo(() => calendar?.unallocated ?? [], [calendar]);
  const isReceiptMode = view === "table" && tableMode === "receipts";
  const isPlanMode = view === "table" && tableMode === "plan";
  const isUnallocatedMode = view === "table" && tableMode === "unallocated";
  const receiptRows = useMemo(
    () => (isReceiptMode && calendar ? buildReceiptRows(calendar) : []),
    [calendar, isReceiptMode],
  );
  const filteredReceipts = useMemo(
    () => filterReceiptRows(receiptRows, filters),
    [receiptRows, filters],
  );
  const receiptTotals = useMemo(
    () => summarizeReceiptRows(filteredReceipts),
    [filteredReceipts],
  );

  const filteredRows = useMemo(
    () => filterPaymentRows(rows, filters),
    [rows, filters],
  );
  const filteredUnallocated = useMemo(
    () => (isUnallocatedMode ? filterUnallocated(unallocated, filters) : []),
    [isUnallocatedMode, unallocated, filters],
  );
  const totals = useMemo(() => summarizePayments(filteredRows), [filteredRows]);
  const periodSummary = useMemo(
    () =>
      isPlanMode && calendar ? summarizePaymentPeriod(calendar, filters) : null,
    [calendar, filters, isPlanMode],
  );
  const unallocatedTotal = useMemo(
    () =>
      isUnallocatedMode ? summarizeUnallocated(filteredUnallocated) : null,
    [isUnallocatedMode, filteredUnallocated],
  );
  const hasPeriodSummary = periodSummary != null || unallocatedTotal != null;
  const statusCounts = useMemo(
    () => countByStatus(rows, filters),
    [rows, filters],
  );

  const legalOptions = useMemo(
    () => uniqueRefs(rows.map((row) => row.stage.legal)),
    [rows],
  );
  const counterpartyOptions = useMemo(
    () => uniqueRefs(rows.map((row) => row.stage.counterparty)),
    [rows],
  );
  const contractOptions = useMemo(
    () => uniqueRefs(rows.map((row) => row.stage.contract)),
    [rows],
  );
  const stageOptions = useMemo(
    () =>
      uniqueRefs(
        rows
          .filter(
            (row) =>
              row.kind !== "request" &&
              (!filters.contractId ||
                row.stage.contract?.id === filters.contractId),
          )
          .map(({ stage }) => ({
            id: stage.id,
            name: stage.name,
            entityId: sources?.stage?.id ?? null,
          })),
      ),
    [filters.contractId, rows, sources?.stage?.id],
  );

  const total = isReceiptMode
    ? filteredReceipts.length
    : isUnallocatedMode
      ? filteredUnallocated.length
      : filteredRows.length;
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const pageStart = (currentPage - 1) * pageSize;
  const pageEnd = pageStart + pageSize;

  const patchFilters = (patch: Partial<PaymentCalendarFilters>) => {
    setCalendarState((prev) => ({
      ...prev,
      filters: { ...prev.filters, ...patch },
    }));
    setPage(1);
  };

  const missing = listMissingPaymentCalendarSources(sources);
  const isGraph = view === "graph";
  const dds = sources?.dds;
  const receive =
    dds && canEntity(role, dds.id, "create") && onCreateReceipt
      ? (row: PaymentRow) => {
          const entity = dds;
          onCreateReceipt({
            entity,
            values: paymentReceiptPreset(entity, sources, row, today),
            direction: row.direction,
            links:
              row.kind === "request"
                ? []
                : [
                    {
                      stageId: row.stage.id,
                      partKind: row.kind,
                      amountText: String(row.remaining),
                    },
                  ],
          });
        }
      : undefined;
  const tableProps =
    ready && calendar && sources
      ? {
          onReceive: receive,
          receiptsById: calendar.receiptsById,
          stageEntityId: sources.stage?.id,
          ddsEntityId: sources.dds?.id,
          onOpenRecord,
        }
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-8">
      <Tabs
        value={view}
        onValueChange={(next) => setView(next as CalendarView)}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <div className="flex shrink-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="truncate text-2xl font-semibold tracking-tight">
              {PAYMENT_CALENDAR_LABEL}
            </h1>
            <TabsList className="!h-8 gap-0.5 p-0.5">
              {VIEW_OPTIONS.map(({ value, label, Icon }) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="h-full flex-none gap-1 px-2.5 text-xs font-medium"
                >
                  <Icon className="size-3 opacity-70" aria-hidden />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <div className="flex items-center justify-between gap-4">
            <p className="min-w-0 flex-1 text-sm leading-5 text-muted-foreground">
              План по этапам договоров, заявкам на оплату и фактические операции
              из ДДС
            </p>
            {isGraph ? <ScaleTabs value={scale} onChange={setScale} /> : null}
          </div>
        </div>

        {loadingSettings ? (
          <Loader block label="Загрузка…" />
        ) : missing.length > 0 ? (
          <DealEmptyState>
            Для календаря не хватает сущностей: {missing.join(", ")}. Настройте
            привязки в разделе «Настройки → Платёжный календарь».
          </DealEmptyState>
        ) : !tableProps ? (
          <Loader block label="Загрузка…" />
        ) : (
          <>
            {configIssues.length > 0 ? (
              <div className="shrink-0">
                <Alert
                  variant="warning"
                  title={`Некорректные привязки настроек (${configIssues.length})`}
                >
                  <p className="mb-1">
                    Проверьте раздел «Настройки → Платёжный календарь», чтобы
                    расчёты были корректными:
                  </p>
                  <ul className="list-disc pl-5">
                    {configIssues.slice(0, 5).map((issue) => (
                      <li key={`${issue.kind}:${issue.path}:${issue.ref}`}>
                        {issue.path}: {issue.message}
                      </li>
                    ))}
                    {configIssues.length > 5 ? (
                      <li>и ещё {configIssues.length - 5}…</li>
                    ) : null}
                  </ul>
                </Alert>
              </div>
            ) : null}
            {isGraph ? (
              sources?.dds ? (
                <PaymentGraph
                  entity={sources.dds}
                  sources={sources}
                  records={ddsRecords}
                  effectiveDdsIds={effectiveDdsIds}
                  hasStatusField={hasStatusField}
                  rows={calendar!.rows}
                  receiptsById={tableProps.receiptsById}
                  today={today}
                  onReceive={receive}
                  scale={scale}
                  amountMode={amountMode}
                  onAmountModeChange={setAmountMode}
                  showDeviations={showDeviations}
                  onShowDeviationsChange={setShowDeviations}
                  onOpenRecord={onOpenRecord}
                />
              ) : null
            ) : (
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <div className="flex h-full min-w-0 flex-col gap-3">
                  <div
                    role="group"
                    aria-label="Блоки платежного календаря"
                    className="flex shrink-0 items-center gap-1 overflow-x-auto"
                  >
                    <CalendarSectionToggle
                      section={filtersSection}
                      title="Фильтры"
                    />
                    {isPlanMode ? (
                      <CalendarSectionToggle
                        section={planSection}
                        title="Дерево плана"
                      />
                    ) : null}
                    {hasPeriodSummary ? (
                      <CalendarSectionToggle
                        section={summarySection}
                        title="Итоги за период"
                      />
                    ) : null}
                  </div>
                  <CalendarSectionContent section={filtersSection}>
                    <PaymentFilterBar
                      filters={filters}
                      legalOptions={legalOptions}
                      counterpartyOptions={counterpartyOptions}
                      contractOptions={contractOptions}
                      stageOptions={stageOptions}
                      showReferenceFilters={!isReceiptMode}
                      statusCounts={isPlanMode ? statusCounts : undefined}
                      onChange={patchFilters}
                      onReset={() =>
                        patchFilters(
                          isReceiptMode
                            ? { search: "", dateFrom: "", dateTo: "" }
                            : isUnallocatedMode
                              ? {
                                  ...EMPTY_PAYMENT_FILTERS,
                                  status: filters.status,
                                }
                              : EMPTY_PAYMENT_FILTERS,
                        )
                      }
                    />
                  </CalendarSectionContent>
                  {isPlanMode && (
                    <CalendarSectionContent section={planSection}>
                      <PaymentPlanTree
                        rows={filteredRows}
                        amountMode={amountMode}
                        showDeviations={showDeviations}
                        stageEntityId={tableProps.stageEntityId}
                        onOpenRecord={onOpenRecord}
                      />
                    </CalendarSectionContent>
                  )}
                  {hasPeriodSummary && (
                    <CalendarSectionContent section={summarySection}>
                      <dl
                        aria-label="Итоги за период"
                        className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2"
                      >
                        {(periodSummary
                          ? ([
                              [
                                "План за период",
                                formatPaymentAmount(
                                  periodSummary.planned,
                                  amountMode,
                                ),
                              ],
                              ...(showDeviations
                                ? ([
                                    [
                                      "Отклонение",
                                      <PaymentDeviationValue
                                        value={getPaymentAmountDeviation(
                                          periodSummary.planned,
                                          periodSummary.received,
                                          amountMode,
                                        )}
                                      />,
                                    ],
                                  ] as const)
                                : []),
                              [
                                "Факт за период",
                                formatPaymentAmount(
                                  periodSummary.received,
                                  amountMode,
                                ),
                              ],
                              [
                                "Ожидается",
                                formatPaymentAmount(
                                  periodSummary.expected,
                                  amountMode,
                                ),
                              ],
                              [
                                "Просрочено",
                                formatPaymentAmount(
                                  periodSummary.overdue,
                                  amountMode,
                                ),
                              ],
                              [
                                "Оплачено частично",
                                formatPaymentAmount(
                                  periodSummary.partial,
                                  amountMode,
                                ),
                              ],
                              [
                                "Неоплаченных платежей",
                                periodSummary.unpaidCount,
                              ],
                            ] as const)
                          : ([
                              [
                                "Нераспределено за период",
                                formatPaymentAmount(
                                  unallocatedTotal,
                                  amountMode,
                                ),
                              ],
                            ] as const)
                        ).map(([label, value]) => (
                          <div key={label} className="min-w-0">
                            <dt className="text-xs text-muted-foreground">
                              {label}
                            </dt>
                            <dd className="text-sm font-medium tabular-nums">
                              {value}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </CalendarSectionContent>
                  )}

                  <div className="flex min-h-[min(24rem,60dvh)] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                      <Tabs
                        className="min-w-0"
                        value={tableMode}
                        onValueChange={(next) => {
                          const mode = TABLE_MODES.find(
                            ({ value }) => value === next,
                          );
                          if (!mode) return;
                          setTableMode(mode.value);
                          setPage(1);
                        }}
                      >
                        <TabsList
                          aria-label="Режим таблицы"
                          className="!h-auto min-h-8 max-w-full flex-wrap justify-start gap-0.5 p-0.5"
                        >
                          {TABLE_MODES.map(({ value, label }) => (
                            <TabsTrigger
                              key={value}
                              value={value}
                              className="h-7 flex-none px-2.5 text-xs"
                            >
                              {label}
                            </TabsTrigger>
                          ))}
                        </TabsList>
                      </Tabs>
                      <PaymentDisplayControls
                        className="ml-auto"
                        amountMode={amountMode}
                        onAmountModeChange={setAmountMode}
                        showDeviations={showDeviations}
                        onShowDeviationsChange={
                          isPlanMode ? setShowDeviations : undefined
                        }
                      />
                    </div>
                    <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                      {total === 0 ? (
                        <div className="p-4">
                          <DealEmptyState>
                            {isReceiptMode
                              ? "Поступления не найдены."
                              : isUnallocatedMode
                                ? "Нет нераспределённых поступлений."
                                : "Нет плановых платежей по выбранным фильтрам."}
                          </DealEmptyState>
                        </div>
                      ) : isReceiptMode ? (
                        <ReceiptTable
                          amountMode={amountMode}
                          ddsEntityId={tableProps.ddsEntityId}
                          stageEntityId={tableProps.stageEntityId}
                          onOpenRecord={onOpenRecord}
                          rows={filteredReceipts.slice(pageStart, pageEnd)}
                          totals={receiptTotals}
                        />
                      ) : isUnallocatedMode ? (
                        <UnallocatedTable
                          amountMode={amountMode}
                          items={filteredUnallocated.slice(pageStart, pageEnd)}
                          ddsEntityId={tableProps.ddsEntityId}
                          onOpenRecord={onOpenRecord}
                        />
                      ) : (
                        <PaymentTable
                          {...tableProps}
                          amountMode={amountMode}
                          showDeviations={showDeviations}
                          rows={filteredRows.slice(pageStart, pageEnd)}
                          totals={totals}
                        />
                      )}
                    </div>
                    <TablePagination
                      page={currentPage}
                      pageSize={pageSize}
                      pageSizes={ENTITY_TABLE_PAGE_SIZES}
                      total={total}
                      onPageChange={setPage}
                      onPageSizeChange={(size) => {
                        if (!isEntityTablePageSize(size)) return;
                        setPageSize(size);
                        setPage(1);
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </Tabs>
    </div>
  );
}
