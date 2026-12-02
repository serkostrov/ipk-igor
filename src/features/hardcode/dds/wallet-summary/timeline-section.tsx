import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  formatEntityDecimalTotal,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import { WALLET_PARTS } from "../wallet-parts";
import { partDisplayLabel } from "./balance-engine";
import type { DdsWalletCashFlow } from "./model";
import {
  useDdsWalletTimelineCashFlow,
  type DdsWalletTimelineColumn,
} from "./use-wallet-timeline-cashflow";

type BalanceMetric = "opening" | "closing";

type DdsWalletTimelineSectionProps = {
  entity: Entity;
  historyRecords: EntityRecord[];
  columns: DdsWalletTimelineColumn[];
  listWidth: number;
  chartWidth: number;
  columnWidth: number;
  rowHeight: number;
  /** Weekend tint for day scale. */
  isWeekendColumn?: (column: DdsWalletTimelineColumn) => boolean;
  /**
   * Align actual balances with the calendar's plan[/deviation]/fact header.
   * 2 = plan+fact, 3 = plan+deviation+fact.
   */
  paymentColumnCount?: 2 | 3;
  /**
   * Which balance to show in cells.
   * Opening → top of the graph; closing → bottom.
   */
  metric?: BalanceMetric;
  /** Section header label. */
  title?: string;
};

const SECTION_TINT = "#3b82f622";
const SECTION_COLOR = "#3b82f6";
const ROW_LABEL_CLASS =
  "text-[11px] font-normal leading-none tracking-normal normal-case";

const DEFAULT_TITLE: Record<BalanceMetric, string> = {
  opening: "Остаток на начало периода",
  closing: "Остаток на конец периода",
};

function CellAmount({
  value,
  title,
  strong = false,
}: {
  value: number | null | undefined;
  title?: string;
  strong?: boolean;
}) {
  if (value == null) return null;
  const label = formatEntityDecimalTotal(value);
  return (
    <div
      className={cn(
        "flex size-full min-w-0 items-center justify-center border-0 px-1.5 text-center text-[11px] leading-none tabular-nums",
        strong ? "font-medium" : "font-normal",
      )}
      style={{
        backgroundColor: `${SECTION_COLOR}28`,
        color: "var(--foreground)",
      }}
      title={title ?? label}
    >
      <span className="truncate">{label}</span>
    </div>
  );
}

/**
 * Wallet × part balance tree for the DDS timeline.
 * Place with `metric="opening"` at the top and `metric="closing"` at the bottom.
 */
