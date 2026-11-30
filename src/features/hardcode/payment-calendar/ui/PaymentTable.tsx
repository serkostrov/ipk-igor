import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Button } from "@/shared/ui/button";
import type { ReactNode } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/shared/ui/popover";
import type { PaymentCalendarSummary, PaymentRow } from "../model/types";
import { cn } from "@/shared/lib/cn";
import { dateOrDash, moneyOrDash } from "../../deal-card/model/format";
import { DealRecordLink, DealStatusBadge } from "../../deal-card/ui/shared";
import { getPaidAmount, paymentDeviation } from "../model/amounts";
import { KIND_LABELS, STATUS_VIEW } from "../model/labels";
import { lastReceiptDate } from "../model/schedule";
import {
  PAYMENT_TABLE_COLUMNS,
  PAYMENT_TABLE_MIN_WIDTH,
  tableCellClass,
  tableFootCellClass,
  tableFootLabelClass,
  tableFooterClass,
  tableHeadClass,
} from "./table-styles";
import type { PaymentTableProps } from "./types";
import {
  PaymentAmountBreakdown,
  PaymentDeviationValue,
} from "./PaymentAmountBreakdown";

const PLAN_COLUMN = 8;
const FACT_COLUMN = 10;
const DEVIATION_COLUMN = 11;
const REMAINING_COLUMN = 12;

/** «5 раб. дн.» / «10 кал. дн.»; «—», когда срок не задан. */
function formatPeriod(days: number, kind: "calendar" | "business") {
  if (days <= 0) return "—";
  return `${days} ${kind === "business" ? "раб." : "кал."} дн.`;
}

