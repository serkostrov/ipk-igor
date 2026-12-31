import { useMemo } from "react";
import type {
  Entity,
  EntityRecord,
  EntityValueContext,
} from "@/entities/entity";
import {
  TimelineGroupRecordsDialog,
  type TimelineCellRow,
} from "@/pages/entity/ui/TimelineGroupRecordsDialog";
import { dateOrDash } from "../../deal-card/model/format";
import { getRemainingAmount, type PaymentAmountMode } from "../model/amounts";
import { KIND_LABELS, STATUS_VIEW } from "../model/labels";
import type { PaymentRow } from "../model/types";
import type { OpenRecord } from "./types";
import { formatPaymentAmount } from "./format-payment-amount";

export type GraphCellSelection = {
  label: string;
  period: string;
  rows: PaymentRow[];
};

export function GraphCellDetails({
  selection,
  amountMode,
  onClose,
  entity,
  stageEntityId,
  planRecordOf,
  valueContext,
  onOpenRecord,
  onReceive,
}: {
  selection: GraphCellSelection;
  amountMode: PaymentAmountMode;
  onClose: () => void;
  entity: Entity;
  stageEntityId?: string;
  planRecordOf: (row: PaymentRow) => EntityRecord;
  /** Context of the graph (filters and search over the rows). */
  valueContext: EntityValueContext;
  onOpenRecord?: OpenRecord;
  onReceive?: (row: PaymentRow) => void;
}) {
  const rows = useMemo(
    (): TimelineCellRow[] =>
      selection.rows.map((row) => {
        const targetEntityId = row.sourceEntityId ?? stageEntityId;
        const targetRecordId = row.sourceRecordId ?? row.stage.id;
        return {
          record: planRecordOf(row),
          title: (row.kind === "request"
            ? [row.stage.name, KIND_LABELS[row.kind]]
            : [row.stage.contract?.name, row.stage.name, KIND_LABELS[row.kind]]
          )
            .filter(Boolean)
            .join(" · "),
          period: [
            dateOrDash(row.dueDate),
            STATUS_VIEW[row.status].label,
            "Остаток " +
              formatPaymentAmount(getRemainingAmount(row), amountMode),
          ].join(" · "),
          amount: formatPaymentAmount(row, amountMode),
          onOpen:
            targetEntityId && onOpenRecord
              ? () => onOpenRecord(targetEntityId, targetRecordId)
              : null,
          action:
            onReceive && row.remaining > 0
              ? {
                  label: "Перевести в факт",
                  run: () => {
                    onClose();
                    onReceive(row);
                  },
                }
              : undefined,
        };
      }),
    [
      selection.rows,
      amountMode,
      stageEntityId,
      planRecordOf,
      onOpenRecord,
      onReceive,
      onClose,
    ],
  );
  return (
    <TimelineGroupRecordsDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      entity={entity}
      cellRows={rows}
      valueContext={valueContext}
      groupLabel={selection.label}
      cellLabel={`План · ${selection.period}`}
    />
  );
}
