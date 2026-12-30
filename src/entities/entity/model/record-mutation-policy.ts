import type { EntityRecord } from "./types";

/**
 * Optional client ACL for record mutations.
 * Wired from `entities/access` so the entity store can deny writes without
 * importing the access layer (avoids a circular dependency).
 */

export type EntityRecordMutationAction = "create" | "update" | "delete";

export type EntityRecordMutationContext = {
  /** Partial write — used for task-form field allowlists. */
  patch?: Record<string, string>;
};

export type TaskFormMutationAllowance = {
  entityId: string;
  recordId: string;
  fieldIds: ReadonlySet<string>;
};

type Guard = (
  entityId: string,
  action: EntityRecordMutationAction,
  record?: EntityRecord | null,
  context?: EntityRecordMutationContext,
) => boolean | Promise<boolean>;

let guard: Guard | null = null;

/**
 * Depth and allowances live on `globalThis` so a duplicated module instance
 * (store chunk vs. task form) still sees the same task-save scope.
 */
const TASK_WRITE_DEPTH_KEY = "__ipkTaskFormWriteDepth";
const TASK_WRITE_ALLOW_KEY = "__ipkTaskFormWriteAllowances";

function readWriteDepth() {
  const value = (globalThis as Record<string, unknown>)[TASK_WRITE_DEPTH_KEY];
  return typeof value === "number" ? value : 0;
}

function writeDepth(next: number) {
  (globalThis as Record<string, unknown>)[TASK_WRITE_DEPTH_KEY] = next;
}

function readAllowances(): readonly TaskFormMutationAllowance[] | null {
  const value = (globalThis as Record<string, unknown>)[TASK_WRITE_ALLOW_KEY];
  return Array.isArray(value) ? (value as TaskFormMutationAllowance[]) : null;
}

export function setEntityRecordMutationGuard(next: Guard | null) {
  guard = next;
}

/** While a task fill form is open — writable fields from template / outcome. */
export function setActiveTaskFormMutationAllowances(
  allowances: readonly TaskFormMutationAllowance[] | null,
) {
  (globalThis as Record<string, unknown>)[TASK_WRITE_ALLOW_KEY] = allowances;
}

export function isTaskFormWriteActive() {
  return readWriteDepth() > 0;
}

/**
 * Catalog ACL does not apply to writes performed while an automation task
 * form is saving the fields it was configured to collect.
 */
export async function runAsTaskFormWrite<T>(run: () => Promise<T>): Promise<T> {
  const release = acquireTaskFormWriteScope();
  try {
    return await run();
  } finally {
    release();
  }
}

/**
 * Hold the task-write scope for as long as the fill form is on screen.
 * Hardcoded controls (срок ГИПа, строки отделов, исходные данные) save on
 * their own and are not in the template field list.
 */
export function acquireTaskFormWriteScope(): () => void {
  writeDepth(readWriteDepth() + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    writeDepth(Math.max(0, readWriteDepth() - 1));
  };
}

export function matchesTaskFormMutationAllowance(
  entityId: string,
  recordId: string,
): boolean {
  const allowances = readAllowances();
  if (!allowances?.length) return false;
  return allowances.some(
    (item) => item.entityId === entityId && item.recordId === recordId,
  );
}

/**
 * Task-form writes may create / update freely (template field list).
 * Deletes stay ACL-bound except fan-out prune of «Расчёты отделов»: the same
 * task that creates stage×department rows must be able to drop unchecked ones.
 */
async function isCompletedLeadStageWriteBlocked(
  entityId: string,
  record: EntityRecord,
): Promise<boolean> {
  const { getEntityConfig } = await import("../store/entity-store");
  const { isLeadStageDataViewOnly } =
    await import("../lib/completed-lead-lock");
  const entities = getEntityConfig().entities;
  const entity = entities.find((item) => item.id === entityId) ?? null;
  if (!entity) return false;
  return isLeadStageDataViewOnly(entity, record, entities);
}

async function isDeptCalcFanOutPruneDelete(entityId: string): Promise<boolean> {
  if (readWriteDepth() <= 0) return false;
  const { getEntityConfig } = await import("../store/entity-store");
  const { isDeptCalculationsEntity } = await import("../lib/hardcode-tkp-gip");
  const entity =
    getEntityConfig().entities.find((item) => item.id === entityId) ?? null;
  return Boolean(entity && isDeptCalculationsEntity(entity));
}

/** When no guard is installed, allow (local/bootstrap). */
export async function canMutateEntityRecord(
  entityId: string,
  action: EntityRecordMutationAction,
  record?: EntityRecord | null,
  context?: EntityRecordMutationContext,
): Promise<boolean> {
  if (
    (action === "update" || action === "delete") &&
    record &&
    (await isCompletedLeadStageWriteBlocked(entityId, record))
  ) {
    return false;
  }
  if (action !== "delete" && readWriteDepth() > 0) return true;
  if (action === "delete" && (await isDeptCalcFanOutPruneDelete(entityId))) {
    return true;
  }
  if (
    action === "update" &&
    record &&
    matchesTaskFormMutationAllowance(entityId, record.id)
  ) {
    return true;
  }
  if (!guard) return true;
  return guard(entityId, action, record, context);
}
