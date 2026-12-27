import type {
  AutomationAssigneeLeafResolver,
  AutomationAssigneeResolver,
} from "../model/assignee";
import { relatedFieldRelationPath } from "../model/assignee";
import {
  matchAutomationConditions,
  type AutomationConditionEvalContext,
} from "./evaluate-conditions";
import {
  SYSTEM_USERS_ENTITY_ID,
  SYSTEM_USERS_FIELD_ROLE_ID,
  collectRelationGroupsIdsAtDepth,
  collectRelationGroupsLeafIds,
  collectTkpStageDepartmentPairs,
  findDeptCalculationsGroupsField,
  relatedLeadForeignDepartmentIds,
  collectDeptCalculationRecordsForParent,
  getEntityRecordsLinkedByField,
  getEntityRecordById,
  isDeptCalculationsEntity,
  isTkpAnalysisEntity,
  getEntityRecordsByFirstListOption,
  getEntityRelationTargetId,
  getRelationGroupsLeafEntityId,
  getRelationGroupsLevelEntityId,
  getSystemUsersEntity,
  findEntityManagerUserField,
  childValuesSelectGipDepartment,
  isEntityRelationLikeFieldType,
  parseEntityRelationGroups,
  mapAssigneeValuesToUserIds,
  parseEntityRelationIds,
  resolveTkpGipAssigneeUserIds,
  resolveUserIdsFromPeopleField,
  type Entity,
  type EntityField,
} from "@/entities/entity";

export type ResolveAssigneeContext = AutomationConditionEvalContext & {
  actorUserId?: string | null;
  entities?: Entity[];
  triggerEntityId?: string;
  /** Trigger record id — required to walk linked-entity tabs. */
  triggerRecordId?: string | null;
};

function resolveFieldTarget(
  entities: Entity[],
  entityId: string,
  fieldId: string,
): string | null {
  const host = entities.find((item) => item.id === entityId);
  const source = host?.fields.find((item) => item.id === fieldId);
  return source ? getEntityRelationTargetId(source) : null;
}

/** Relation, belonging or relationGroups hop used in assignee paths. */
function findBridgeField(
  entity: Entity | null | undefined,
  fieldId: string,
): EntityField | null {
  const field = entity?.fields.find((item) => item.id === fieldId);
  if (!field) return null;
  if (isEntityRelationLikeFieldType(field.type)) return field;
  if (
    field.type === "relationGroups" &&
    (field.relationGroups?.levels.length ?? 0) > 0
  ) {
    return field;
  }
  return null;
}

function bridgeRelatedRecordIds(
  values: Record<string, string | undefined>,
  field: EntityField,
  relationGroupsDepth?: number,
): string[] {
  if (isEntityRelationLikeFieldType(field.type)) {
    return parseEntityRelationIds(values[field.id]);
  }
  if (field.type === "relationGroups") {
    const nodes = parseEntityRelationGroups(values[field.id]);
    if (relationGroupsDepth != null && Number.isFinite(relationGroupsDepth)) {
      return collectRelationGroupsIdsAtDepth(nodes, relationGroupsDepth);
    }
    return collectRelationGroupsLeafIds(nodes);
  }
  return [];
}

function bridgeTargetEntityId(
  field: EntityField,
  entities: Entity[],
  relationGroupsDepth?: number,
): string | null {
  if (isEntityRelationLikeFieldType(field.type)) {
    return getEntityRelationTargetId(field);
  }
  if (field.type === "relationGroups") {
    const resolve = (entityId: string, fieldId: string) =>
      resolveFieldTarget(entities, entityId, fieldId);
    if (relationGroupsDepth != null && Number.isFinite(relationGroupsDepth)) {
      let previous: string | null = null;
      let atDepth: string | null = null;
      for (let i = 0; i <= relationGroupsDepth; i++) {
        const level = field.relationGroups?.levels[i];
        if (!level) return null;
        atDepth = getRelationGroupsLevelEntityId(level, previous, resolve);
        if (!atDepth) return null;
        previous = atDepth;
      }
      return atDepth;
    }
    return getRelationGroupsLeafEntityId(field.relationGroups, resolve);
  }
  return null;
}

