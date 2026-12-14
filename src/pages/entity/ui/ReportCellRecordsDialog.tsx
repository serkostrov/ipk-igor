import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  formatEntityDecimalTotal,
  formatRecordFieldValue,
  getEntityFieldFractionDigits,
  getEntityRecordsByIds,
  getEntityTimelineSetup,
  getRecordFieldNumber,
  useEnsureRecordsByIds,
  useEntityValueContext,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { retainVisibleEntityRecords } from "@/entities/access";
import { TimelineGroupRecordsDialog } from "./TimelineGroupRecordsDialog";

const NO_RECORDS: readonly EntityRecord[] = [];
const NO_IDS: readonly string[] = [];

/** Records behind a figure of a report or a dashboard. */
export type ReportCellRecords = {
  recordIds: string[];
  /** The row of the cell. */
  title: string;
  cellLabel: string;
} & (
  | { negativeIds: readonly string[]; amounts?: never }
  | { amounts: ReadonlyMap<string, number>; negativeIds?: never }
);

/**
 * The records behind a report cell in the compact timeline list: loaded by
 * their ids (not the whole entity) and cut down to what the role may see.
 * Stays mounted while closed, so reopening a cell is instant.
 */
export function ReportCellRecordsDialog({
  entity,
  cell,
  onClose,
}: {
  entity: Entity;
  cell: ReportCellRecords | null;
  onClose: () => void;
}) {
  const recordIds = cell?.recordIds ?? NO_IDS;
  useEnsureRecordsByIds(recordIds);

  const valueContext = useEntityValueContext();
  const labelField = useMemo(
    () => getEntityTimelineSetup(entity)?.labelField ?? null,
    [entity],
  );
  const negative = useMemo(
    () => new Set(cell?.negativeIds ?? NO_IDS),
    [cell?.negativeIds],
  );

  const recordsValue = useAsyncValue(
    () =>
      getEntityRecordsByIds(entity, recordIds).then((records) =>
        retainVisibleEntityRecords(entity, records),
      ),
    [entity, recordIds],
  );
  if (recordsValue.status === "error") throw recordsValue.error;

  const amounts = cell?.amounts;
  const formatAmount = useMemo(() => {
    if (amounts) {
      return (record: EntityRecord) => {
        const amount = amounts.get(record.id);
        return amount == null ? "" : formatEntityDecimalTotal(amount);
      };
    }
    if (!labelField || negative.size === 0) return undefined;
    const amountText = (record: EntityRecord) =>
      formatRecordFieldValue(valueContext, entity, record, labelField);
    const unit = labelField.unitSuffix?.trim() ?? "";
    return (record: EntityRecord) => {
      if (!negative.has(record.id)) return amountText(record);
      const amount = getRecordFieldNumber(
        valueContext,
        entity,
        record,
        labelField,
      );
      // A label that is not a number has no sign to turn over.
      if (amount == null) return amountText(record);
      const text = formatEntityDecimalTotal(
        -amount,
        getEntityFieldFractionDigits(labelField),
      );
      return unit.length > 0 ? `${text} ${unit}` : text;
    };
  }, [amounts, entity, labelField, negative, valueContext]);

  return (
    <TimelineGroupRecordsDialog
      open={cell != null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      entity={entity}
      recordIds={recordIds}
      visibleRecords={
        recordsValue.status === "ready" ? recordsValue.value : NO_RECORDS
      }
      formatAmount={formatAmount}
      groupLabel={cell?.title ?? ""}
      cellLabel={cell?.cellLabel}
    />
  );
}