export function DdsWalletTimelineSection({
  entity,
  historyRecords,
  columns,
  listWidth,
  chartWidth,
  columnWidth,
  rowHeight,
  isWeekendColumn,
  paymentColumnCount,
  metric = "opening",
  title,
}: DdsWalletTimelineSectionProps) {
  const sectionTitle = title ?? DEFAULT_TITLE[metric];
  const [collapsed, setCollapsed] = useState(false);
  const [expandedWallets, setExpandedWallets] = useState<Set<string>>(
    () => new Set(),
  );

  const { setup, walletRows, totalsByColumn, walletPartByColumn } =
    useDdsWalletTimelineCashFlow(entity, historyRecords, columns);

  const emptyPartByColumn = useMemo(() => {
    const byColumn: Record<string, DdsWalletCashFlow | null> = {};
    for (const column of columns) byColumn[column.key] = null;
    return byColumn;
  }, [columns]);

  function toggleWalletExpanded(walletKey: string) {
    setExpandedWallets((prev) => {
      const next = new Set(prev);
      if (next.has(walletKey)) next.delete(walletKey);
      else next.add(walletKey);
      return next;
    });
  }

  if (!setup || walletRows.length === 0) return null;

  function renderLabelCell(args: {
    label: string;
    depth: number;
    expandable?: boolean;
    collapsed?: boolean;
    onToggle?: () => void;
    strong?: boolean;
  }) {
    const {
      label,
      depth,
      expandable = false,
      collapsed: isCollapsed = false,
      onToggle,
      strong,
    } = args;
    return (
      <button
        type="button"
        className={cn(
          "sticky left-0 z-10 flex h-full shrink-0 items-center gap-1.5 border-r border-border pr-2 text-left shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]",
          ROW_LABEL_CLASS,
          "bg-card text-foreground",
          expandable && "hover:bg-muted/40",
          strong && "font-medium",
        )}
        style={{
          width: listWidth,
          paddingLeft: 8 + depth * 14,
          backgroundImage: `linear-gradient(${SECTION_TINT}, ${SECTION_TINT})`,
        }}
        aria-expanded={expandable ? !isCollapsed : undefined}
        onClick={() => {
          if (expandable) onToggle?.();
        }}
      >
        {expandable ? (
          isCollapsed ? (
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          )
        ) : (
          <span className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 flex-1 truncate leading-none">{label}</span>
      </button>
    );
  }

  function renderAmountRow(
    key: string,
    label: string,
    depth: number,
    byColumn: Record<string, DdsWalletCashFlow | null | undefined>,
    options?: {
      expandable?: boolean;
      collapsed?: boolean;
      onToggle?: () => void;
      strong?: boolean;
      /** Always show the metric (footer-style), skip carry-forward hiding. */
      alwaysShow?: boolean;
    },
  ) {
    return (
      <div
        key={key}
        className="flex h-7 shrink-0 border-b border-border/50"
        style={{ height: rowHeight, backgroundColor: SECTION_TINT }}
      >
        {renderLabelCell({
          label,
          depth,
          expandable: options?.expandable,
          collapsed: options?.collapsed,
          onToggle: options?.onToggle,
          strong: options?.strong,
        })}
        <div className="flex h-full shrink-0" style={{ width: chartWidth }}>
          {columns.map((column, columnIndex) => {
            const cf = byColumn[column.key];
            const prevKey = columns[columnIndex - 1]?.key;
            const prevCf = prevKey ? byColumn[prevKey] : null;
            const hasMovement =
              cf != null && (cf.income !== 0 || cf.expense !== 0);
            const current = cf?.[metric] ?? null;
            const previous = prevCf?.[metric] ?? null;
            const metricChanged =
              current != null && (previous == null || previous !== current);
            // Skip carry-forward duplicates unless alwaysShow (header totals).
            const showValue =
              options?.alwaysShow === true || hasMovement || metricChanged;
            const value = showValue ? current : null;
            const amountTitle =
              cf == null
                ? undefined
                : [
                    `Начало: ${cf.opening == null ? "—" : formatEntityDecimalTotal(cf.opening)}`,
                    `Приход: ${formatEntityDecimalTotal(cf.income)}`,
                    `Расход: ${formatEntityDecimalTotal(-Math.abs(cf.expense))}`,
                    `Конец: ${formatEntityDecimalTotal(cf.closing)}`,
                  ].join(" · ");
            return (
              <div
                key={column.key}
                className={cn(
                  "flex h-full items-stretch border-l border-border/40 p-0",
                  isWeekendColumn?.(column) && "bg-muted/30",
                )}
                style={{ width: columnWidth }}
              >
                {paymentColumnCount ? (
                  <div
                    className={cn(
                      "grid size-full",
                      paymentColumnCount === 3 ? "grid-cols-3" : "grid-cols-2",
                    )}
                  >
                    <div className="border-r border-border/30" />
                    {paymentColumnCount === 3 ? (
                      <div className="border-r border-border/30" />
                    ) : null}
                    <CellAmount
                      value={value}
                      title={amountTitle}
                      strong={options?.strong}
                    />
                  </div>
                ) : (
                  <CellAmount
                    value={value}
                    title={amountTitle}
                    strong={options?.strong}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  const idPrefix =
    metric === "opening" ? "hardcode-dds-opening" : "hardcode-dds-closing";

  return (
    <>
      {renderAmountRow(`${idPrefix}-header`, sectionTitle, 0, totalsByColumn, {
        expandable: true,
        collapsed,
        onToggle: () => setCollapsed((value) => !value),
        strong: true,
        alwaysShow: true,
      })}
      {collapsed
        ? null
        : walletRows.flatMap((row) => {
            const isWalletCollapsed = !expandedWallets.has(row.key);
            const rows = [
              renderAmountRow(
                `${idPrefix}-wallet-${row.key}`,
                row.label,
                1,
                row.byColumn,
                {
                  expandable: true,
                  collapsed: isWalletCollapsed,
                  onToggle: () => toggleWalletExpanded(row.key),
                },
              ),
            ];
            if (!isWalletCollapsed) {
              for (const part of WALLET_PARTS) {
                const partByColumn =
                  walletPartByColumn.get(row.walletValueId)?.get(part) ??
                  emptyPartByColumn;
                rows.push(
                  renderAmountRow(
                    `${idPrefix}-wallet-${row.key}:${part}`,
                    partDisplayLabel(part),
                    2,
                    partByColumn,
                  ),
                );
              }
            }
            return rows;
          })}
    </>
  );
}
