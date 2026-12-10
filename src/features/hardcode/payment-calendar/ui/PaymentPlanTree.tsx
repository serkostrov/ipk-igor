import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { DealRecordLink } from "../../deal-card/ui/shared";
import {
  getPaymentAmountDeviation,
  type PaymentAmountMode,
} from "../model/amounts";
import {
  buildPaymentPlanTrees,
  type PaymentPlanNode,
} from "../model/plan-tree";
import type { PaymentRow } from "../model/types";
import { PaymentDeviationValue } from "./PaymentDeviationValue";
import { formatPaymentAmount } from "./format-payment-amount";
import { tableCellClass, tableHeadClass } from "./table-styles";
import type { OpenRecord } from "./types";

export function PaymentPlanTree({
  rows,
  amountMode,
  showDeviations,
  stageEntityId,
  onOpenRecord,
}: {
  rows: readonly PaymentRow[];
  amountMode: PaymentAmountMode;
  showDeviations: boolean;
  stageEntityId?: string;
  onOpenRecord?: OpenRecord;
}) {
  const roots = useMemo(
    () => buildPaymentPlanTrees(rows, stageEntityId),
    [rows, stageEntityId],
  );
  const [expanded, setExpanded] = useState(() => new Set<string>());

  function toggle(key: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderNode(node: PaymentPlanNode, depth: number) {
    const expandable = node.children.length > 0;
    const open = expanded.has(node.key);
    return (
      <TableRow key={node.key} className="hover:bg-muted/30">
        <TableCell className={tableCellClass}>
          <div
            className="flex min-w-0 items-center gap-1"
            style={{ paddingLeft: depth * 16 }}
          >
            {expandable ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 min-w-0 justify-start px-1 text-xs font-normal"
                aria-expanded={open}
                onClick={() => toggle(node.key)}
              >
                {open ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
                <span className="truncate">{node.label}</span>
              </Button>
            ) : (
              <div className="min-w-0 truncate pl-6 text-xs">
                <DealRecordLink
                  entityId={node.ref?.entityId ?? undefined}
                  recordId={node.ref?.id ?? ""}
                  title={node.label}
                  onOpenRelation={onOpenRecord}
                />
              </div>
            )}
          </div>
        </TableCell>
        <TableCell className={`${tableCellClass} text-xs tabular-nums`}>
          {formatPaymentAmount(node.planned, amountMode)}
        </TableCell>
        {showDeviations ? (
          <TableCell className={`${tableCellClass} text-xs tabular-nums`}>
            <PaymentDeviationValue
              value={getPaymentAmountDeviation(
                node.planned,
                node.received,
                amountMode,
              )}
            />
          </TableCell>
        ) : null}
        <TableCell className={`${tableCellClass} text-xs tabular-nums`}>
          {formatPaymentAmount(node.received, amountMode)}
        </TableCell>
        <TableCell className={`${tableCellClass} text-xs tabular-nums`}>
          {formatPaymentAmount(node.remaining, amountMode)}
        </TableCell>
      </TableRow>
    );
  }

  function visibleRows(node: PaymentPlanNode, depth: number): ReactNode[] {
    const result: ReactNode[] = [renderNode(node, depth)];
    if (expanded.has(node.key)) {
      for (const child of node.children)
        result.push(...visibleRows(child, depth + 1));
    }
    return result;
  }

  return (
    <section
      aria-label="Дерево плановых операций"
      className="shrink-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs"
    >
      <div className="max-h-64 overflow-auto">
        <Table
          className="table-fixed"
          containerClassName="overflow-visible"
          style={{ minWidth: showDeviations ? 880 : 752 }}
        >
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={tableHeadClass}>
                Плановые операции
              </TableHead>
              <TableHead className={`${tableHeadClass} w-44`}>План</TableHead>
              {showDeviations ? (
                <TableHead className={`${tableHeadClass} w-32`}>
                  Отклонение
                </TableHead>
              ) : null}
              <TableHead className={`${tableHeadClass} w-44`}>Факт</TableHead>
              <TableHead className={`${tableHeadClass} w-32`}>
                Остаток
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{roots.flatMap((root) => visibleRows(root, 0))}</TableBody>
        </Table>
      </div>
    </section>
  );
}
