import { useMemo } from "react";
import {
  formatEntityComputedNumber,
  getEntityFieldFractionDigits,
  getRecordFieldNumber,
  isEntityKanbanSumField,
  resolveEntityKanbanSumFieldId,
  type Entity,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { getPaymentRequestDraftSummary } from "@/features/hardcode";

export function useKanbanColumnSummary(
  ctx: EntityValueContext,
  entity: Entity,
  groupFieldId: string,
  columnId: string,
  records: readonly EntityRecord[],
): string | number {
  return useMemo(
    () =>
      getPaymentRequestDraftSummary(
        ctx,
        entity,
        groupFieldId,
        columnId,
        records,
      ) ?? records.length,
    [ctx, entity, groupFieldId, columnId, records],
  );
}

/** Formatted sum of the configured kanban sum field for one column. */
export function useKanbanColumnFieldSum(
  ctx: EntityValueContext,
  entity: Entity,
  records: readonly EntityRecord[],
): string | null {
  const sumFieldId = resolveEntityKanbanSumFieldId(
    entity.fields,
    entity.kanbanSumFieldId,
  );

  return useMemo(() => {
    if (!sumFieldId) return null;
    const field = entity.fields.find((item) => item.id === sumFieldId);
    if (!field || !isEntityKanbanSumField(field)) return null;

    let total = 0;
    for (const record of records) {
      total += getRecordFieldNumber(ctx, entity, record, field) ?? 0;
    }

    return formatEntityComputedNumber(
      total,
      getEntityFieldFractionDigits(field),
      field.unitSuffix,
    );
  }, [ctx, entity, records, sumFieldId]);
}
