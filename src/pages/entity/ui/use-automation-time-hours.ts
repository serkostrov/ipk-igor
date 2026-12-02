import { useEffect, useMemo, useSyncExternalStore } from "react";
import { fetchAutomationTaskTimeHoursByRecordIds } from "@/entities/automation";
import {
  claimAutomationTimeHoursIds,
  getAutomationTimeHours,
  getAutomationTimeHoursVersion,
  invalidateAutomationTimeHours,
  setAutomationTimeHours,
  subscribeAutomationTimeHours,
  type Entity,
} from "@/entities/entity";

/** True when the entity needs automation-task hours in `timeHours` totals. */
export function entityHasAutomationTimeHoursField(
  entity: Pick<Entity, "fields"> | null | undefined,
): boolean {
  return Boolean(entity?.fields.some((field) => field.type === "timeHours"));
}

/**
 * Prefetch closed automation-task timer hours for visible host records so
 * `timeHours` fields can add them to the journal total synchronously.
 */
export function useEnsureAutomationTimeHours(
  entity: Pick<Entity, "id" | "fields"> | null | undefined,
  recordIds: readonly string[],
): void {
  const enabled = entityHasAutomationTimeHoursField(entity);
  const entityId = entity?.id?.trim() ?? "";
  const key = useMemo(() => {
    if (!enabled || !entityId) return "";
    return [...new Set(recordIds.map((id) => id.trim()).filter(Boolean))]
      .sort()
      .join("\0");
  }, [enabled, entityId, recordIds]);

  const version = useSyncExternalStore(
    subscribeAutomationTimeHours,
    getAutomationTimeHoursVersion,
    getAutomationTimeHoursVersion,
  );

  useEffect(() => {
    if (!key || !entityId) return;
    const ids = key.split("\0").filter(Boolean);
    const missing = claimAutomationTimeHoursIds(
      entityId,
      ids.filter((id) => getAutomationTimeHours(entityId, id) == null),
    );
    if (missing.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const hours = await fetchAutomationTaskTimeHoursByRecordIds({
          entityId,
          recordIds: missing,
        });
        if (cancelled) return;
        // Seed claimed ids that had no tasks so the field shows 0, not «пусто».
        const seeded = new Map(hours);
        for (const id of missing) {
          if (!seeded.has(id)) seeded.set(id, 0);
        }
        setAutomationTimeHours(entityId, seeded);
      } catch {
        for (const id of missing) {
          invalidateAutomationTimeHours({ entityId, recordId: id });
        }
      }
    })();
    return () => {
      cancelled = true;
      for (const id of missing) {
        if (getAutomationTimeHours(entityId, id) == null) {
          invalidateAutomationTimeHours({ entityId, recordId: id });
        }
      }
    };
  }, [entityId, key, version]);
}
