import type { Entity, EntityRecord } from "@/entities/entity";
import { isRecordFrozen } from "../model/fields";

export function TkpRecalcFrozenBanner({
  entity,
  record,
}: {
  entity: Entity;
  record: EntityRecord;
}) {
  if (!isRecordFrozen(entity, record)) return null;
  return (
    <aside className="mt-4 rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-sm">
      Эта версия расчёта зафиксирована и доступна только для чтения.
    </aside>
  );
}
