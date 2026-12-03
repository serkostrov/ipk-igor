import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { dateOrDash } from "../../deal-card/model/format";
import { DealRecordLink } from "../../deal-card/ui/shared";
import type { UnallocatedReceipt } from "../model/types";
import type { PaymentAmountMode } from "../model/amounts";
import { tableCellClass, tableHeadClass } from "./table-styles";
import type { OpenRecord } from "./types";
import { formatPaymentAmount } from "./format-payment-amount";

/** Incoming DDS operations that no planned payment covers. */
export function UnallocatedTable({
  items,
  amountMode = "gross",
  ddsEntityId,
  onOpenRecord,
}: {
  items: readonly UnallocatedReceipt[];
  amountMode?: PaymentAmountMode;
  ddsEntityId: string | undefined;
  onOpenRecord?: OpenRecord;
}) {
  return (
    <Table
      aria-label="Нераспределённые поступления"
      className="table-fixed text-[13px]"
      containerClassName="overflow-visible"
    >
      <TableHeader>
        <TableRow className="border-0 hover:bg-transparent">
          <TableHead
            scope="col"
            className={`${tableHeadClass} w-[min(28%,8rem)] whitespace-normal`}
          >
            Дата
          </TableHead>
          <TableHead
            scope="col"
            className={`${tableHeadClass} whitespace-normal`}
          >
            Операция ДДС
          </TableHead>
          <TableHead
            scope="col"
            className={`${tableHeadClass} w-[min(34%,12rem)] wrap-anywhere whitespace-normal`}
          >
            Нераспределено
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.receipt.id}>
            <TableCell
              className={`${tableCellClass} wrap-anywhere whitespace-normal`}
            >
              {dateOrDash(item.receipt.date)}
            </TableCell>
            <TableCell
              className={`${tableCellClass} wrap-anywhere whitespace-normal [&>button]:max-w-full`}
            >
              <DealRecordLink
                entityId={ddsEntityId}
                recordId={item.receipt.id}
                title={item.receipt.title}
                onOpenRelation={onOpenRecord}
              />
            </TableCell>
            <TableCell
              className={`${tableCellClass} wrap-anywhere whitespace-normal tabular-nums`}
            >
              {formatPaymentAmount(item, amountMode)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
