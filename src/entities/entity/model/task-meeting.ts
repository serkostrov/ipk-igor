/**
 * General tracker «Задачи» and the separate «Встреча» entity.
 * Field and option ids are resolved by name so TEST and PROD can differ.
 */

import { isEmptyRichText } from "@/shared/lib/rich-text";
import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityListValueIds,
  parseEntityRelationIds,
  serializeEntityListValueIds,
  serializeEntityRelationIds,
} from "./field";
import { SYSTEM_USERS_ENTITY_ID } from "./system-entities";
import type { Entity, EntityField, EntityRecord, EntityTab } from "./types";

export const MEETING_STATUS_FIELD_NAME = "Статус";
export const MEETING_STATUS_PLANNED = "Запланирована";
export const MEETING_STATUS_HELD = "Проведена";
export const MEETING_ORGANIZER_FIELD_NAME = "Организатор";
export const MEETING_PARENT_FIELD_NAME = "Родительская задача";
export const MEETING_SOURCE_FIELD_NAME = "Встреча-источник";
export const MEETING_OUTCOMES_FIELD_NAME = "Итоги";
export const MEETING_START_FIELD_NAME = "Начало";
export const MEETING_END_FIELD_NAME = "Окончание";
export const MEETING_PARTICIPANTS_FIELD_NAME = "Участники";

export const MEETINGS_TAB_NAME = "Встречи";
export const MEETING_FOLLOW_UP_TASKS_TAB_NAME = "Задачи по итогам";
export const MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME = "Подзадачи по итогам";
export const TRACKER_SUBTASKS_TAB_NAME = "Подзадачи";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function fieldName(field: EntityField): string {
  return normalizeName(getEntityFieldDisplayName(field));
}

export function findEntityFieldByName(
  entity: Pick<Entity, "fields">,
  name: string,
): EntityField | null {
  const key = normalizeName(name);
  return entity.fields.find((field) => fieldName(field) === key) ?? null;
}

function findListOptionId(
  field: EntityField | null,
  optionName: string,
): string | null {
  if (!field || field.type !== "list") return null;
  const key = normalizeName(optionName);
  return (
    field.listOptions.find((option) => normalizeName(option.name) === key)
      ?.id ?? null
  );
}

/** General tracker. Project tasks are named «Задача», so the singular differs. */
export function isTaskMeetingTracker(
  entity: Pick<Entity, "name" | "namePlural"> | null | undefined,
): boolean {
  if (!entity) return false;
  return (
    normalizeName(entity.name) === "задачи" &&
    normalizeName(entity.namePlural) === "задачи"
  );
}

export function isMeetingEntity(
  entity: Pick<Entity, "name" | "namePlural"> | null | undefined,
): boolean {
  if (!entity) return false;
  return (
    normalizeName(entity.name) === "встреча" &&
    normalizeName(entity.namePlural) === "встречи"
  );
}

export function isMeetingRecord(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  return isMeetingEntity(entity);
}

export function meetingParentTaskId(
  entity: Pick<Entity, "fields">,
  record: Pick<EntityRecord, "values">,
): string | null {
  const field = findEntityFieldByName(entity, MEETING_PARENT_FIELD_NAME);
  if (!field) return null;
  return parseEntityRelationIds(record.values[field.id])[0] ?? null;
}

function setListValue(
  values: Record<string, string>,
  field: EntityField | null,
  optionId: string | null,
): Record<string, string> {
  if (!field || !optionId) return values;
  return { ...values, [field.id]: serializeEntityListValueIds([optionId]) };
}

/** A new meeting starts as «Запланирована». */
export function applyTaskMeetingInsertDefaults(
  entity: Entity,
  values: Record<string, string>,
): Record<string, string> {
  if (!isMeetingEntity(entity)) return values;
  const status = findEntityFieldByName(entity, MEETING_STATUS_FIELD_NAME);
  const plannedId = findListOptionId(status, MEETING_STATUS_PLANNED);
  if (
    status &&
    plannedId &&
    parseEntityListValueIds(values[status.id]).length === 0
  ) {
    return setListValue(values, status, plannedId);
  }
  return values;
}

