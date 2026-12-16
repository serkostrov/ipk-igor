import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  ensureAutomationSessionsMirroredForRecord,
  fetchAutomationTaskTimeHoursByRecordIds,
} from "@/entities/automation";
import {
  claimAutomationTimeHoursIds,
  getAutomationTimeHours,
  getAutomationTimeHoursVersion,
  getEntityTimeTracking,
  invalidateAutomationTimeHours,
  setAutomationTimeHours,
  subscribeAutomationTimeHours,
  useEntityConfig,
  type Entity,
} from "@/entities/entity";

/** True when the entity needs automation-task hours in `timeHours` totals. */
export function entityHasAutomationTimeHoursField(
  entity: Pick<Entity, "fields"> | null | undefined,
): boolean {
  return Boolean(entity?.fields.some((field) => field.type === "timeHours"));
}

/**
 * Prefetch hours for visible host records with `timeHours` fields.
 * When «Учёт времени» is configured, mirrors closed task sessions into the
 * journal first (journal is the source of truth). Otherwise loads automation
 * session totals into the async cache.
 */
export function useEnsureAutomationTimeHours(
  entity: Pick<Entity, "id" | "fields" | "timeTracking"> | null | undefined,
  recordIds: readonly string[],
): void {
  const { entities } = useEntityConfig();
  const enabled = entityHasAutomationTimeHoursField(entity);
  const entityId = entity?.id?.trim() ?? "";
  const hasJournal = Boolean(entity && getEntityTimeTracking(entity, entities));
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
        if (hasJournal) {
          // Journal owns the total once sessions are mirrored; seed cache with
          // 0 so the field is not stuck on «пусто» while journal rows load.
          for (const id of missing) {
            await ensureAutomationSessionsMirroredForRecord({
              entityId,
              recordId: id,
            });
          }
          if (cancelled) return;
          const seeded = new Map<string, number>();
          for (const id of missing) seeded.set(id, 0);
          setAutomationTimeHours(entityId, seeded);
          return;
        }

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
  }, [entityId, key, version, hasJournal]);
}
