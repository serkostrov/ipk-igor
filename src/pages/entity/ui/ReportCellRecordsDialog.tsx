import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { extractIsoDate } from "@/shared/lib/business-days";
import { formatDateDisplay } from "@/shared/lib/format-date";
import {
  formatEntityDecimalTotal,
  formatRecordFieldValue,
  getEntityFieldFractionDigits,
  getEntityRecordsByIds,
  getEntityTimelineSetup,
  getRecordFieldNumber,
  parseEntityRelationIds,
  useEnsureRecordsByIds,
  useEntityValueContext,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { retainVisibleEntityRecords } from "@/entities/access";
import {
  ddsRefPath,
  loadDdsSettings,
  readLoadedDdsSettings,
} from "@/features/hardcode";
import { TimelineGroupRecordsDialog } from "./TimelineGroupRecordsDialog";

const NO_RECORDS: readonly EntityRecord[] = [];
const NO_IDS: readonly string[] = [];

/** Resolve a single- or multi-hop `dds_settings` field path to its display text. */
function resolveDdsPathValue(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  path: readonly string[],
): { field: EntityField; raw: string; formatted: string } | null {
  let currentEntity: Entity = entity;
  let currentRecord: EntityRecord = record;

  for (let i = 0; i < path.length; i += 1) {
    const fieldId = path[i];
    const field = currentEntity.fields.find((item) => item.id === fieldId);
    if (!field) return null;

    if (i === path.length - 1) {
      const raw = currentRecord.values[field.id] ?? "";
      const formatted = formatRecordFieldValue(
        ctx,
        currentEntity,
        currentRecord,
        field,
      );
      return { field, raw, formatted };
    }

    const nextEntityId = field.relationEntityId;
    if (!nextEntityId) return null;
    const nextRecordId = parseEntityRelationIds(
      currentRecord.values[field.id],
    )[0];
    if (!nextRecordId) return null;
    const nextEntity = ctx.entityById.get(nextEntityId);
    const nextRecord = ctx.getRecord(nextEntityId, nextRecordId);
    if (!nextEntity || !nextRecord) return null;
    currentEntity = nextEntity;
    currentRecord = nextRecord;
  }

  return null;
}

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

  const cachedSettings = readLoadedDdsSettings();
  const ddsSettingsValue = useAsyncValue(
    () =>
      cachedSettings !== undefined
        ? Promise.resolve(cachedSettings)
        : loadDdsSettings(),
    [cachedSettings],
  );
  const ddsSettings =
    ddsSettingsValue.status === "ready"
      ? ddsSettingsValue.value
      : (cachedSettings ?? null);

  const ddsOperationPaths = useMemo(() => {
    if (!ddsSettings || ddsSettings.operations.entityId !== entity.id) {
      return null;
    }
    return {
      date: ddsRefPath(ddsSettings.operations.date ?? null),
      counterparty: ddsRefPath(ddsSettings.operations.counterparty ?? null),
    };
  }, [ddsSettings, entity.id]);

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

  const formatPeriod = useMemo(() => {
    if (!ddsOperationPaths || ddsOperationPaths.date.length === 0) {
      return undefined;
    }
    const datePath = ddsOperationPaths.date;
    return (record: EntityRecord): string | null => {
      const resolved = resolveDdsPathValue(
        valueContext,
        entity,
        record,
        datePath,
      );
      if (!resolved) return null;
      const iso = extractIsoDate(resolved.raw);
      if (iso) return formatDateDisplay(iso);
      const text = resolved.formatted.trim();
      return text && text !== "—" ? text : null;
    };
  }, [ddsOperationPaths, entity, valueContext]);

  const formatSubtitle = useMemo(() => {
    if (!ddsOperationPaths || ddsOperationPaths.counterparty.length === 0) {
      return undefined;
    }
    const counterpartyPath = ddsOperationPaths.counterparty;
    return (record: EntityRecord): string | null => {
      const resolved = resolveDdsPathValue(
        valueContext,
        entity,
        record,
        counterpartyPath,
      );
      if (!resolved) return null;
      const text = resolved.formatted.trim();
      return text && text !== "—" ? text : null;
    };
  }, [ddsOperationPaths, entity, valueContext]);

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
      formatPeriod={formatPeriod}
      formatSubtitle={formatSubtitle}
      compactTable
      filtersCollapsible
      groupLabel={cell?.title ?? ""}
      cellLabel={cell?.cellLabel}
    />
  );
}
