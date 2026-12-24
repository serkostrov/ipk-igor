import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  formatEntityDecimalTotal,
  type EntityAggregateRow,
} from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  DDS_EXPENSE_AMOUNT_CLASS,
  DDS_INCOME_AMOUNT_CLASS,
} from "../amount-tone";
import { isCreditPart, isOwnCashPart } from "./balance-engine";
import {
  buildDdsWalletPartBreakdown,
  type DdsWalletCashFlow,
  type DdsWalletPartBreakdownRow,
  type DdsWalletSummaryLegalGroup,
} from "./model";

function formatCashFlowExpense(value: number) {
  return formatEntityDecimalTotal(-Math.abs(value));
}

function CashFlowCells({
  cashFlow,
  strong = false,
  compact = false,
  /** For credit parts highlight closing as «использованный». */
  emphasizeClosing = false,
  /** Registry remainder: only the balance as of the requested date. */
  closingOnly = false,
}: {
  cashFlow: DdsWalletCashFlow | null | undefined;
  strong?: boolean;
  compact?: boolean;
  emphasizeClosing?: boolean;
  closingOnly?: boolean;
}) {
  const cellClass = cn(
    "text-right tabular-nums",
    compact && "py-1",
    strong && "font-medium",
  );
  const closingCell = (
    <TableCell
      className={cn(
        cellClass,
        "text-foreground",
        emphasizeClosing && "font-medium",
      )}
    >
      {formatEntityDecimalTotal(cashFlow?.closing ?? 0)}
    </TableCell>
  );
  if (closingOnly) return closingCell;
  return (
    <>
      <TableCell className={cn(cellClass, "text-foreground")}>
        {cashFlow?.opening == null
          ? "—"
          : formatEntityDecimalTotal(cashFlow.opening)}
      </TableCell>
      <TableCell className={cn(cellClass, DDS_INCOME_AMOUNT_CLASS)}>
        {formatEntityDecimalTotal(cashFlow?.income ?? 0)}
      </TableCell>
      <TableCell className={cn(cellClass, DDS_EXPENSE_AMOUNT_CLASS)}>
        {formatCashFlowExpense(cashFlow?.expense ?? 0)}
      </TableCell>
      {closingCell}
    </>
  );
}

type DdsWalletSummaryTableProps = {
  rows: EntityAggregateRow[];
  /** Wallet × part cash-flow for the same period. */
  partRows?: EntityAggregateRow[];
  /**
   * The safes of the wallets — wallet × р/с × safe cash-flow, drawn under the
   * «Расчетный счет» row of their wallet.
   */
  safeRows?: EntityAggregateRow[];
  /** When true, wallet rows expand inline part breakdown. */
  enablePartBreakdown?: boolean;
  /** Dense rows — for the table placed right above a register. */
  compact?: boolean;
  /**
   * When true, skip the outer card chrome (parent already provides the border).
   */
  embedded?: boolean;
  /**
   * Wallet rows already grouped under юрлицо (resolved on the server).
   * Without it the rows come in one flat list.
   */
  legalGroups?: DdsWalletSummaryLegalGroup[];
  /**
   * Show only the closing remainder. Used by the payment registry, which
   * asks for the balance on the current date rather than a cash-flow period.
   */
  closingOnly?: boolean;
};

/**
 * Wallet cash-flow summary in the Excel «Остатки по р/сч» shape:
 * Юрлицо → Кошелёк → части (р/с, депозит, использованный овердрафт/факторинг).
 * Wallet totals = р/с + депозит.
 */
