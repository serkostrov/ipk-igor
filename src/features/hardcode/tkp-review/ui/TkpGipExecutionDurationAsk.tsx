/**
 * Promotes «Общий срок выполнения работ» into the automation task fill form
 * (not buried only inside the TKP «Расчёт ГИПа» card).
 *
 * Rendered only on GIP fill tasks — the assignee must see it even when their
 * role matrix hides «Расчёт ГИПа» on the record card (e.g. «руководитель
 * отдела» who heads the GIP department).
 */

import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  getEntityRecordById,
  updateEntityRecord,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { GipExecutionDurationControl } from "../../tkp-gip-cost/ui/GipCostSummary";
import {
  readTkpGipExecutionDurationDays,
  writeTkpGipExecutionDurationPatch,
} from "../model/match-related";

export function TkpGipExecutionDurationAsk({
  entity,
  record,
  readOnly = false,
  required = true,
}: {
  entity: Entity;
  record: EntityRecord;
  readOnly?: boolean;
  required?: boolean;
}) {
  const { entities } = useEntityConfig();

  const liveEntity = useMemo(
    () => entities.find((item) => item.id === entity.id) ?? entity,
    [entities, entity],
  );
  const liveRecordValue = useAsyncValue(
    async () => (await getEntityRecordById(liveEntity, record.id)) ?? record,
    [liveEntity, record],
  );
  const liveRecord =
    liveRecordValue.status === "ready" ? liveRecordValue.value : record;

  const days = readTkpGipExecutionDurationDays(liveRecord.values, liveEntity);
  const canEdit = !readOnly;

  async function handleSave(next: number) {
    const patch = writeTkpGipExecutionDurationPatch(liveEntity, next);
    await updateEntityRecord(liveEntity.id, liveRecord.id, patch);
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="tkp-gip-duration-ask">
      <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        Срок по заданию
      </p>
      <GipExecutionDurationControl
        key={String(days ?? "")}
        executionDurationDays={days}
        canEdit={canEdit}
        required={required && canEdit}
        onSave={canEdit ? handleSave : undefined}
      />
    </div>
  );
}
