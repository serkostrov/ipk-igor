import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { parseLocalDatetime } from "@/shared/lib/datetime";
import {
  canStartEntityTimer,
  getEntityTimeTracking,
  startRecordTimer,
  stopRunningTimer,
  useEntityConfig,
  useRunningTimers,
  type Entity,
  type EntityRecord,
  type RunningTimerRow,
} from "@/entities/entity";

export type RecordTimers = {
  enabled: boolean;
  /** The viewer's journal timer running on this entity, if any. */
  running: { startedAt: Date } | null;
  /** Record of this entity whose timer runs now. */
  runningRecordId: string | null;
  canStart: (record: EntityRecord) => boolean;
  toggle: (record: EntityRecord) => void;
  dialog: ReactNode;
};

/** Start / stop timers on records of one entity (one confirm dialog per view). */
export function useRecordTimers(entity: Entity): RecordTimers {
  const { entities } = useEntityConfig();
  const timers = useRunningTimers();
  const setup = getEntityTimeTracking(entity, entities);
  const [pendingRecordId, setPendingRecordId] = useState<string | null>(null);
  // The viewer's journal timer on this entity (at most one runs at a time).
  const journalRunning =
    timers.rows.find(
      (row): row is Extract<RunningTimerRow, { kind: "journal" }> =>
        row.kind === "journal" && row.entityId === entity.id,
    ) ?? null;
  const runningRecordId = journalRunning?.recordId ?? null;
  const startedAt = journalRunning
    ? parseLocalDatetime(journalRunning.startedAt)
    : null;
  const running = startedAt ? { startedAt } : null;

  function canStart(record: EntityRecord) {
    return (
      setup != null &&
      canStartEntityTimer(setup.config, record, entity, entities)
    );
  }

  function toggle(record: EntityRecord) {
    if (!setup) return;
    if (runningRecordId === record.id) {
      stopRunningTimer();
      return;
    }
    if (!canStart(record)) return;
    if (journalRunning) {
      setPendingRecordId(record.id);
      return;
    }
    startRecordTimer(entity.id, record.id);
  }

  const runningTitle = journalRunning?.recordLabel ?? null;

  return {
    enabled: setup != null,
    running,
    runningRecordId,
    canStart,
    toggle,
    dialog: (
      <ConfirmDialog
        open={pendingRecordId != null}
        onOpenChange={(open) => {
          if (!open) setPendingRecordId(null);
        }}
        title="Переключить таймер?"
        description={`Сейчас идёт таймер${runningTitle ? ` «${runningTitle}»` : ""}. Остановить его и запустить таймер здесь?`}
        confirmLabel="Переключить"
        destructive={false}
        onConfirm={() => {
          if (pendingRecordId) startRecordTimer(entity.id, pendingRecordId);
        }}
      />
    ),
  };
}
