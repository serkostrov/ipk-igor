import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  emptyUserEntityBrowseFilterPrefs,
  fetchUserEntityBrowseFilterPrefs,
  saveUserEntityBrowseFilterPrefs,
} from "@/entities/user-prefs";
import { useSessionUser } from "@/entities/session";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";

const SAVE_DEBOUNCE_MS = 350;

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

/**
 * Per-user hidden browse filters for one entity — loaded/saved in Supabase.
 * Optimistic UI; persists after a short debounce.
 */
export function useEntityBrowseFilterPrefs(entityId: string) {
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
    if (!entityId || !userId) return emptyUserEntityBrowseFilterPrefs(entityId);
    return fetchUserEntityBrowseFilterPrefs(entityId);
  }, [entityId, userId]);

  const remotePrefs = prefsResult.status === "ready" ? prefsResult.value : null;
  const resolvedIds = useMemo(
    () => uniqueIds(remotePrefs?.hiddenFilterFieldIds ?? []),
    [remotePrefs?.hiddenFilterFieldIds],
  );

  const effectiveIds = draftHiddenIds ?? resolvedIds;
  const hiddenKey = effectiveIds.join("\0");
  const hiddenFilterFieldIds = useMemo(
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
      void saveUserEntityBrowseFilterPrefs({
        entityId: targetEntityId,
        hiddenFilterFieldIds: next,
      })
        .then((saved) => {
          if (entityId !== targetEntityId || userId !== targetUserId) return;
          setDraftHiddenIds(uniqueIds(saved.hiddenFilterFieldIds));
        })
        .catch((error: unknown) => {
          console.error("[user-prefs] save browse filters failed", error);
          toast.error(
            getAutomationErrorMessage(error, "Не удалось сохранить фильтры"),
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

  function setFilterHidden(fieldId: string, hidden: boolean) {
    const id = fieldId.trim();
    if (!id) return;
    const next = new Set(effectiveIds);
    if (hidden) next.add(id);
    else next.delete(id);
    const list = [...next];
    setDraftHiddenIds(list);
    schedulePersist(list);
  }

  function resetHiddenFilters() {
    setDraftHiddenIds([]);
    schedulePersist([]);
  }

  return {
    hiddenFilterFieldIds,
    loading: prefsResult.status === "loading",
    saving,
    setFilterHidden,
    resetHiddenFilters,
    canPersist: Boolean(userId),
  };
}
