/**
 * Record-level edit policy for «Задачи»:
 * only «Постановщик» may change the card (observers / assignees view only).
 * Admins bypass at the access layer.
 */

import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityRelationIds,
} from "./field";
import { SYSTEM_USERS_ENTITY_ID } from "./system-entities";
import {
  findMeetingOrganizerField,
  isMeetingEntity,
} from "./task-meeting";
import type { Entity, EntityField, EntityRecord } from "./types";

/** Known CRM id for entity «Задачи». */
export const PROJECT_TASKS_ENTITY_ID =
  "entity-40393e1d-46a4-4cdd-9cf7-d82f3cf38b1b";

/** Known «Постановщик» relation on «Задачи». */
export const PROJECT_TASKS_SETTER_FIELD_ID =
  "field-ec4076ef-f1d6-40ea-be87-0459007f6931";

const TASKS_ENTITY_KEYS = ["задачи", "задача", "tasks"] as const;
const SETTER_NAME_KEYS = ["постановщик", "постановщик задачи"] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function viewerIdentityIds(options: {
  authUserId?: string | null;
  currentUserRecordId?: string | null;
}): Set<string> {
  const ids = new Set<string>();
  const auth = options.authUserId?.trim();
  const profile = options.currentUserRecordId?.trim();
  if (auth) ids.add(auth);
  if (profile) ids.add(profile);
  return ids;
}

function fieldIsUsersRelation(field: EntityField): boolean {
  if (field.type !== "relation" && field.type !== "belonging") return false;
  return getEntityRelationTargetId(field) === SYSTEM_USERS_ENTITY_ID;
}

/**
 * Soft-match «Задачи» by known id or display name (same keys as gantt hardcode).
 * Kept in the entity layer so access / store can use it without importing features.
 */
export function isProjectTasksEntity(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
): boolean {
  if (entity.id === PROJECT_TASKS_ENTITY_ID) return true;
  const names = [entity.name, entity.namePlural]
    .map((value) => normalizeName(value))
    .filter(Boolean);
  return names.some((name) => TASKS_ENTITY_KEYS.some((key) => name === key));
}

/** Resolve «Постановщик» — prefer known id, then name + Users relation. */
export function findProjectTaskSetterField(entity: Entity): EntityField | null {
  const byId = entity.fields.find(
    (field) => field.id === PROJECT_TASKS_SETTER_FIELD_ID,
  );
  if (byId && fieldIsUsersRelation(byId)) return byId;

  for (const field of entity.fields) {
    if (!fieldIsUsersRelation(field)) continue;
    const name = normalizeName(getEntityFieldDisplayName(field));
    if (SETTER_NAME_KEYS.some((key) => name === key || name.includes(key))) {
      return field;
    }
  }
  return null;
}

/**
 * Pure participant check: is the viewer listed as «Постановщик»?
 * `null` — policy does not apply (not tasks / no setter field).
 * Empty постановщик → only the record creator counts as setter.
 */
export function isViewerProjectTaskSetter(
  entity: Entity,
  record: EntityRecord,
  options: {
    authUserId?: string | null;
    currentUserRecordId?: string | null;
  },
): boolean | null {
  const meeting = isMeetingEntity(entity);
  if (!meeting && !isProjectTasksEntity(entity)) return null;

  const viewerIds = viewerIdentityIds(options);
  if (viewerIds.size === 0) return false;

  if (meeting) {
    const organizer = findMeetingOrganizerField(entity);
    if (!organizer) return false;
    const organizerIds = parseEntityRelationIds(
      record.values[organizer.id] ?? "",
    );
    if (organizerIds.length > 0) {
      return organizerIds.some((id) => viewerIds.has(id));
    }
    const createdBy = record.createdBy?.trim() ?? "";
    return Boolean(createdBy && viewerIds.has(createdBy));
  }

  const setter = findProjectTaskSetterField(entity);
  if (!setter) return null;

  const setterIds = parseEntityRelationIds(record.values[setter.id] ?? "");
  if (setterIds.length > 0) {
    return setterIds.some((id) => viewerIds.has(id));
  }

  const createdBy = record.createdBy?.trim() ?? "";
  return Boolean(createdBy && viewerIds.has(createdBy));
}

/**
 * Whether the viewer may edit/delete this task record.
 * Non-tasks entities → `true` (policy N/A). Pass `isAdmin` from the access layer.
 */
export function viewerMayEditProjectTaskRecord(
  entity: Entity,
  record: EntityRecord,
  options: {
    authUserId?: string | null;
    currentUserRecordId?: string | null;
    isAdmin?: boolean;
  },
): boolean {
  if (options.isAdmin) return true;
  const setter = isViewerProjectTaskSetter(entity, record, options);
  if (setter == null) return true;
  return setter;
}
