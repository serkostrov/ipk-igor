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
  type ErPageQuery,
} from "@/entities/entity";
import { usePaymentRequestDraftSummary } from "@/features/hardcode";

/** Column header: the payment-request draft summary, else the card count. */
export function useKanbanColumnSummary(
  entity: Entity,
  groupFieldId: string,
  columnId: string,
  count: number,
  pageQuery: ErPageQuery | null,
): string | number {
  return (
    usePaymentRequestDraftSummary(entity, groupFieldId, columnId, pageQuery) ??
    count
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