export function DdsWalletSummaryTable({
  rows,
  partRows = [],
  safeRows = [],
  enablePartBreakdown = false,
  compact = false,
  embedded = false,
  legalGroups,
  closingOnly = false,
}: DdsWalletSummaryTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const showLegalColumn = legalGroups != null;

  const footer = useMemo(
    () =>
      rows.reduce(
        (acc, row) => {
          const cf = row.cashFlow;
          if (!cf) return acc;
          return {
            opening:
              cf.opening == null
                ? acc.opening
                : (acc.opening ?? 0) + cf.opening,
            income: acc.income + cf.income,
            expense: acc.expense + cf.expense,
            closing: acc.closing + cf.closing,
            hasOpening: acc.hasOpening || cf.opening != null,
          };
        },
        {
          opening: null as number | null,
          income: 0,
          expense: 0,
          closing: 0,
          hasOpening: false,
        },
      ),
    [rows],
  );

  const breakdownByWallet = useMemo(() => {
    const map = new Map<string, DdsWalletPartBreakdownRow[]>();
    if (!enablePartBreakdown || partRows.length === 0) return map;
    for (const row of rows) {
      const walletId = row.groups[0]?.valueId ?? "";
      if (!walletId) continue;
      map.set(
        walletId,
        buildDdsWalletPartBreakdown(partRows, walletId, {
          includeInactive: true,
        }),
      );
    }
    return map;
  }, [enablePartBreakdown, partRows, rows]);

  // The safes of every wallet, in the order they were built.
  const safesByWallet = useMemo(() => {
    const map = new Map<string, EntityAggregateRow[]>();
    for (const row of safeRows) {
      const walletId = row.groups[0]?.valueId ?? "";
      if (!walletId || !row.cashFlow) continue;
      const list = map.get(walletId);
      if (list) list.push(row);
      else map.set(walletId, [row]);
    }
    return map;
  }, [safeRows]);

  if (rows.length === 0) return null;

  function toggleWallet(walletId: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(walletId)) next.delete(walletId);
      else next.add(walletId);
      return next;
    });
  }

  const groups: DdsWalletSummaryLegalGroup[] = legalGroups ?? [
    { legalEntityId: "", legalEntityLabel: "", wallets: rows },
  ];

  const bodyRows: ReactNode[] = [];
  for (const group of groups) {
    group.wallets.forEach((row, walletIndex) => {
      const cf = row.cashFlow;
      const walletId = row.groups[0]?.valueId ?? "";
      const label = row.groups[0]?.label ?? "—";
      const parts = breakdownByWallet.get(walletId) ?? [];
      const safes = safesByWallet.get(walletId) ?? [];
      const canExpand =
        enablePartBreakdown && parts.length > 0 && Boolean(walletId);
      const isOpen = expanded.has(walletId);
      const showLegalLabel = walletIndex === 0;

      bodyRows.push(
        <TableRow
          key={row.key}
          className={cn(
            "transition-colors",
            canExpand && isOpen
              ? "bg-muted/15 hover:bg-muted/15"
              : canExpand
                ? "cursor-pointer hover:bg-muted/40"
                : "hover:bg-transparent",
          )}
          onClick={canExpand ? () => toggleWallet(walletId) : undefined}
        >
          {showLegalColumn ? (
            <TableCell
              className={cn(
                "align-top whitespace-nowrap font-medium text-foreground",
                compact && "py-1",
                !showLegalLabel && "text-transparent",
              )}
            >
              {showLegalLabel ? group.legalEntityLabel : "—"}
            </TableCell>
          ) : null}
          <TableCell
            className={cn("whitespace-nowrap font-medium", compact && "py-1")}
          >
            {canExpand ? (
              <button
                type="button"
                className={cn(
                  "inline-flex max-w-full items-center gap-1.5 text-left",
                  compact && "align-top",
                )}
                aria-expanded={isOpen}
                aria-label={
                  isOpen
                    ? `Свернуть части кошелька «${label}»`
                    : `Раскрыть части кошелька «${label}»`
                }
                onClick={(event) => {
                  event.stopPropagation();
                  toggleWallet(walletId);
                }}
              >
                {isOpen ? (
                  <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{label}</span>
              </button>
            ) : (
              <span
                className={cn(
                  "inline-flex items-center gap-1.5",
                  compact && "align-top",
                )}
              >
                <span className="size-3.5 shrink-0" aria-hidden />
                {label}
              </span>
            )}
          </TableCell>
          <CashFlowCells
            cashFlow={cf}
            compact={compact}
            closingOnly={closingOnly}
          />
        </TableRow>,
      );

      if (canExpand && isOpen) {
        for (const part of parts) {
          const credit = isCreditPart(part.part);
          const own = isOwnCashPart(part.part) || part.part == null;
          bodyRows.push(
            <TableRow
              key={`${row.key}:${part.key}`}
              className="bg-muted/10 hover:bg-muted/20"
            >
              {showLegalColumn ? (
                <TableCell
                  className={cn("border-l-0", compact ? "py-1" : "py-2")}
                />
              ) : null}
              <TableCell
                className={cn(
                  "whitespace-nowrap border-l-2 border-border/60 pl-8 text-sm",
                  compact ? "py-1" : "py-2",
                  own ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {part.label}
              </TableCell>
              <CashFlowCells
                cashFlow={part.cashFlow}
                compact={compact}
                emphasizeClosing={credit}
                closingOnly={closingOnly}
              />
            </TableRow>,
          );
          // The safes break the settlement account down: each adds up to its
          // share, the last one — to the money of р/с outside them.
          if (part.part !== "main") continue;
          for (const safe of safes) {
            bodyRows.push(
              <TableRow
                key={safe.key}
                className="bg-muted/10 hover:bg-muted/20"
                data-dds-safe-row={safe.key}
              >
                {showLegalColumn ? (
                  <TableCell
                    className={cn("border-l-0", compact ? "py-1" : "py-2")}
                  />
                ) : null}
                <TableCell
                  className={cn(
                    "whitespace-nowrap border-l-2 border-border/60 pl-12 text-sm text-muted-foreground",
                    compact ? "py-1" : "py-2",
                  )}
                >
                  {safe.groups[2]?.label}
                </TableCell>
                <CashFlowCells
                  cashFlow={safe.cashFlow}
                  compact={compact}
                  closingOnly={closingOnly}
                />
              </TableRow>,
            );
          }
        }
      }
    });
  }

  // A compact table shares its row with the filters: the two long headers
  // fold onto a second line for the amounts to fit.
  const headClass = compact ? "h-8" : "whitespace-nowrap";
  const longHeadClass = cn(headClass, compact && "whitespace-normal");

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        className={
          embedded
            ? "flex min-h-0 flex-1 flex-col overflow-hidden"
            : "flex h-full max-h-[min(20rem,40vh)] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs"
        }
      >
        <Table
          containerClassName="min-h-0 flex-1 overflow-auto"
          className={cn("h-full", closingOnly && "table-fixed")}
        >
          {closingOnly ? (
            <colgroup>
              {showLegalColumn ? <col className="w-[38%]" /> : null}
              <col />
              <col className="w-32" />
            </colgroup>
          ) : null}
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {showLegalColumn ? (
                <TableHead className={headClass}>Юридическое лицо</TableHead>
              ) : null}
              <TableHead className={headClass}>Кошелёк</TableHead>
              {closingOnly ? (
                <TableHead className={cn(headClass, "text-right")}>
                  Остаток
                </TableHead>
              ) : (
                <>
                  <TableHead className={cn(longHeadClass, "text-right")}>
                    Остаток на начало периода
                  </TableHead>
                  <TableHead className={cn(headClass, "text-right")}>
                    Сумма прихода
                  </TableHead>
                  <TableHead className={cn(headClass, "text-right")}>
                    Сумма расхода
                  </TableHead>
                  <TableHead className={cn(longHeadClass, "text-right")}>
                    Остаток на конец периода
                  </TableHead>
                </>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {bodyRows}
            <TableRow
              aria-hidden
              className="h-full border-0 hover:bg-transparent"
            >
              <TableCell
                colSpan={
                  showLegalColumn ? (closingOnly ? 3 : 6) : closingOnly ? 2 : 5
                }
                className="p-0"
              />
            </TableRow>
          </TableBody>
          <TableFooter className="sticky bottom-0 z-[1] border-t border-border bg-muted">
            <TableRow className="hover:bg-transparent">
              {showLegalColumn ? (
                <TableCell
                  className={cn(
                    "font-medium text-foreground",
                    compact && "py-1",
                  )}
                >
                  Итого
                </TableCell>
              ) : null}
              <TableCell
                className={cn(
                  showLegalColumn ? undefined : "font-medium text-foreground",
                  compact && "py-1",
                )}
              >
                {showLegalColumn ? null : "Итого"}
              </TableCell>
              <CashFlowCells
                strong
                compact={compact}
                closingOnly={closingOnly}
                cashFlow={{
                  opening: footer.hasOpening ? (footer.opening ?? 0) : null,
                  income: footer.income,
                  expense: footer.expense,
                  closing: footer.closing,
                }}
              />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </div>
  );
}