async function collectLinkedChildCursors(
  linkedChild: {
    entityId: string;
    parentFieldId: string;
  },
  entities: Entity[],
  triggerRecordId: string,
  fanOut: boolean,
): Promise<
  Array<{
    entity: Entity;
    values: Record<string, string | undefined>;
    recordId: string;
  }>
> {
  const childEntity = entities.find((item) => item.id === linkedChild.entityId);
  if (!childEntity) return [];
  const foreignDepartments = fanOut
    ? await relatedLeadForeignDepartmentIds(triggerRecordId)
    : new Set<string>();
  const departmentField = childEntity.fields.find(
    (field) =>
      field.name.trim().toLocaleLowerCase("ru").replaceAll("ё", "е") === "отдел",
  );
  const parentField =
    childEntity.fields.find((field) => field.id === linkedChild.parentFieldId) ??
    null;
  const parentEntityId = parentField
    ? getEntityRelationTargetId(parentField)
    : null;
  const parentEntity = parentEntityId
    ? (entities.find((item) => item.id === parentEntityId) ?? null)
    : null;
  // Page scope often has not loaded «Расчёты отделов». Linked lookup reads the
  // database; fan-out from «Разбор ТКП» also follows the parent forward link.
  const children =
    fanOut &&
    parentEntity &&
    isDeptCalculationsEntity(childEntity) &&
    isTkpAnalysisEntity(parentEntity)
      ? await collectDeptCalculationRecordsForParent(childEntity, {
          entity: parentEntity,
          recordId: triggerRecordId,
        })
      : await getEntityRecordsLinkedByField(
          childEntity,
          linkedChild.parentFieldId,
          triggerRecordId,
        );
  const pick = fanOut ? children : children.slice(0, 1);
  const cursors: Array<{
    entity: Entity;
    values: Record<string, string | undefined>;
    recordId: string;
  }> = [];
  for (const record of pick) {
    // ТЗ: руководители отделов заполняют параллельно; ГИП — на следующем
    // этапе («Проверить и утвердить…»). Строки «ГИП» в «Расчётах отделов»
    // не должны порождать задание «Заполнить разбор ТКП».
    if (
      fanOut &&
      (await childValuesSelectGipDepartment({
        childEntity,
        childValues: record.values,
        entities,
      }))
    ) {
      continue;
    }
    if (fanOut && foreignDepartments.size > 0) {
      const groupsField = findDeptCalculationsGroupsField(childEntity);
      const departmentId =
        (departmentField
          ? parseEntityRelationIds(record.values[departmentField.id])[0]
          : "") ||
        collectTkpStageDepartmentPairs(
          groupsField ? record.values[groupsField.id] : undefined,
        )[0]?.departmentId ||
        "";
      if (departmentId && foreignDepartments.has(departmentId)) {
        continue;
      }
    }
    cursors.push({
      entity: childEntity,
      values: record.values,
      recordId: record.id,
    });
  }
  return cursors;
}

