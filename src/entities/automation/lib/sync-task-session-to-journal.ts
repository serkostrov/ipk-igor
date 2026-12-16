/**
 * Mirrors closed automation-task timer sessions into the host record's
 * «Учёт времени» journal so the entity tab shows the same sessions as the task.
 *
 * Journal rows use a stable id derived from the session id — re-runs are no-ops.
 */
import { toLocalDatetime } from "@/shared/lib/datetime";
import {
  addEntityRecord,
  buildTimeEntryValues,
  findSystemUserByAuthId,
  getEntityConfig,
  getEntityRecordById,
  getEntityTimeTracking,
  getTimeEntryHours,
  invalidateAutomationTimeHours,
  type Entity,
} from "@/entities/entity";
import {
  automationTaskSecondsToHours,
  fetchAutomationTask,
  fetchAutomationTaskTimeSessions,
  fetchAutomationTasks,
  type AutomationTaskTimeSession,
} from "../api/automation-tasks-api";

/** Stable journal row id for one automation timer session (idempotent writes). */
export function journalEntryIdForAutomationSession(sessionId: string): string {
  const id = sessionId.trim();
  if (!id) return "";
  return id.startsWith("ats-")
    ? `record-atj-${id.slice(4)}`
    : `record-atj-${id}`;
}

function resolveEmployeeRecordId(
  entities: readonly Entity[],
  authUserId: string | null | undefined,
): string | null {
  const authId = authUserId?.trim();
  if (!authId) return null;
  return findSystemUserByAuthId(entities, authId)?.id ?? null;
}

/**
 * Writes one closed task session into the host journal when учёта времени
 * is configured. Never throws to the timer caller — failures are logged.
 */
export async function syncClosedAutomationTaskSessionToJournal(
  session: AutomationTaskTimeSession,
): Promise<boolean> {
  try {
    if (!session.endedAt || session.seconds <= 0) return false;
    const entryId = journalEntryIdForAutomationSession(session.id);
    if (!entryId) return false;

    const task = await fetchAutomationTask(session.taskId);
    const entityId = task?.entityId?.trim() ?? "";
    const recordId = task?.recordId?.trim() ?? "";
    if (!entityId || !recordId) return false;

    const { entities } = getEntityConfig();
    const host = entities.find((item) => item.id === entityId) ?? null;
    if (!host) return false;
    const setup = getEntityTimeTracking(host, entities);
    if (!setup) return false;

    const existing = await getEntityRecordById(setup.entryEntity, entryId);
    if (existing) return false;

    const hostRecord = await getEntityRecordById(host, recordId);
    if (!hostRecord) return false;

    const userRecordId = resolveEmployeeRecordId(entities, session.userId);
    if (!userRecordId) return false;

    const startedAt = new Date(session.startedAt);
    const endedAt = new Date(session.endedAt);
    if (
      !Number.isFinite(startedAt.getTime()) ||
      !Number.isFinite(endedAt.getTime())
    ) {
      return false;
    }

    const hours =
      session.seconds > 0
        ? automationTaskSecondsToHours(session.seconds)
        : getTimeEntryHours(startedAt, endedAt);
    if (!Number.isFinite(hours) || hours <= 0) return false;

    await addEntityRecord(
      setup.entryEntity.id,
      buildTimeEntryValues(host, hostRecord, setup, {
        userRecordId,
        start: toLocalDatetime(startedAt),
        end: toLocalDatetime(endedAt),
        hours,
        method: "timer",
      }),
      { id: entryId },
    );

    invalidateAutomationTimeHours({ entityId, recordId });
    return true;
  } catch (error) {
    console.error(
      "[automation] mirror task time session to journal failed",
      error,
    );
    return false;
  }
}

/**
 * Backfill: every closed task session for the host record → journal.
 * Safe to call when opening «Учёт времени»; already-mirrored rows are skipped.
 */
export async function ensureAutomationSessionsMirroredForRecord(input: {
  entityId: string;
  recordId: string;
}): Promise<number> {
  const entityId = input.entityId.trim();
  const recordId = input.recordId.trim();
  if (!entityId || !recordId) return 0;

  const { entities } = getEntityConfig();
  const host = entities.find((item) => item.id === entityId) ?? null;
  if (!host || !getEntityTimeTracking(host, entities)) return 0;

  const tasks = (await fetchAutomationTasks({ recordId })).filter(
    (task) => task.entityId === entityId,
  );
  if (tasks.length === 0) return 0;

  let mirrored = 0;
  for (const task of tasks) {
    const sessions = await fetchAutomationTaskTimeSessions(task.id);
    for (const session of sessions) {
      if (!session.endedAt || session.seconds <= 0) continue;
      if (await syncClosedAutomationTaskSessionToJournal(session)) {
        mirrored += 1;
      }
    }
  }
  return mirrored;
}
