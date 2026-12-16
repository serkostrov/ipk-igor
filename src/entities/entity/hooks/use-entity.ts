import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  getEntityValueContext,
  primeMissingContextRecords,
} from "../model/field-value";
import {
  getRecordPrimeVersion,
  subscribeRecordPrime,
} from "../model/record-prime-store";
import {
  findRunningTimer,
  getEntityTimeTracking,
} from "../model/time-tracking";
import { getFirstEntityRecord } from "../model/record-queries";
import type { Entity, EntityRecord } from "../model/types";
import {
  ensureEntityRecords,
  ensureEntitySchemaVersion,
  getCurrentUserRecordId,
  getEntityConfig,
  getEntityError,
  getEntityStatus,
  subscribeEntityConfig,
} from "../store/entity-store";

export function useEntityConfig() {
  return useSyncExternalStore(
    subscribeEntityConfig,
    getEntityConfig,
    getEntityConfig,
  );
}

/** Sample record for settings previews. Discard reads for a superseded snapshot. */
export function useFirstEntityRecord(entity: Entity | null | undefined) {
  const sample = useAsyncValue(() => getFirstEntityRecord(entity), [entity]);
  if (sample.status === "error") throw sample.error;
  return sample.status === "ready" ? sample.value : undefined;
}

export function useEntityStatus() {
  return useSyncExternalStore(
    subscribeEntityConfig,
    getEntityStatus,
    getEntityStatus,
  );
}

export function useEntityError() {
  return useSyncExternalStore(
    subscribeEntityConfig,
    getEntityError,
    getEntityError,
  );
}

/** Users entity record id of the signed-in account. */
export function useCurrentUserRecordId() {
  return useSyncExternalStore(
    subscribeEntityConfig,
    getCurrentUserRecordId,
    getCurrentUserRecordId,
  );
}

/** Computed-values context for the current config (cached per config). */
export function useEntityValueContext() {
  const { entities } = useEntityConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  // Re-render when async priming fills the context's record index.
  useSyncExternalStore(
    subscribeRecordPrime,
    getRecordPrimeVersion,
    getRecordPrimeVersion,
  );
  const ctx = getEntityValueContext(entities, currentUserRecordId);
  useEffect(() => {
    void primeMissingContextRecords(ctx, entities);
  }, [ctx, entities]);
  return ctx;
}

/** Timer the signed-in user is running (any tracked entity). */
export function useRunningTimer() {
  const { entities } = useEntityConfig();
  const currentUserRecordId = useCurrentUserRecordId();
  // This badge reads records of every time-entry journal, so it must load them
  // even without their page open — otherwise a running timer is invisible once
  // init goes lazy. Entry entities are few; resolved from config (no records).
  useEffect(() => {
    const entryEntityIds = new Set<string>();
    for (const entity of entities) {
      const setup = getEntityTimeTracking(entity, entities);
      if (setup) entryEntityIds.add(setup.entryEntity.id);
    }
    for (const id of entryEntityIds) void ensureEntityRecords(id);
  }, [entities]);
  return useMemo(
    () => findRunningTimer(entities, currentUserRecordId),
    [currentUserRecordId, entities],
  );
}

/**
 * Entity used by the record card: always the live draft (same field ids as the
 * table). Still warms the pinned schema cache for formula/history callers.
 *
 * Do not render the card from an older published snapshot — live relation field
 * ids would not match `record.values` and filled fields would show as «—».
 */
export function useEntityForRecord(
  entityId: string,
  record: Pick<EntityRecord, "schemaVersion"> | null | undefined,
) {
  const config = useEntityConfig();
  const schemaVersion = record?.schemaVersion ?? 1;

  useEffect(() => {
    if (!record) return;
    void ensureEntitySchemaVersion(entityId, schemaVersion);
  }, [entityId, record, schemaVersion]);

  return useMemo(() => {
    return config.entities.find((item) => item.id === entityId) ?? null;
  }, [config.entities, entityId]);
}

/** Prefetch schema versions used by the given records (e.g. table page). */
export function usePrefetchEntitySchemaVersions(
  entityId: string,
  records: Array<Pick<EntityRecord, "schemaVersion">>,
) {
  const key = records
    .map((record) => record.schemaVersion)
    .sort((a, b) => a - b)
    .filter((version, index, all) => all.indexOf(version) === index)
    .join(",");

  useEffect(() => {
    if (!key) return;
    for (const part of key.split(",")) {
      const version = Number(part);
      if (Number.isFinite(version) && version >= 1) {
        void ensureEntitySchemaVersion(entityId, version);
      }
    }
  }, [entityId, key]);
}