async function resolveRelatedFieldUserIds(
  resolver: Extract<AutomationAssigneeLeafResolver, { type: "relatedField" }>,
  ctx: ResolveAssigneeContext,
): Promise<string[]> {
  const values = ctx.values;
  const entities = ctx.entities;
  const triggerEntityId = ctx.triggerEntityId;
  const path = relatedFieldRelationPath(resolver);
  const linkedChild = resolver.linkedChild;

  if (!linkedChild && path.length === 0) return [];

  if (!values || !entities || !triggerEntityId) {
    return [];
  }

  const rootEntity = entities.find((entity) => entity.id === triggerEntityId);
  if (!rootEntity) return [];

  // Fan-out only when the template explicitly sets fanOut (ТЗ §10 п.6).
  // Scenario config for department calc must set fanOut: true.
  const fanOut = resolver.fanOut === true;
  const depths = resolver.relationGroupsDepths ?? [];
  type Cursor = {
    entity: Entity;
    values: Record<string, string | undefined>;
    recordId?: string;
  };

  let cursors: Cursor[] = [{ entity: rootEntity, values }];

  if (linkedChild) {
    const triggerRecordId = ctx.triggerRecordId?.trim() ?? "";
    if (!triggerRecordId) return [];
    cursors = await collectLinkedChildCursors(
      linkedChild,
      entities,
      triggerRecordId,
      fanOut,
    );
    if (cursors.length === 0) return [];
  }

  for (let hopIndex = 0; hopIndex < path.length; hopIndex++) {
    const relationFieldId = path[hopIndex]!;
    const hopDepth = depths[hopIndex];
    const nextCursors: Cursor[] = [];
    for (const cursor of cursors) {
      const bridgeField = findBridgeField(cursor.entity, relationFieldId);
      if (!bridgeField) continue;

      // Nested departments in «Стадия/отделы»: default to deepest level.
      const effectiveDepth =
        hopDepth != null && Number.isFinite(hopDepth)
          ? hopDepth
          : bridgeField.type === "relationGroups" &&
              (bridgeField.relationGroups?.levels.length ?? 0) > 1
            ? bridgeField.relationGroups!.levels.length - 1
            : undefined;

      const relatedIds = bridgeRelatedRecordIds(
        cursor.values,
        bridgeField,
        effectiveDepth,
      );
      const hopIds = fanOut ? relatedIds : relatedIds.slice(0, 1);
      if (hopIds.length === 0) continue;

      const targetId = bridgeTargetEntityId(
        bridgeField,
        entities,
        effectiveDepth,
      );
      const relatedEntity =
        (targetId ? entities.find((entity) => entity.id === targetId) : null) ??
        null;
      if (!relatedEntity) continue;

      const usersEntity = getSystemUsersEntity(entities);
      for (const relatedId of hopIds) {
        const relatedRecord = await getEntityRecordById(
          relatedEntity,
          relatedId,
        );
        if (relatedRecord) {
          nextCursors.push({
            entity: relatedEntity,
            values: relatedRecord.values,
            recordId: relatedRecord.id,
          });
          continue;
        }
        // Managers-task may store Users ids in department slots — still hop.
        const userRecord = await getEntityRecordById(usersEntity, relatedId);
        if (!userRecord || !usersEntity) continue;
        nextCursors.push({
          entity: usersEntity,
          values: userRecord.values,
          recordId: userRecord.id,
        });
      }
    }
    cursors = nextCursors;
    if (cursors.length === 0) return [];
  }

  const userIds: string[] = [];
  const seen = new Set<string>();
  const triggerRecordId = ctx.triggerRecordId?.trim() || null;
  for (const cursor of cursors) {
    // Prefer configured field; if missing/empty on this entity (e.g. wrongly
    // saved Users.«Руководитель»), fall back to catalog «Руководитель(и)».
    const configuredField =
      cursor.entity.fields.find((field) => field.id === resolver.fieldId) ??
      null;
    let fallbackIds = configuredField
      ? await resolveUserIdsFromPeopleField({
          entity: cursor.entity,
          field: configuredField,
          values: cursor.values,
          entities,
        })
      : await mapAssigneeValuesToUserIds(
          parseEntityRelationIds(cursor.values[resolver.fieldId]),
          entities,
        );
    if (fallbackIds.length === 0) {
      const managerField =
        configuredField ?? findEntityManagerUserField(cursor.entity);
      if (managerField && managerField.id !== resolver.fieldId) {
        fallbackIds = await resolveUserIdsFromPeopleField({
          entity: cursor.entity,
          field: managerField,
          values: cursor.values,
          entities,
        });
      }
    }
    // «Стадия/отделы» depth may already be Users (selected heads). Configured
    // «Отдел.Руководители» is empty on those rows — use the user cursor id.
    if (
      fallbackIds.length === 0 &&
      cursor.entity.id === SYSTEM_USERS_ENTITY_ID &&
      cursor.recordId?.trim()
    ) {
      fallbackIds = [cursor.recordId.trim()];
    }
    const stored =
      (cursor.recordId
        ? await getEntityRecordById(cursor.entity, cursor.recordId)
        : null) ?? null;
    const departmentRecord = stored ?? {
      id: cursor.recordId ?? "draft",
      values: Object.fromEntries(
        Object.entries(cursor.values).map(([key, value]) => [key, value ?? ""]),
      ),
      authUserId: null,
      createdBy: null,
      createdAt: null,
      schemaVersion: 0,
    };
    const gipIds = await resolveTkpGipAssigneeUserIds({
      triggerEntity: rootEntity,
      triggerValues: values,
      triggerRecordId,
      departmentEntity: cursor.entity,
      departmentRecord,
      entities,
      fallbackUserIds: fallbackIds,
    });
    const ids = gipIds ?? fallbackIds;
    const pick = fanOut ? ids : ids.slice(0, 1);
    for (const id of pick) {
      if (seen.has(id)) continue;
      seen.add(id);
      userIds.push(id);
    }
  }
  return userIds;
}

