import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  emptyUserEntityTablePrefs,
  fetchUserEntityTablePrefs,
  saveUserEntityTablePrefs,
} from "@/entities/user-prefs";
import { useSessionUser } from "@/entities/session";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";

const SAVE_DEBOUNCE_MS = 350;

/**
 * Marker in `hidden_column_ids`: prefs already include default-hidden extras.
 * Legacy rows (schema hides only) merge `defaultHiddenColumnIds` on read until
 * the user saves again (then the marker is written).
 */
export const ENTITY_TABLE_COLUMN_PREFS_V2 = "__col_prefs_v2__";

function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const next = id.trim();
    if (!next || seen.has(next)) continue;
    seen.add(next);
    out.push(next);
  }
  return out;
}

function stripPrefsMarkers(ids: readonly string[]): string[] {
  return ids.filter((id) => id !== ENTITY_TABLE_COLUMN_PREFS_V2);
}

function withPrefsMarker(ids: readonly string[]): string[] {
  return uniqueIds([...stripPrefsMarkers(ids), ENTITY_TABLE_COLUMN_PREFS_V2]);
}

/**
 * Resolve hidden ids: schema hides from prefs + extras hidden by default.
 * Legacy saved prefs (no v2 marker) merge defaults on every read.
 */
export function resolveEntityTableHiddenColumnIds(input: {
  savedHiddenColumnIds: readonly string[] | null;
  hasSavedPrefs: boolean;
  defaultHiddenColumnIds: readonly string[];
}): string[] {
  const defaults = uniqueIds(input.defaultHiddenColumnIds);
  if (!input.hasSavedPrefs || input.savedHiddenColumnIds == null) {
    return defaults;
  }
  const saved = uniqueIds(input.savedHiddenColumnIds);
  if (saved.includes(ENTITY_TABLE_COLUMN_PREFS_V2)) {
    return stripPrefsMarkers(saved);
  }
  return uniqueIds([...saved, ...defaults]);
}

/**
 * Per-user hidden table columns for one entity — loaded/saved in Supabase.
 * Optimistic UI; persists after a short debounce.
 *
 * `defaultHiddenColumnIds` — extras not in schema «В таблице»; hidden until
 * the user enables them (reset restores this set).
 */
export function useEntityTableColumnPrefs(
  entityId: string,
  defaultHiddenColumnIds: readonly string[] = [],
) {
  const sessionUser = useSessionUser();
  const userId = sessionUser?.id ?? null;
  const [draftHiddenIds, setDraftHiddenIds] = useState<string[] | null>(null);
  const [draftScopeKey, setDraftScopeKey] = useState(
    `${userId ?? ""}:${entityId}`,
  );
  const scopeKey = `${userId ?? ""}:${entityId}`;
  if (draftScopeKey !== scopeKey) {
    setDraftScopeKey(scopeKey);
    setDraftHiddenIds(null);
  }

  const prefsResult = useAsyncValue(async () => {
    if (!entityId || !userId) return emptyUserEntityTablePrefs(entityId);
    return fetchUserEntityTablePrefs(entityId);
  }, [entityId, userId]);

  const remotePrefs = prefsResult.status === "ready" ? prefsResult.value : null;
  const hasSavedPrefs = remotePrefs?.updatedAt != null;
  const defaultKey = defaultHiddenColumnIds.join("\0");
  const defaultIds = useMemo(
    () => (defaultKey ? defaultKey.split("\0") : []),
    [defaultKey],
  );

  const resolvedIds = useMemo(
    () =>
      resolveEntityTableHiddenColumnIds({
        savedHiddenColumnIds: remotePrefs?.hiddenColumnIds ?? null,
        hasSavedPrefs,
        defaultHiddenColumnIds: defaultIds,
      }),
    [remotePrefs?.hiddenColumnIds, hasSavedPrefs, defaultIds],
  );

  const effectiveIds = draftHiddenIds ?? resolvedIds;
  const hiddenKey = effectiveIds.join("\0");
  const hiddenColumnIds = useMemo(
    () => new Set(hiddenKey ? hiddenKey.split("\0") : []),
    [hiddenKey],
  );

  const saveTimerRef = useRef<number | null>(null);
  const pendingIdsRef = useRef<string[] | null>(null);
  const [saving, setSaving] = useState(false);

  function clearSaveTimer() {
    if (saveTimerRef.current != null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }

  function schedulePersist(ids: string[]) {
    if (!entityId || !userId) return;
    pendingIdsRef.current = ids;
    clearSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const next = pendingIdsRef.current;
      pendingIdsRef.current = null;
      if (!next) return;
      const targetEntityId = entityId;
      const targetUserId = userId;
      setSaving(true);
      void saveUserEntityTablePrefs({
        entityId: targetEntityId,
        hiddenColumnIds: withPrefsMarker(next),
      })
        .then((saved) => {
          if (entityId !== targetEntityId || userId !== targetUserId) return;
          setDraftHiddenIds(stripPrefsMarkers(saved.hiddenColumnIds));
        })
        .catch((error: unknown) => {
          console.error("[user-prefs] save table columns failed", error);
          toast.error(
            getAutomationErrorMessage(error, "Не удалось сохранить колонки"),
          );
          if (entityId === targetEntityId && userId === targetUserId) {
            setDraftHiddenIds(null);
          }
        })
        .finally(() => {
          if (entityId === targetEntityId && userId === targetUserId) {
            setSaving(false);
          }
        });
    }, SAVE_DEBOUNCE_MS);
  }

  function setColumnHidden(columnId: string, hidden: boolean) {
    const id = columnId.trim();
    if (!id || id === ENTITY_TABLE_COLUMN_PREFS_V2) return;
    const next = new Set(effectiveIds);
    if (hidden) next.add(id);
    else next.delete(id);
    const list = [...next];
    setDraftHiddenIds(list);
    schedulePersist(list);
  }

  function resetHiddenColumns() {
    const list = [...defaultIds];
    setDraftHiddenIds(list);
    schedulePersist(list);
  }

  return {
    hiddenColumnIds,
    loading: prefsResult.status === "loading",
    saving,
    setColumnHidden,
    resetHiddenColumns,
    canPersist: Boolean(userId),
  };
}
