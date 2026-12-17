import { useMemo } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import {
  formatEntityDecimalTotal,
  getEntityTimelineRowsLabel,
  type Entity,
} from "@/entities/entity";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Loader } from "@/shared/ui/loader";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  ClearableFilter,
  filterClearPadClass,
} from "@/shared/ui/filter-controls";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { todayIsoDate } from "@/shared/lib/business-days";
import {
  DDS_EXPENSE_AMOUNT_CLASS,
  DDS_INCOME_AMOUNT_CLASS,
} from "../../dds/amount-tone";
import { DdsMultiFilterSelect } from "../../dds/ui/DdsFilterSelect";
import { useDdsReport } from "../lib/use-dds-report";
import {
  ddsReportScaleLabel,
  isDdsReportScale,
  type DdsReportColumn,
} from "../model/periods";
import type { DdsReportRow, DdsReportRowTone } from "../model/rows";
import { DDS_REPORT_SCALES, type DdsReportScale } from "../model/types";
import {
  ddsReportExportFileName,
  downloadDdsReportWorkbook,
} from "./report-export";

/** Width of the row column; the grid scrolls horizontally past it. */
const LABEL_WIDTH = 260;

/** Minimum width of a period column by scale. */
const COLUMN_WIDTH: Record<DdsReportScale, number> = {
  day: 56,
  week: 110,
  month: 130,
  year: 150,
};

/** Background of a row by its role; label cells repeat it to stay opaque. */
const TONE_CLASS: Record<DdsReportRowTone, string> = {
  opening: "bg-sky-50 dark:bg-sky-950",
  closing: "bg-sky-50 dark:bg-sky-950",
  activity: "bg-muted",
  income: "bg-emerald-50 dark:bg-emerald-950/40",
  expense: "bg-rose-50 dark:bg-rose-950/40",
  total: "bg-rose-100 dark:bg-rose-950",
  metric: "",
  reference: "",
  article: "",
};

/** Section headers read as captions. */
const CAPTION_TONES: ReadonlySet<DdsReportRowTone> = new Set([
  "opening",
  "closing",
  "activity",
  "reference",
]);

function formatCell(
  value: number | null,
  showZero: boolean,
  hasRecords: boolean,
): string | null {
  if (value == null) return null;
  // The report counts whole rubles; the tooltip keeps the kopecks.
  if (value === 0 && !showZero && !hasRecords) return null;
  return formatEntityDecimalTotal(value, 0);
}

/** Operations behind a report cell, as the page opens them. */
export type DdsReportCellRecords = {
  recordIds: string[];
  /** The row of the cell. */
  title: string;
  cellLabel: string;
  /** The operations the cell counts with a minus. */
  negativeIds: readonly string[];
};

type DdsReportViewProps = {
  entity: Entity;
  /** Opens the operations behind a cell. */
  onBrowseRecords?: (cell: DdsReportCellRecords) => void;
};

/**
 * DDS report in the shape of the old journal report: columns are periods
 * (with the totals of their groups), rows are the wallets with their parts,
 * the activities with their receipts and expenses, and the money metrics.
 * Every figure comes summed from the server; a click opens its operations.
 */
