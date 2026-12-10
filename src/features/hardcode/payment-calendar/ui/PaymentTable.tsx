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
import { dateOrDash } from "../../deal-card/model/format";
import { DealRecordLink, DealStatusBadge } from "../../deal-card/ui/shared";
import {
  addPaymentAmounts,
  getPaidAmount,
  getPaymentAmountDeviation,
  getRemainingAmount,
  type PaymentAmountMode,
} from "../model/amounts";
import { KIND_LABELS, STATUS_VIEW } from "../model/labels";
import { lastReceiptDate } from "../model/schedule";
import {
  PAYMENT_TABLE_COLUMNS,
  tableCellClass,
  tableFootCellClass,
  tableFootLabelClass,
  tableFooterClass,
  tableHeadClass,
} from "./table-styles";
import type { PaymentTableProps } from "./types";
import { PaymentDeviationValue } from "./PaymentDeviationValue";
import { formatPaymentAmount } from "./format-payment-amount";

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
  amountMode = "gross",
  showDeviations = true,
  onReceive,
  onOpenRecord,
}: PaymentTableProps & {
  totals: Pick<
    PaymentCalendarSummary,
    "planned" | "received" | "expected" | "overdue"
  >;
  onReceive?: (row: PaymentRow) => void;
  amountMode?: PaymentAmountMode;
  showDeviations?: boolean;
}) {
  const columns = PAYMENT_TABLE_COLUMNS.filter(
    ({ key }) => key !== "deviation" || showDeviations,
  );
  const tableWidth = columns.reduce((width, column) => width + column.width, 0);
  const footTotals: Partial<
    Record<(typeof PAYMENT_TABLE_COLUMNS)[number]["key"], ReactNode>
  > = {
    plan: formatPaymentAmount(totals.planned, amountMode),
    fact: formatPaymentAmount(totals.received, amountMode),
    deviation: (
      <PaymentDeviationValue
        value={getPaymentAmountDeviation(
          totals.planned,
          totals.received,
          amountMode,
        )}
      />
    ),
    remaining: formatPaymentAmount(
      addPaymentAmounts(totals.expected, totals.overdue),
      amountMode,
    ),
  };

  return (
    <Table
      className="table-fixed w-auto max-w-none text-[13px]"
      containerClassName="overflow-visible"
      style={{ width: tableWidth, minWidth: tableWidth }}
    >
      <colgroup>
        {columns.map((column) => (
          <col
            key={column.key}
            style={{ width: column.width, minWidth: column.width }}
          />
        ))}
      </colgroup>
      <TableHeader>
        <TableRow className="border-0 hover:bg-transparent">
          {columns.map((column) => (
            <TableHead
              key={column.key}
              title={column.label}
              className={cn(tableHeadClass, "min-w-0 overflow-hidden")}
              style={{ width: column.width, minWidth: column.width }}
            >
              <span className="block truncate">{column.label}</span>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody className="[&_tr:last-child]:border-b">
        {rows.map((row) => {
          const { stage } = row;
          const received = getPaidAmount(row);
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
                  entityId={row.sourceEntityId ?? stageEntityId}
                  recordId={row.sourceRecordId ?? stage.id}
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
                {row.kind === "postpay" && stage.acceptanceDays > 0
                  ? formatPeriod(stage.acceptanceDays, stage.acceptanceKind)
                  : "—"}
              </TableCell>
              <TableCell className={tableCellClass}>
                {row.kind === "postpay" && stage.deferralDays > 0
                  ? formatPeriod(stage.deferralDays, stage.deferralKind)
                  : "—"}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                {formatPaymentAmount(row, amountMode)}
              </TableCell>
              {showDeviations ? (
                <TableCell className={cn(tableCellClass, "tabular-nums")}>
                  <PaymentDeviationValue
                    value={getPaymentAmountDeviation(row, received, amountMode)}
                  />
                </TableCell>
              ) : null}
              <TableCell className={tableCellClass}>
                {dateOrDash(lastReceiptDate(row, receiptsById))}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                {formatPaymentAmount(received, amountMode)}
              </TableCell>
              <TableCell className={cn(tableCellClass, "tabular-nums")}>
                {formatPaymentAmount(getRemainingAmount(row), amountMode)}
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
                                  <span className="shrink-0 tabular-nums">
                                    {formatPaymentAmount(share, amountMode)}
                                  </span>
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
          {columns.map((column, index) => (
            <TableCell
              key={column.key}
              className={cn(tableFootCellClass, "py-1 tabular-nums")}
            >
              {index === 0 ? (
                <span className={tableFootLabelClass}>По строкам</span>
              ) : (
                footTotals[column.key]
              )}
            </TableCell>
          ))}
        </TableRow>
      </TableFooter>
    </Table>
  );
}