export function isTaskMeetingCreateOnlyTab(
  tab: Pick<EntityTab, "name">,
): boolean {
  const name = normalizeName(tab.name);
  return (
    name === normalizeName(MEETINGS_TAB_NAME) ||
    name === normalizeName(MEETING_FOLLOW_UP_TASKS_TAB_NAME) ||
    name === normalizeName(MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME)
  );
}

export function canCreateFromTaskMeetingTab(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  tab: Pick<EntityTab, "name">;
}): boolean {
  const { hostEntity, hostRecord, tab } = options;
  const tabName = normalizeName(tab.name);
  if (tabName === normalizeName(MEETINGS_TAB_NAME)) {
    return isTaskMeetingTracker(hostEntity);
  }
  if (!isMeetingEntity(hostEntity)) return true;
  if (tabName === normalizeName(MEETING_FOLLOW_UP_TASKS_TAB_NAME)) {
    return meetingParentTaskId(hostEntity, hostRecord) == null;
  }
  if (tabName === normalizeName(MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME)) {
    return meetingParentTaskId(hostEntity, hostRecord) != null;
  }
  return true;
}

function relationIds(raw: string | undefined): string[] {
  return parseEntityRelationIds(raw ?? "");
}

/**
 * A meeting created from a task keeps the task team among participants,
 * so people with «только свои» still see it.
 */
function participantsFromTask(
  hostEntity: Entity,
  hostRecord: EntityRecord,
  linkedEntity: Entity,
): string | null {
  const participants = findEntityFieldByName(
    linkedEntity,
    MEETING_PARTICIPANTS_FIELD_NAME,
  );
  if (!participants) return null;
  const ids = new Set<string>();
  for (const field of hostEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) continue;
    for (const id of relationIds(hostRecord.values[field.id])) ids.add(id);
  }
  if (ids.size === 0) return null;
  return serializeEntityRelationIds([...ids]);
}

export function taskMeetingTabPresets(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  tab: Pick<EntityTab, "name">;
  linkedEntity: Entity;
}): Record<string, string> {
  const { hostEntity, hostRecord, tab, linkedEntity } = options;
  const tabName = normalizeName(tab.name);
  const presets: Record<string, string> = {};

  if (
    tabName === normalizeName(MEETINGS_TAB_NAME) &&
    isTaskMeetingTracker(hostEntity) &&
    isMeetingEntity(linkedEntity)
  ) {
    const statusField = findEntityFieldByName(
      linkedEntity,
      MEETING_STATUS_FIELD_NAME,
    );
    const plannedId = findListOptionId(statusField, MEETING_STATUS_PLANNED);
    if (statusField && plannedId) {
      presets[statusField.id] = serializeEntityListValueIds([plannedId]);
    }
    const team = participantsFromTask(hostEntity, hostRecord, linkedEntity);
    const participants = findEntityFieldByName(
      linkedEntity,
      MEETING_PARTICIPANTS_FIELD_NAME,
    );
    if (team && participants) presets[participants.id] = team;
    return presets;
  }

  if (
    tabName === normalizeName(MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME) &&
    isMeetingEntity(hostEntity)
  ) {
    const parentTaskId = meetingParentTaskId(hostEntity, hostRecord);
    const parentField = linkedEntity.fields.find(
      (field) =>
        field.type === "relation" &&
        fieldName(field) === normalizeName("Задачи"),
    );
    if (parentField && parentTaskId) {
      presets[parentField.id] = serializeEntityRelationIds([parentTaskId]);
    }
  }

  return presets;
}