export function DdsReportView({ entity, onBrowseRecords }: DdsReportViewProps) {
  const report = useDdsReport(entity);
  const {
    scale,
    columns,
    rows,
    allRows,
    catalogs,
    loading,
    error,
    hasRange,
    filter,
    windowExtended,
  } = report;

  const rowColumnHeader = getEntityTimelineRowsLabel(entity);

  function runExport() {
    if (allRows.length === 0) {
      toast.info("Нет данных для выгрузки");
      return;
    }
    downloadDdsReportWorkbook({
      rows: allRows,
      columns,
      rowColumnHeader,
      fileName: ddsReportExportFileName({
        scale,
        dateFrom: filter.dateFrom,
        dateTo: filter.dateTo,
      }),
    });
  }

  const today = todayIsoDate();

  const summary = useMemo(() => {
    const last = (key: string) => {
      const row = rows.find((item) => item.key === key);
      if (!row || row.values.length === 0) return null;
      const index = row.values.length - 1;
      return {
        value: row.values[index],
        ids: row.recordIds[index],
        label: row.label,
      };
    };
    return {
      income: last("metric:income"),
      expense: last("metric:expense"),
      net: last("metric:net"),
      opening: last("bal:opening"),
      closing: last("bal:closing"),
    };
  }, [rows]);

  function browse(
    title: string,
    ids: string[] | null,
    cellLabel: string | null,
  ) {
    if (!onBrowseRecords || !ids || ids.length === 0) return;
    onBrowseRecords({
      recordIds: ids,
      title,
      cellLabel: cellLabel ?? "",
      negativeIds: report.negativeIds(ids),
    });
  }

  const labelClass =
    "sticky left-0 z-10 whitespace-nowrap border-b border-border/70 pr-2 shadow-[inset_-1px_0_0_0_rgba(0,0,0,0.15),4px_0_6px_-4px_rgba(0,0,0,0.2)]";
  const cellClass =
    "border-b border-l border-border/70 px-1 py-1 text-center tabular-nums";

  function headerCell(column: DdsReportColumn, index: number) {
    if (column.kind === "total") {
      return (
        <th
          key={`total-${index}`}
          scope="col"
          className={cn(
            "sticky top-0 z-20 border-b border-l border-foreground/50 bg-muted px-1 py-1.5 text-center text-[11px] font-semibold whitespace-nowrap",
            !column.trailing && "border-r-foreground/50",
          )}
          style={{ minWidth: COLUMN_WIDTH[scale] }}
        >
          {column.label}
        </th>
      );
    }
    const { period } = column;
    const next = columns[index + 1];
    return (
      <th
        key={period.key}
        scope="col"
        className={cn(
          "sticky top-0 z-20 border-b border-l border-border bg-card px-1 py-1.5 text-center text-[11px] font-medium text-muted-foreground tabular-nums whitespace-nowrap",
          next?.kind === "total" && "border-r-foreground/40",
          period.from <= today &&
            today <= period.to &&
            "bg-muted/60 text-foreground",
        )}
        style={{ minWidth: COLUMN_WIDTH[scale] }}
        title={`${formatDateDisplay(period.from)} — ${formatDateDisplay(period.to)}`}
      >
        {period.label}
      </th>
    );
  }

  function bodyRow(row: DdsReportRow) {
    const collapsed = report.isCollapsed(row);
    const tone = TONE_CLASS[row.tone];
    const toggleLabel = collapsed ? "Развернуть" : "Свернуть";
    return (
      <tr
        key={row.key}
        className={cn(tone, row.strong && "font-semibold")}
        data-dds-report-row={row.key}
      >
        <td
          className={cn(
            labelClass,
            tone,
            !tone && "bg-card",
            CAPTION_TONES.has(row.tone) && "uppercase tracking-wide",
            row.depth >= 2 && "text-muted-foreground",
          )}
          style={{ paddingLeft: 8 + row.depth * 16, minWidth: LABEL_WIDTH }}
        >
          {row.expandable ? (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 text-left hover:text-foreground"
              aria-expanded={!collapsed}
              aria-label={`${toggleLabel} «${row.label}»`}
              onClick={() => report.toggleRow(row.key)}
            >
              {collapsed ? (
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 truncate">{row.label}</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{row.label}</span>
            </span>
          )}
        </td>
        {columns.map((column, index) => {
          const value = row.values[index];
          const ids = row.recordIds[index];
          const hasRecords = (ids?.length ?? 0) > 0;
          const text = formatCell(value, row.showZero, hasRecords);
          const clickable = text != null && hasRecords;
          const next = columns[index + 1];
          return (
            <td
              key={
                column.kind === "total" ? `total-${index}` : column.period.key
              }
              className={cn(
                cellClass,
                next?.kind === "total" && "border-r-foreground/40",
                column.kind === "total" && "bg-muted/50",
                value != null && value < 0 && "text-destructive",
                clickable && "cursor-pointer hover:bg-muted/60",
              )}
              title={
                value == null ? undefined : formatEntityDecimalTotal(value)
              }
              onClick={
                clickable ? () => browse(row.label, ids, text) : undefined
              }
            >
              {text}
            </td>
          );
        })}
      </tr>
    );
  }

  const visibleWallets = useMemo(() => {
    if (filter.legalIds.length === 0) return catalogs.wallets;
    const legalSet = new Set(filter.legalIds);
    return catalogs.wallets.filter(
      (wallet) =>
        wallet.legalEntityId != null && legalSet.has(wallet.legalEntityId),
    );
  }, [catalogs.wallets, filter.legalIds]);

  const periodValue =
    filter.dateFrom && filter.dateTo
      ? { start: filter.dateFrom, end: filter.dateTo }
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Tabs
          value={scale}
          onValueChange={(next) => {
            if (isDdsReportScale(next)) report.setScale(next);
          }}
          className="gap-0"
        >
          <TabsList variant="line" className="!h-auto gap-3 bg-transparent p-0">
            {DDS_REPORT_SCALES.map((option) => (
              <TabsTrigger
                key={option}
                value={option}
                className="h-5 rounded-none px-0 py-0 text-[11px] leading-5 font-normal text-muted-foreground shadow-none after:bottom-0 data-active:bg-transparent data-active:text-foreground data-active:shadow-none"
              >
                {ddsReportScaleLabel(option)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {hasRange ? null : (
          <>
            {windowExtended ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={report.resetWindow}
              >
                Сегодня
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Более ранние периоды"
              title="Более ранние периоды"
              onClick={() => report.extend("before")}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Более поздние периоды"
              title="Более поздние периоды"
              onClick={() => report.extend("after")}
            >
              <ChevronRight className="size-4" />
            </Button>
          </>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ClearableFilter
            label="Период"
            active={periodValue != null}
            onClear={() => report.patchFilter({ dateFrom: null, dateTo: null })}
          >
            <DateRangePicker
              value={periodValue}
              onChange={(next) =>
                report.patchFilter({
                  dateFrom: next?.start || null,
                  dateTo: next?.end || null,
                })
              }
              placeholder="Период"
              aria-label="Период отчёта"
              className={cn(
                "h-8 w-[220px]",
                periodValue && filterClearPadClass,
              )}
            />
          </ClearableFilter>
          <DdsMultiFilterSelect
            label="Юрлицо"
            values={filter.legalIds}
            options={catalogs.legalEntities}
            onChange={(legalIds) => report.patchFilter({ legalIds })}
          />
          <DdsMultiFilterSelect
            label="Кошелек"
            values={filter.walletIds}
            options={visibleWallets}
            onChange={(walletIds) => report.patchFilter({ walletIds })}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={runExport}
            disabled={loading || error != null || allRows.length === 0}
          >
            <Download data-icon="inline-start" aria-hidden />
            Экспорт
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={report.reload}
          >
            <RefreshCw className="size-3.5" />
            Обновить
          </Button>
        </div>
      </div>

      {/* Until the first read lands the report is not drawn: the reading is,
          instead of an empty grid under a summary of dashes. A failed read
          stays as an alert with a retry — the page itself keeps working. */}
      {error != null ? (
        <div className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <div className="flex flex-col items-center gap-3 p-6">
            <Alert title="Не удалось загрузить отчёт ДДС.">
              Попробуйте ещё раз — если ошибка повторяется, загляните в
              «Подробнее» в уведомлении.
            </Alert>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={report.reload}
            >
              <RefreshCw className="size-3.5" />
              Повторить
            </Button>
          </div>
        </div>
      ) : loading ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <Loader block label="Загрузка отчёта…" />
        </div>
      ) : (
        <>
          {hasRange && filter.dateFrom && filter.dateTo ? (
            <SummaryPanel
              from={filter.dateFrom}
              to={filter.dateTo}
              summary={summary}
              onBrowse={browse}
            />
          ) : null}

          <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border bg-card shadow-xs">
            <table className="w-max min-w-full border-separate border-spacing-0 text-[11px]">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className={cn(
                      labelClass,
                      "top-0 z-30 border-b bg-card pl-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
                    )}
                    style={{ minWidth: LABEL_WIDTH }}
                  >
                    {rowColumnHeader}
                  </th>
                  {columns.map(headerCell)}
                </tr>
              </thead>
              <tbody>{rows.map(bodyRow)}</tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

type SummaryValue = {
  value: number | null;
  ids: string[] | null;
  label: string;
};

type Browse = (
  title: string,
  ids: string[] | null,
  cellLabel: string | null,
) => void;

/** Totals of the chosen period, as the trailing column sums them up. */
function SummaryPanel({
  from,
  to,
  summary,
  onBrowse,
}: {
  from: string;
  to: string;
  summary: Record<
    "income" | "expense" | "net" | "opening" | "closing",
    SummaryValue | null
  >;
  onBrowse: Browse;
}) {
  const stats: { key: keyof typeof summary; label: string; tone?: string }[] = [
    { key: "income", label: "Приходы", tone: DDS_INCOME_AMOUNT_CLASS },
    { key: "expense", label: "Расходы", tone: DDS_EXPENSE_AMOUNT_CLASS },
    { key: "net", label: "Чистый поток" },
    { key: "opening", label: "Баланс на начало" },
    { key: "closing", label: "Баланс на конец" },
  ];
  const open = (value: SummaryValue | null, label: string) => {
    if (value?.ids?.length) onBrowse(value.label, value.ids, label);
  };
  return (
    <section
      aria-label="Сводка за период"
      className="shrink-0 rounded-lg border border-border bg-card px-3 py-2 shadow-xs"
    >
      <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">
        Сводка за период {formatDateDisplay(from)} — {formatDateDisplay(to)}
      </p>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-5 sm:gap-x-8">
        {stats.map((stat) => {
          const value = summary[stat.key];
          return (
            <div key={stat.key}>
              <dt className="text-[10px] uppercase tracking-wide text-muted-foreground">
                {stat.label}
              </dt>
              <dd
                className={cn(
                  "text-sm font-semibold tabular-nums",
                  stat.tone,
                  value?.value != null && value.value < 0 && "text-destructive",
                  value?.ids?.length && "cursor-pointer hover:underline",
                )}
                onClick={() => open(value, stat.label)}
              >
                {value?.value == null
                  ? "—"
                  : formatEntityDecimalTotal(value.value, 0)}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
