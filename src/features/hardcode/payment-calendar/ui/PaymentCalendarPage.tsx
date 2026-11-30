import { canEntity, useCurrentRole } from "@/entities/access";
import { paymentReceiptPreset } from "../model/plan-records";
import type { PlanLinkItem } from "../model/plan-links";
import type { PaymentRow } from "../model/types";
import { useMemo, useState } from "react";
import { ChartGantt, Table2 } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Loader } from "@/shared/ui/loader";
import { TablePagination } from "@/shared/ui/table-pagination";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useEntityRecordScope } from "@/pages/entity/ui/use-entity-record-scope";
import {
  DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  ENTITY_TABLE_PAGE_SIZES,
  ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
  useEntityConfig,
  type Entity,
  isEntityTablePageSize,
  parseEntityTablePageSize,
} from "@/entities/entity";
import { DealEmptyState } from "../../deal-card/ui/shared";
import { moneyOrDash } from "../../deal-card/model/format";
import { usePaymentCalendar } from "../lib/use-payment-calendar";
import { listMissingPaymentCalendarSources } from "../match";
import { paymentDeviation } from "../model/amounts";
import {
  countByStatus,
  EMPTY_PAYMENT_FILTERS,
  filterPaymentRows,
  filterReceiptRows,
  filterUnallocated,
  summarizePayments,
  summarizePaymentPeriod,
} from "../model/filters";
import { GRAPH_SCALES, parseGraphScale, type GraphScale } from "../model/graph";
import { buildReceiptRows, summarizeReceiptRows } from "../model/receipt-rows";
import type {
  PaymentCalendarFilters,
  PaymentCalendarSection,
  RecordRef,
} from "../model/types";
import { PaymentFilterBar } from "./PaymentFilterBar";
import { CalendarSection } from "./CalendarSection";
import {
  PaymentAmountBreakdown,
  PaymentDeviationValue,
} from "./PaymentAmountBreakdown";
import { PaymentGraph } from "./PaymentGraph";
import { PaymentTable } from "./PaymentTable";
import { PaymentPlanTree } from "./PaymentPlanTree";
import { ReceiptTable } from "./ReceiptTable";
import { PAYMENT_TABLE_MIN_WIDTH } from "./table-styles";
import { UnallocatedTable } from "./UnallocatedTable";
import type { OpenRecord } from "./types";

type CalendarView = "table" | "graph";
type TableMode = "plan" | "receipts";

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
};

