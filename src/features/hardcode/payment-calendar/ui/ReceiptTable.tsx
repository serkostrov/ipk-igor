import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { dateOrDash } from "../../deal-card/model/format";
import { DealRecordLink } from "../../deal-card/ui/shared";
import { KIND_LABELS } from "../model/labels";
import type { PaymentAmountMode } from "../model/amounts";
import type { ReceiptRow, summarizeReceiptRows } from "../model/receipt-rows";
import {
  tableCellClass,
  tableFootLabelClass,
  tableFooterClass,
  tableHeadClass,
} from "./table-styles";
import type { OpenRecord } from "./types";
import { formatPaymentAmount } from "./format-payment-amount";

export function ReceiptTable({
  rows,
  totals,
  amountMode,
  ddsEntityId,
  stageEntityId,
  onOpenRecord,
}: {
  rows: readonly ReceiptRow[];
  totals: ReturnType<typeof summarizeReceiptRows>;
  amountMode: PaymentAmountMode;
  ddsEntityId?: string;
  stageEntityId?: string;
  onOpenRecord?: OpenRecord;
}) {
  return (
    <Table
      className="min-w-180 table-fixed text-[13px]"
      containerClassName="overflow-visible"
    >
      <TableHeader>
        <TableRow className="border-0 hover:bg-transparent">
          <TableHead className={`${tableHeadClass} w-36`}>
            Дата поступления
          </TableHead>
          <TableHead className={tableHeadClass}>Операция ДДС</TableHead>
          <TableHead className={`${tableHeadClass} w-44`}>Факт</TableHead>
          <TableHead className={tableHeadClass}>Зачтено в план</TableHead>
          <TableHead className={`${tableHeadClass} w-44`}>
            Нераспределено
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ receipt, links, unallocated }) => (
          <TableRow key={receipt.id} className="border-border/70">
            <TableCell className={tableCellClass}>
              {dateOrDash(receipt.date)}
            </TableCell>
            <TableCell className={tableCellClass}>
              <DealRecordLink
                entityId={ddsEntityId}
                recordId={receipt.id}
                title={receipt.title}
                onOpenRelation={onOpenRecord}
              />
            </TableCell>
            <TableCell className={`${tableCellClass} tabular-nums`}>
              {formatPaymentAmount(receipt, amountMode)}
            </TableCell>
            <TableCell className={tableCellClass}>
              {links.length > 0 ? (
                <ul className="space-y-2">
                  {links.map(({ payment, share }) => (
                    <li key={payment.key} className="min-w-0">
                      <DealRecordLink
                        entityId={stageEntityId}
                        recordId={payment.stage.id}
                        title={payment.stage.name}
                        onOpenRelation={onOpenRecord}
                      />
                      <div className="text-xs text-muted-foreground tabular-nums">
                        {[
                          payment.stage.contract?.name,
                          KIND_LABELS[payment.kind],
                          formatPaymentAmount(share, amountMode),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </TableCell>
            <TableCell className={`${tableCellClass} tabular-nums`}>
              {formatPaymentAmount(unallocated, amountMode)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      <TableFooter className={tableFooterClass}>
        <TableRow className="hover:bg-transparent">
          <TableCell
            colSpan={2}
            className={`${tableCellClass} ${tableFootLabelClass}`}
          >
            По строкам
          </TableCell>
          <TableCell className={`${tableCellClass} tabular-nums`}>
            {formatPaymentAmount(totals.received, amountMode)}
          </TableCell>
          <TableCell />
          <TableCell className={`${tableCellClass} tabular-nums`}>
            {formatPaymentAmount(totals.unallocated, amountMode)}
          </TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}
