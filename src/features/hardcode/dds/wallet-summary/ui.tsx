import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  formatEntityDecimalTotal,
  type Entity,
  type EntityAggregateRow,
  type EntityValueContext,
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
  groupDdsWalletSummaryByLegalEntity,
  type DdsWalletCashFlow,
  type DdsWalletPartBreakdownRow,
  type DdsWalletSummarySetup,
} from "./model";

function formatCashFlowExpense(value: number) {
  return formatEntityDecimalTotal(-Math.abs(value));
}

function CashFlowCells({
  cashFlow,
  strong = false,
  /** For credit parts highlight closing as «использованный». */
  emphasizeClosing = false,
}: {
  cashFlow: DdsWalletCashFlow | null | undefined;
  strong?: boolean;
  emphasizeClosing?: boolean;
}) {
  const cellClass = cn("text-right tabular-nums", strong && "font-medium");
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
      <TableCell
        className={cn(
          cellClass,
          "text-foreground",
          emphasizeClosing && "font-medium",
        )}
      >
        {formatEntityDecimalTotal(cashFlow?.closing ?? 0)}
      </TableCell>
    </>
  );
}

type DdsWalletSummaryTableProps = {
  rows: EntityAggregateRow[];
  /** Wallet × part cash-flow for the same period. */
  partRows?: EntityAggregateRow[];
  /** When true, wallet rows expand inline part breakdown. */
  enablePartBreakdown?: boolean;
  /**
   * When true, skip the outer card chrome (parent already provides the border).
   */
  embedded?: boolean;
  /** Needed to group wallets under юрлицо (Excel form). */
  valueContext?: EntityValueContext;
  opsEntity?: Entity;
  setup?: DdsWalletSummarySetup | null;
};

/**
 * Wallet cash-flow summary in the Excel «Остатки по р/сч» shape:
 * Юрлицо → Кошелёк → части (р/с, депозит, использованный овердрафт/факторинг).
 * Wallet totals = р/с + депозит.
 */
export function DdsWalletSummaryTable({
  rows,
  partRows = [],
  enablePartBreakdown = false,
  embedded = false,
  valueContext,
  opsEntity,
  setup = null,
}: DdsWalletSummaryTableProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const legalGroups = useMemo(() => {
    if (valueContext && opsEntity && setup) {
      return groupDdsWalletSummaryByLegalEntity(
        valueContext,
        opsEntity,
        setup,
        rows,
      );
    }
    return [
      {
        legalEntityId: "__flat__",
        legalEntityLabel: "—",
        wallets: [...rows],
      },
    ];
  }, [opsEntity, rows, setup, valueContext]);

  const showLegalColumn = Boolean(valueContext && opsEntity && setup);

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

  if (rows.length === 0) return null;

  function toggleWallet(walletId: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(walletId)) next.delete(walletId);
      else next.add(walletId);
      return next;
    });
  }

  const bodyRows: ReactNode[] = [];
  for (const group of legalGroups) {
    group.wallets.forEach((row, walletIndex) => {
      const cf = row.cashFlow;
      const walletId = row.groups[0]?.valueId ?? "";
      const label = row.groups[0]?.label ?? "—";
      const parts = breakdownByWallet.get(walletId) ?? [];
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
                !showLegalLabel && "text-transparent",
              )}
            >
              {showLegalLabel ? group.legalEntityLabel : "—"}
            </TableCell>
          ) : null}
          <TableCell className="whitespace-nowrap font-medium">
            {canExpand ? (
              <button
                type="button"
                className="inline-flex max-w-full items-center gap-1.5 text-left"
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
              <span className="inline-flex items-center gap-1.5">
                <span className="size-3.5 shrink-0" aria-hidden />
                {label}
              </span>
            )}
          </TableCell>
          <CashFlowCells cashFlow={cf} />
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
                <TableCell className="border-l-0 py-2" />
              ) : null}
              <TableCell
                className={cn(
                  "whitespace-nowrap border-l-2 border-border/60 py-2 pl-8 text-sm",
                  own ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {part.label}
              </TableCell>
              <CashFlowCells
                cashFlow={part.cashFlow}
                emphasizeClosing={credit}
              />
            </TableRow>,
          );
        }
      }
    });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        className={
          embedded
            ? "min-h-0 flex-1 overflow-auto"
            : "max-h-[min(20rem,40vh)] min-h-0 overflow-auto rounded-xl border border-border bg-card shadow-xs"
        }
      >
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {showLegalColumn ? (
                <TableHead className="whitespace-nowrap">
                  Юридическое лицо
                </TableHead>
              ) : null}
              <TableHead className="whitespace-nowrap">Кошелёк</TableHead>
              <TableHead className="whitespace-nowrap text-right">
                Остаток на начало периода
              </TableHead>
              <TableHead className="whitespace-nowrap text-right">
                Сумма прихода
              </TableHead>
              <TableHead className="whitespace-nowrap text-right">
                Сумма расхода
              </TableHead>
              <TableHead className="whitespace-nowrap text-right">
                Остаток на конец периода
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{bodyRows}</TableBody>
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              {showLegalColumn ? (
                <TableCell className="font-medium text-foreground">
                  Итого
                </TableCell>
              ) : null}
              <TableCell
                className={
                  showLegalColumn ? undefined : "font-medium text-foreground"
                }
              >
                {showLegalColumn ? null : "Итого"}
              </TableCell>
              <CashFlowCells
                strong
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
