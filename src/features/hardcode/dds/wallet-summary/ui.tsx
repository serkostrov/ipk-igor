import { useMemo, useState } from "react";
import {
  formatEntityDecimalTotal,
  type EntityAggregateRow,
} from "@/entities/entity";
import { cn } from "@/shared/lib/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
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
import {
  buildDdsWalletPartBreakdown,
  type DdsWalletCashFlow,
  type DdsWalletPartBreakdownRow,
} from "./model";

function formatCashFlowExpense(value: number) {
  return formatEntityDecimalTotal(-Math.abs(value));
}

function CashFlowCells({
  cashFlow,
  strong = false,
}: {
  cashFlow: DdsWalletCashFlow | null | undefined;
  strong?: boolean;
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
      <TableCell className={cn(cellClass, "text-foreground")}>
        {formatEntityDecimalTotal(cashFlow?.closing ?? 0)}
      </TableCell>
    </>
  );
}

type SelectedWallet = {
  valueId: string;
  label: string;
  cashFlow: DdsWalletCashFlow | null;
};

type DdsWalletSummaryTableProps = {
  rows: EntityAggregateRow[];
  /** Wallet × part cash-flow for the same period. */
  partRows?: EntityAggregateRow[];
  /** When true, wallet rows open the part breakdown dialog. */
  enablePartBreakdown?: boolean;
  /**
   * When true, skip the outer card chrome (parent already provides the border).
   */
  embedded?: boolean;
};

/**
 * Compact wallet cash-flow summary (opening / income / expense / closing).
 * Whole wallet row opens a dialog with split by «Часть кошелька».
 */
export function DdsWalletSummaryTable({
  rows,
  partRows = [],
  enablePartBreakdown = false,
  embedded = false,
}: DdsWalletSummaryTableProps) {
  const [selected, setSelected] = useState<SelectedWallet | null>(null);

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

  const breakdown = useMemo((): DdsWalletPartBreakdownRow[] => {
    if (!selected) return [];
    return buildDdsWalletPartBreakdown(partRows, selected.valueId);
  }, [partRows, selected]);

  if (rows.length === 0) return null;

  function openWallet(row: EntityAggregateRow) {
    const cf = row.cashFlow;
    setSelected({
      valueId: row.groups[0]?.valueId ?? "",
      label: row.groups[0]?.label ?? "—",
      cashFlow: cf
        ? {
            opening: cf.opening,
            income: cf.income,
            expense: cf.expense,
            closing: cf.closing,
          }
        : null,
    });
  }

  return (
    <>
      <div
        className={
          embedded
            ? "min-h-0 flex-1 overflow-auto"
            : "max-h-[min(16rem,35vh)] min-h-0 overflow-auto rounded-xl border border-border bg-card shadow-xs"
        }
      >
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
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
          <TableBody>
            {rows.map((row) => {
              const cf = row.cashFlow;
              const label = row.groups[0]?.label ?? "—";
              return (
                <TableRow
                  key={row.key}
                  className={cn(
                    enablePartBreakdown
                      ? "cursor-pointer hover:bg-muted/40"
                      : "hover:bg-transparent",
                  )}
                  tabIndex={enablePartBreakdown ? 0 : undefined}
                  role={enablePartBreakdown ? "button" : undefined}
                  onClick={
                    enablePartBreakdown ? () => openWallet(row) : undefined
                  }
                  onKeyDown={
                    enablePartBreakdown
                      ? (event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            openWallet(row);
                          }
                        }
                      : undefined
                  }
                >
                  <TableCell
                    className={cn(
                      "whitespace-nowrap font-medium",
                      enablePartBreakdown && "text-foreground",
                    )}
                  >
                    {label}
                  </TableCell>
                  <CashFlowCells cashFlow={cf} />
                </TableRow>
              );
            })}
          </TableBody>
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              <TableCell className="font-medium text-foreground">
                Итого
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

      <Dialog
        open={selected != null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="gap-4 sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="truncate">
              {selected?.label ?? "Кошелёк"}
            </DialogTitle>
            <DialogDescription>
              Разбивка по частям кошелька за выбранный период
            </DialogDescription>
          </DialogHeader>

          {breakdown.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
              Нет сумм с заполненной частью кошелька
            </p>
          ) : (
            <div className="overflow-auto rounded-xl border border-border">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="whitespace-nowrap">
                      Часть кошелька
                    </TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      Начало
                    </TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      Приход
                    </TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      Расход
                    </TableHead>
                    <TableHead className="whitespace-nowrap text-right">
                      Конец
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {breakdown.map((row) => (
                    <TableRow key={row.key} className="hover:bg-muted/30">
                      <TableCell className="whitespace-nowrap font-medium">
                        {row.label}
                      </TableCell>
                      <CashFlowCells cashFlow={row.cashFlow} />
                    </TableRow>
                  ))}
                </TableBody>
                {selected?.cashFlow ? (
                  <TableFooter>
                    <TableRow className="hover:bg-transparent">
                      <TableCell className="font-medium text-foreground">
                        Итого по кошельку
                      </TableCell>
                      <CashFlowCells strong cashFlow={selected.cashFlow} />
                    </TableRow>
                  </TableFooter>
                ) : null}
              </Table>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