export function PaymentCalendarPage({
  onOpenRecord,
  onCreateReceipt,
}: {
  onOpenRecord?: OpenRecord;
  onCreateReceipt?: (draft: ReceiptDraft) => void;
}) {
  const { entities } = useEntityConfig();
  const role = useCurrentRole();
  const { sources, ready, calendar, today } = usePaymentCalendar();
  const { records: ddsRecords } = useEntityRecordScope(sources?.dds ?? null);
  const [view, setView] = useState<CalendarView>("table");
  const [tableMode, setTableMode] = useState<TableMode>("plan");
  const [scale, setScale] = useState<GraphScale>("month");
  const [filters, setFilters] = useState<PaymentCalendarFilters>(
    EMPTY_PAYMENT_FILTERS,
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
    () => filterUnallocated(unallocated, filters),
    [unallocated, filters],
  );
  const totals = useMemo(
    () => summarizePayments(filteredRows, []),
    [filteredRows],
  );
  const periodSummary = useMemo(
    () => (calendar ? summarizePaymentPeriod(calendar, filters) : null),
    [calendar, filters],
  );
  const sectionCounts = useMemo(
    (): Record<PaymentCalendarSection, number> => ({
      ...countByStatus(rows, filters),
      unallocated: filteredUnallocated.length,
    }),
    [rows, filters, filteredUnallocated],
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
              !filters.contractId ||
              row.stage.contract?.id === filters.contractId,
          )
          .map(({ stage }) => ({
            id: stage.id,
            name: stage.name,
            entityId: sources?.stage?.id ?? null,
          })),
      ),
    [filters.contractId, rows, sources?.stage?.id],
  );

  const onlyUnallocated = filters.section === "unallocated";
  const includeUnallocated = filters.section == null || onlyUnallocated;
  const plannedCount = onlyUnallocated ? 0 : filteredRows.length;
  const total = isReceiptMode
    ? filteredReceipts.length
    : plannedCount + (includeUnallocated ? filteredUnallocated.length : 0);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const pageStart = (currentPage - 1) * pageSize;
  const pageEnd = pageStart + pageSize;
  const pageRows = filteredRows.slice(
    pageStart,
    Math.min(pageEnd, plannedCount),
  );
  const pageUnallocated = includeUnallocated
    ? filteredUnallocated.slice(
        Math.max(0, pageStart - plannedCount),
        Math.max(0, pageEnd - plannedCount),
      )
    : [];

  const patchFilters = (patch: Partial<PaymentCalendarFilters>) => {
    setFilters((current) => ({ ...current, ...patch }));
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
            values: paymentReceiptPreset(entity, sources, row, entities, today),
            links: [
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
              Платёжный календарь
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
              План по этапам договоров и фактические поступления из ДДС
            </p>
            {isGraph ? <ScaleTabs value={scale} onChange={setScale} /> : null}
          </div>
        </div>

        {missing.length > 0 ? (
          <DealEmptyState>
            Для календаря не хватает сущностей: {missing.join(", ")}.
          </DealEmptyState>
        ) : !tableProps ? (
          <Loader block label="Загрузка…" />
        ) : isGraph ? (
          sources?.dds ? (
            <PaymentGraph
              entity={sources.dds}
              sources={sources}
              records={ddsRecords}
              rows={calendar!.rows}
              receiptsById={tableProps.receiptsById}
              today={today}
              onReceive={receive}
              scale={scale}
              onOpenRecord={onOpenRecord}
            />
          ) : null
        ) : (
          <>
            <CalendarSection
              title="Фильтры"
              storageKey="payment-calendar:table-filters-open"
              defaultOpen
            >
              <PaymentFilterBar
                filters={filters}
                legalOptions={legalOptions}
                counterpartyOptions={counterpartyOptions}
                contractOptions={contractOptions}
                stageOptions={stageOptions}
                sectionCounts={isReceiptMode ? undefined : sectionCounts}
                onChange={patchFilters}
                onReset={() =>
                  patchFilters(
                    isReceiptMode
                      ? { search: "", dateFrom: "", dateTo: "" }
                      : EMPTY_PAYMENT_FILTERS,
                  )
                }
              />
            </CalendarSection>
            {!isReceiptMode && !onlyUnallocated && (
              <CalendarSection
                title="Плановые поступления"
                storageKey="payment-calendar:plan-tree-open"
              >
                <PaymentPlanTree
                  rows={filteredRows}
                  stageEntityId={tableProps.stageEntityId}
                  onOpenRecord={onOpenRecord}
                />
              </CalendarSection>
            )}
            {!isReceiptMode && periodSummary && (
              <CalendarSection
                title="Итоги за период"
                storageKey="payment-calendar:period-summary-open"
              >
                <dl
                  aria-label="Итоги за период"
                  className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-3 py-2"
                >
                  {(
                    [
                      [
                        "План за период",
                        <PaymentAmountBreakdown
                          amount={periodSummary.planned}
                        />,
                      ],
                      [
                        "Факт за период",
                        <PaymentAmountBreakdown
                          amount={periodSummary.received}
                        />,
                      ],
                      [
                        "Отклонение",
                        <PaymentDeviationValue
                          value={paymentDeviation(
                            periodSummary.planned.amount,
                            periodSummary.received.amount,
                          )}
                        />,
                      ],
                      ["Ожидается", moneyOrDash(periodSummary.expected)],
                      ["Просрочено", moneyOrDash(periodSummary.overdue)],
                      ["Оплачено частично", moneyOrDash(periodSummary.partial)],
                      ["Неоплаченных платежей", periodSummary.unpaidCount],
                      [
                        "Нераспределено",
                        <PaymentAmountBreakdown
                          amount={periodSummary.unallocated}
                        />,
                      ],
                    ] as const
                  ).map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-xs text-muted-foreground">{label}</dt>
                      <dd className="text-sm font-medium tabular-nums">
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </CalendarSection>
            )}

            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
              <div className="shrink-0 border-b border-border px-3 py-2">
                <Tabs
                  value={tableMode}
                  onValueChange={(next) => {
                    if (next !== "plan" && next !== "receipts") return;
                    setTableMode(next);
                    setPage(1);
                  }}
                >
                  <TabsList
                    aria-label="Режим таблицы"
                    className="!h-8 gap-0.5 p-0.5"
                  >
                    <TabsTrigger
                      value="plan"
                      className="h-full flex-none px-2.5 text-xs"
                    >
                      По плану
                    </TabsTrigger>
                    <TabsTrigger
                      value="receipts"
                      className="h-full flex-none px-2.5 text-xs"
                    >
                      По поступлениям
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              <div className="min-h-0 min-w-0 flex-1 overflow-auto">
                {total === 0 ? (
                  <div className="p-4">
                    <DealEmptyState>
                      {isReceiptMode
                        ? "Поступления не найдены."
                        : onlyUnallocated
                          ? "Нет нераспределённых поступлений."
                          : includeUnallocated
                            ? "Платежи и нераспределённые поступления не найдены."
                            : "Нет плановых платежей с выбранным статусом."}
                    </DealEmptyState>
                  </div>
                ) : isReceiptMode ? (
                  <ReceiptTable
                    ddsEntityId={tableProps.ddsEntityId}
                    stageEntityId={tableProps.stageEntityId}
                    onOpenRecord={onOpenRecord}
                    rows={filteredReceipts.slice(pageStart, pageEnd)}
                    totals={receiptTotals}
                  />
                ) : (
                  <div style={{ minWidth: PAYMENT_TABLE_MIN_WIDTH }}>
                    {pageRows.length > 0 ? (
                      <PaymentTable
                        {...tableProps}
                        rows={pageRows}
                        totals={totals}
                      />
                    ) : null}
                    {pageUnallocated.length > 0 ? (
                      <section aria-label="Нераспределённые поступления">
                        {!onlyUnallocated ? (
                          <h2 className="border-t border-border px-3 py-2 text-sm font-medium">
                            Нераспределённые поступления
                          </h2>
                        ) : null}
                        <UnallocatedTable
                          items={pageUnallocated}
                          ddsEntityId={tableProps.ddsEntityId}
                          onOpenRecord={onOpenRecord}
                        />
                      </section>
                    ) : null}
                  </div>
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
          </>
        )}
      </Tabs>
    </div>
  );
}