async function resolveLeaf(
  resolver: AutomationAssigneeLeafResolver,
  ctx: ResolveAssigneeContext,
): Promise<string[]> {
  switch (resolver.type) {
    case "none":
      return [];
    case "fixedUsers":
      return resolver.userIds;
    case "field": {
      const entities = ctx.entities ?? [];
      const host = entities.find((item) => item.id === ctx.triggerEntityId);
      const field = host?.fields.find((item) => item.id === resolver.fieldId);
      const ids =
        host && field
          ? await resolveUserIdsFromPeopleField({
              entity: host,
              field,
              values: ctx.values,
              entities,
            })
          : await mapAssigneeValuesToUserIds(
              parseEntityRelationIds(ctx.values[resolver.fieldId]),
              entities,
            );
      return ids[0] ? [ids[0]] : [];
    }
    case "relationFieldFanOut":
      return parseEntityRelationIds(ctx.values[resolver.fieldId]);
    case "relatedField":
      return resolveRelatedFieldUserIds(resolver, ctx);
    case "role": {
      const users = ctx.entities ? getSystemUsersEntity(ctx.entities) : null;
      if (!users) return [];
      const records = await getEntityRecordsByFirstListOption(
        users,
        SYSTEM_USERS_FIELD_ROLE_ID,
        resolver.roleId,
      );
      return records.map((record) => record.id);
    }
    case "recordCreator": {
      const creator =
        ctx.values.__createdByUserId?.trim() ||
        ctx.values.createdBy?.trim() ||
        "";
      if (creator) return [creator];
      return ctx.actorUserId ? [ctx.actorUserId] : [];
    }
    case "currentUser":
    default:
      return ctx.actorUserId ? [ctx.actorUserId] : [];
  }
}

/** Resolve assignee / watcher / recipient ids from a resolver + record values. */
export async function resolveAssigneeUserIds(
  resolver: AutomationAssigneeResolver,
  ctx: ResolveAssigneeContext,
): Promise<string[]> {
  const conditionCtx: ResolveAssigneeContext = {
    ...ctx,
    entityId: ctx.entityId ?? ctx.triggerEntityId,
  };
  if (resolver.type !== "conditional") {
    return resolveLeaf(resolver, conditionCtx);
  }

  for (const branch of resolver.branches) {
    if (matchAutomationConditions(branch.conditions, conditionCtx)) {
      return resolveLeaf(branch.resolver, conditionCtx);
    }
  }
  return resolveLeaf(resolver.elseResolver, conditionCtx);
}