/** One flat row per payment — the same table look as the DDS section. */
export function PaymentTable({
  rows,
  receiptsById,
  stageEntityId,
  ddsEntityId,
  totals,
  onReceive,
  onOpenRecord,
}: PaymentTableProps & {
  totals: Pick<
    PaymentCalendarSummary,
    "planned" | "received" | "expected" | "overdue"
  >;
  onReceive?: (row: PaymentRow) => void;
}) {
  const footTotals: Partial<Record<number, ReactNode>> = {
    [PLAN_COLUMN]: <PaymentAmountBreakdown amount={totals.planned} />,
    [FACT_COLUMN]: <PaymentAmountBreakdown amount={totals.received} />,
    [DEVIATION_COLUMN]: (
      <PaymentDeviationValue
        value={paymentDeviation(totals.planned.amount, totals.received.amount)}
      />
    ),
    [REMAINING_COLUMN]: moneyOrDash(totals.expected + totals.overdue),
  };

  return (
    <Table
      className="table-fixed text-[13px]"
      containerClassName="overflow-visible"
      style={{ minWidth: PAYMENT_TABLE_MIN_WIDTH }}
    >
      <TableHeader>
        <TableRow className="border-0 hover:bg-transparent">
          {PAYMENT_TABLE_COLUMNS.map((column) => (
            <TableHead
              key={column.label}
              className={tableHeadClass}
              style={{ width: column.width }}
            >
              {column.label}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody className="[&_tr:last-child]:border-b">
        {rows.map((row) => {
          const { stage } = row;
          const status = STATUS_VIEW[row.status];
          const firstReceipt = row.receipts[0];
          const receipt = firstReceipt
            ? receiptsById.get(firstReceipt.receiptId)
            : undefined;
          const extra = row.receipts.length - 1;
          return (
            <TableRow key={row.key} className="border-border/70">
              <TableCell
                className={cn(tableCellClass, "font-medium text-foreground")}
              >
                {dateOrDash(row.dueDate)}
              </TableCell>
              <TableCell className={cn(tableCellClass, "truncate")}>
                {stage.contract ? (
                  <DealRecordLink
                    entityId={stage.contract.entityId ?? undefined}
                    recordId={stage.contract.id}
                    title={stage.contract.name}
                    onOpenRelation={onOpenRecord}
                  />
                ) : (
                  <span className="text-muted-foreground/50">—</span>
                )}
              </TableCell>
              <TableCell className={cn(tableCellClass, "truncate")}>
                <DealRecordLink
                  entityId={stageEntityId}
                  recordId={stage.id}
                  title={stage.name}
                  onOpenRelation={onOpenRecord}
                />
              </TableCell>
              <TableCell
                className={cn(tableCellClass, "truncate")}
                title={stage.legal?.name}
              >
                {stage.legal?.name ?? "—"}
              </TableCell>
              <TableCell
                className={cn(tableCellClass, "truncate")}
                title={stage.counterparty?.name}
              >
                {stage.counterparty?.name ?? "—"}
              </TableCell>
              <TableCell className={tableCellClass}>
                {KIND_LABELS[row.kind]}
              </TableCell>
              <TableCell className={tableCellClass}>
                {row.kind === "postpay"
                  ? formatPeriod(stage.acceptanceDays, stage.acceptanceKind)
                  : "—"}
              </TableCell>
              <TableCell className={tableCellClass}>
                {row.kind === "postpay"
                  ? formatPeriod(stage.deferralDays, stage.deferralKind)
                  : "—"}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                <PaymentAmountBreakdown amount={row} />
              </TableCell>
              <TableCell className={tableCellClass}>
                {dateOrDash(lastReceiptDate(row, receiptsById))}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                <PaymentAmountBreakdown amount={getPaidAmount(row)} />
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                <PaymentDeviationValue
                  value={paymentDeviation(row.amount, row.paid)}
                />
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                {moneyOrDash(row.remaining)}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                {row.overdueDays > 0 ? row.overdueDays : "—"}
              </TableCell>
              <TableCell className={tableCellClass}>
                <DealStatusBadge tone={status.tone}>
                  {status.label}
                </DealStatusBadge>
              </TableCell>
              <TableCell className={tableCellClass}>
                {firstReceipt ? (
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate">
                      <DealRecordLink
                        entityId={ddsEntityId}
                        recordId={firstReceipt.receiptId}
                        title={receipt?.title ?? firstReceipt.receiptId}
                        onOpenRelation={onOpenRecord}
                      />
                    </span>
                    {extra > 0 ? (
                      <Popover>
                        <PopoverTrigger
                          className="shrink-0 rounded-md bg-muted px-1.5 py-1 text-xs font-semibold text-muted-foreground hover:bg-accent"
                          aria-label={`Показать все операции ДДС (${row.receipts.length})`}
                        >
                          +{extra}
                        </PopoverTrigger>
                        <PopoverContent className="w-80">
                          <PopoverTitle>Операции ДДС</PopoverTitle>
                          <ul className="max-h-64 divide-y divide-border overflow-y-auto">
                            {row.receipts.map((share) => {
                              const item = receiptsById.get(share.receiptId);
                              return (
                                <li
                                  key={share.receiptId}
                                  className="flex justify-between gap-2 py-2"
                                >
                                  <div className="min-w-0">
                                    <DealRecordLink
                                      entityId={ddsEntityId}
                                      recordId={share.receiptId}
                                      title={item?.title ?? share.receiptId}
                                      onOpenRelation={onOpenRecord}
                                    />
                                    <p className="text-xs text-muted-foreground">
                                      {dateOrDash(item?.date)}
                                    </p>
                                  </div>
                                  <div className="w-36 shrink-0">
                                    <PaymentAmountBreakdown amount={share} />
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </PopoverContent>
                      </Popover>
                    ) : null}
                  </span>
                ) : (
                  <span className="text-muted-foreground/50">—</span>
                )}
              </TableCell>
              <TableCell className={tableCellClass}>
                {onReceive && row.remaining > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onReceive(row)}
                  >
                    Оформить
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
      <TableFooter className={tableFooterClass}>
        <TableRow className="h-9 hover:bg-transparent">
          {PAYMENT_TABLE_COLUMNS.map((column, index) => (
            <TableCell
              key={column.label}
              className={cn(tableFootCellClass, "py-1 tabular-nums")}
            >
              {index === 0 ? (
                <span className={tableFootLabelClass}>По строкам</span>
              ) : (
                footTotals[index]
              )}
            </TableCell>
          ))}
        </TableRow>
      </TableFooter>
    </Table>
  );
}
