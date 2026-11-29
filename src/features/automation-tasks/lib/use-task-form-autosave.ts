import { useCallback, useEffect, useRef, useState } from "react";
import type { AutomationOutcome, AutomationTask } from "@/entities/automation";
import { getEntityRecordById, type Entity } from "@/entities/entity";
import { persistTaskFormRecords } from "./task-form-save";
import type { RelatedAskGroup } from "./task-related-ask";

const AUTOSAVE_DELAY_MS = 650;

export type TaskFormAutosaveStatus =
  "idle" | "pending" | "saving" | "saved" | "error";

type AutosaveArgs = {
  enabled: boolean;
  entityId: string;
  recordId: string;
  entity: Entity | null | undefined;
  entities: Entity[];
  task: AutomationTask | null;
  outcomes: AutomationOutcome[];
  values: Record<string, string>;
  recordValues: Record<string, string | undefined>;
  relatedGroups?: readonly RelatedAskGroup[];
};

/**
 * Debounced persist of task form values onto the entity record so drafts
 * survive reload / restart. Skips the process trigger field (stage).
 * Also writes visible related-ask fields onto linked records.
 */
export function useTaskFormAutosave({
  enabled,
  entityId,
  recordId,
  entity,
  entities,
  task,
  outcomes,
  values,
  recordValues,
  relatedGroups = [],
}: AutosaveArgs): {
  status: TaskFormAutosaveStatus;
  error: string | null;
  markDirty: () => void;
  flush: () => Promise<void>;
  cancelPending: () => void;
} {
  const [status, setStatus] = useState<TaskFormAutosaveStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const enabledRef = useRef(enabled);
  const genRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef({
    entityId,
    recordId,
    entity,
    entities,
    task,
    outcomes,
    values,
    recordValues,
    relatedGroups,
  });

  useEffect(() => {
    enabledRef.current = enabled;
    latestRef.current = {
      entityId,
      recordId,
      entity,
      entities,
      task,
      outcomes,
      values,
      recordValues,
      relatedGroups,
    };
  }, [
    enabled,
    entityId,
    recordId,
    entity,
    entities,
    task,
    outcomes,
    values,
    recordValues,
    relatedGroups,
  ]);

  const persistNow = useCallback(async (generation: number) => {
    const args = latestRef.current;
    if (
      !enabledRef.current ||
      !args.entity ||
      !args.task ||
      !dirtyRef.current
    ) {
      return;
    }

    const parentRecord =
      (await getEntityRecordById(args.entity, args.recordId)) ?? null;
    if (!parentRecord) return;
    if (generation !== genRef.current) return;

    if (generation === genRef.current) {
      setStatus("saving");
      setError(null);
    }

    try {
      await persistTaskFormRecords({
        task: args.task,
        triggerEntity: args.entity,
        entities: args.entities,
        triggerRecord: parentRecord,
        values: args.values,
        outcomes: args.outcomes,
        relatedGroups: args.relatedGroups,
        skipUnchangedRelated: true,
      });
      if (generation !== genRef.current) return;
      dirtyRef.current = false;
      setStatus("saved");
    } catch (err: unknown) {
      if (generation !== genRef.current) return;
      dirtyRef.current = true;
      setStatus("error");
      setError(
        err instanceof Error ? err.message : "Не удалось сохранить черновик",
      );
    }
  }, []);

  const cancelPending = useCallback(() => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    genRef.current += 1;
    dirtyRef.current = false;
    setStatus("idle");
  }, []);

  const flush = useCallback(async () => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const generation = ++genRef.current;
    await persistNow(generation);
  }, [persistNow]);

  const markDirty = useCallback(() => {
    if (!enabledRef.current) return;
    dirtyRef.current = true;
    setStatus("pending");
    setError(null);
  }, []);

  useEffect(() => {
    if (!enabled || !dirtyRef.current) return;
    const generation = ++genRef.current;
    if (timerRef.current != null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void persistNow(generation);
    }, AUTOSAVE_DELAY_MS);
    return () => {
      if (timerRef.current != null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [values, enabled, persistNow]);

  useEffect(() => {
    if (!enabled) return;

    function onVisibility() {
      if (document.visibilityState === "hidden" && dirtyRef.current) {
        void flush();
      }
    }

    function onPageHide() {
      if (dirtyRef.current) void flush();
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      if (dirtyRef.current) void flush();
    };
  }, [enabled, flush]);

  return { status, error, markDirty, flush, cancelPending };
}

export function taskFormAutosaveLabel(
  status: TaskFormAutosaveStatus,
): string | null {
  if (status === "error") return "Ошибка сохранения";
  return null;
}