/** Correct links after parent soft-fill. */
export function finalizeTaskMeetingLinkedCreate(options: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  tab: Pick<EntityTab, "name">;
  linkedEntity: Entity;
  values: Record<string, string>;
}): Record<string, string> {
  const presets = taskMeetingTabPresets(options);
  if (Object.keys(presets).length === 0) return options.values;
  const next = { ...options.values, ...presets };
  if (
    normalizeName(options.tab.name) ===
      normalizeName(MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME) &&
    isMeetingEntity(options.hostEntity)
  ) {
    const parentField = options.linkedEntity.fields.find(
      (field) =>
        field.type === "relation" &&
        fieldName(field) === normalizeName("Задачи"),
    );
    const parentTaskId = meetingParentTaskId(
      options.hostEntity,
      options.hostRecord,
    );
    if (parentField && parentTaskId) {
      next[parentField.id] = serializeEntityRelationIds([parentTaskId]);
    }
  }
  return next;
}

export function recordBelongsToTaskMeetingTab(options: {
  hostEntity: Entity;
  tab: Pick<EntityTab, "name">;
  linkedEntity: Entity;
  record: EntityRecord;
}): boolean {
  const tabName = normalizeName(options.tab.name);
  if (tabName === normalizeName(MEETINGS_TAB_NAME)) {
    return isMeetingEntity(options.linkedEntity);
  }
  if (tabName === normalizeName(MEETING_FOLLOW_UP_TASKS_TAB_NAME)) {
    return isTaskMeetingTracker(options.linkedEntity);
  }
  return true;
}

export function isTaskMeetingTabVisibleOnRecord(
  entity: Entity,
  record: EntityRecord,
  tab: Pick<EntityTab, "name" | "kind">,
): boolean {
  if (!isMeetingEntity(entity)) return true;
  const name = normalizeName(tab.name);
  if (
    name === normalizeName(MEETING_FOLLOW_UP_TASKS_TAB_NAME) &&
    meetingParentTaskId(entity, record) != null
  ) {
    return false;
  }
  if (
    name === normalizeName(MEETING_FOLLOW_UP_SUBTASKS_TAB_NAME) &&
    meetingParentTaskId(entity, record) == null
  ) {
    return false;
  }
  return true;
}

export function resolveTaskMeetingHeaderField(
  entity: Entity,
): EntityField | null {
  if (!isMeetingEntity(entity)) return null;
  return findEntityFieldByName(entity, MEETING_STATUS_FIELD_NAME);
}

function compareDatetime(left: string, right: string): number {
  const a = left.trim();
  const b = right.trim();
  if (!a || !b) return 0;
  const leftKey = a.includes("T") && b.includes("T") ? a : a.slice(0, 10);
  const rightKey = a.includes("T") && b.includes("T") ? b : b.slice(0, 10);
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

/** Blocks save when a meeting is incomplete for its status. */
export function taskMeetingSaveBlockReason(
  entity: Entity,
  values: Record<string, string>,
): string | null {
  if (!isMeetingEntity(entity)) return null;

  const startField = findEntityFieldByName(entity, MEETING_START_FIELD_NAME);
  const endField = findEntityFieldByName(entity, MEETING_END_FIELD_NAME);
  const start = startField ? (values[startField.id] ?? "").trim() : "";
  const end = endField ? (values[endField.id] ?? "").trim() : "";
  if (start && end && compareDatetime(end, start) < 0) {
    return "Окончание встречи не может быть раньше начала.";
  }

  const statusField = findEntityFieldByName(entity, MEETING_STATUS_FIELD_NAME);
  const heldId = findListOptionId(statusField, MEETING_STATUS_HELD);
  const statusId = statusField
    ? (parseEntityListValueIds(values[statusField.id])[0] ?? "")
    : "";
  if (heldId && statusId === heldId) {
    const outcomes = findEntityFieldByName(entity, MEETING_OUTCOMES_FIELD_NAME);
    const raw = outcomes ? (values[outcomes.id] ?? "") : "";
    if (!outcomes || isEmptyRichText(raw)) {
      return "Чтобы отметить встречу проведённой, заполните итоги.";
    }
  }
  return null;
}

export function findMeetingOrganizerField(
  entity: Entity,
): EntityField | null {
  const field = findEntityFieldByName(entity, MEETING_ORGANIZER_FIELD_NAME);
  if (!field) return null;
  if (field.type !== "relation" && field.type !== "belonging") return null;
  return field;
}
