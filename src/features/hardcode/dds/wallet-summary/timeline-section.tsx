import { useMemo, useState } from "react";
import { formatEntityDecimalTotal } from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import { DdsTimelineAmountCell, DdsTimelineRow } from "../timeline-cells";
import { WALLET_PARTS } from "../wallet-parts";
import { partDisplayLabel } from "./balance-engine";
import type {
  DdsWalletCashFlow,
  DdsWalletTimelineBalances,
  DdsWalletTimelineColumn,
} from "./model";

type BalanceMetric = "opening" | "closing";

export type DdsWalletTimelineSectionProps = {
  /** Period balances of every wallet, counted on the server. */
  balances: DdsWalletTimelineBalances;
  /** The balances are still being read — the header stays, cells are blank. */
  loading?: boolean;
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

const DEFAULT_TITLE: Record<BalanceMetric, string> = {
  opening: "Остаток на начало периода",
  closing: "Остаток на конец периода",
};

/**
 * Wallet × part balance tree for the DDS timeline.
 * Place with `metric="opening"` at the top and `metric="closing"` at the bottom.
 */
export function DdsWalletTimelineSection({
  balances,
  loading = false,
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

  const { walletRows, totalsByColumn, walletPartByColumn } = balances;

  const emptyPartByColumn = useMemo(() => {
    const byColumn: Record<string, DdsWalletCashFlow | null> = {};
    for (const column of columns) byColumn[column.key] = null;
    return byColumn;
  }, [columns]);

  // No wallets bound — nothing to draw. While loading the empty header holds
  // the strip's place so the graph does not jump when the balances arrive.
  if (walletRows.length === 0 && !loading) return null;

  function toggleWalletExpanded(walletKey: string) {
    setExpandedWallets((prev) => {
      const next = new Set(prev);
      if (next.has(walletKey)) next.delete(walletKey);
      else next.add(walletKey);
      return next;
    });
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
      <DdsTimelineRow
        key={key}
        label={label}
        depth={depth}
        columns={columns}
        listWidth={listWidth}
        chartWidth={chartWidth}
        columnWidth={columnWidth}
        rowHeight={rowHeight}
        isWeekendColumn={isWeekendColumn}
        expandable={options?.expandable}
        collapsed={options?.collapsed}
        onToggle={options?.onToggle}
        strong={options?.strong}
      >
        {(column, columnIndex) => {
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
          if (!paymentColumnCount) {
            return (
              <DdsTimelineAmountCell
                value={value}
                title={amountTitle}
                strong={options?.strong}
              />
            );
          }
          return (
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
              <DdsTimelineAmountCell
                value={value}
                title={amountTitle}
                strong={options?.strong}
              />
            </div>
          );
        }}
      </DdsTimelineRow>
    );
  }

  const idPrefix =
    metric === "opening" ? "hardcode-dds-opening" : "hardcode-dds-closing";

  return (
    <>
      {renderAmountRow(`${idPrefix}-header`, sectionTitle, 0, totalsByColumn, {
        expandable: walletRows.length > 0,
        collapsed,
        onToggle: () => setCollapsed((value) => !value),
        strong: true,
        alwaysShow: true,
      })}
      {collapsed
        ? null
        : walletRows.flatMap((row) => {
            const isWalletCollapsed = !expandedWallets.has(row.walletId);
            const rows = [
              renderAmountRow(
                `${idPrefix}-wallet-${row.walletId}`,
                row.label,
                1,
                row.byColumn,
                {
                  expandable: true,
                  collapsed: isWalletCollapsed,
                  onToggle: () => toggleWalletExpanded(row.walletId),
                },
              ),
            ];
            if (!isWalletCollapsed) {
              for (const part of WALLET_PARTS) {
                const partByColumn =
                  walletPartByColumn.get(row.walletId)?.get(part) ??
                  emptyPartByColumn;
                rows.push(
                  renderAmountRow(
                    `${idPrefix}-wallet-${row.walletId}:${part}`,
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
