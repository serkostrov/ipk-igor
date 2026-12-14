import {
  collectDeptCalculationRecordsForParent,
  getEntityConfig,
  getEntityDisplayName,
  getEntityFieldDisplayName,
  getEntityParentLinkField,
  getEntityRecordById,
  getEntityRecordsLinkedByField,
  getEntityRelationTargetId,
  isDeptCalculationsEntity,
  isEntityTabWithLinkedEntity,
  parseEntityRelationIds,
  resolveEntityTabParentLinkFieldId,
  resolveEntityTabParentLinkFieldIds,
  SYSTEM_USERS_ENTITY_ID,
  type Entity,
  type EntityField,
  type EntityTab,
} from "@/entities/entity";

/** Prefer live store entity — ctx snapshots miss just-created rows. */
function liveEntity(
  entityId: string,
  fallback: Entity | null | undefined,
): Entity | null {
  const live =
    getEntityConfig().entities.find((item) => item.id === entityId) ?? null;
  return live ?? fallback ?? null;
}
import type { AutomationCreateParentFromRelated } from "../model/actions";
import type { AutomationAskRelatedField } from "../model/types";

/** Users are people fields, not createRecord parent hosts. */
function isCreateRecordParentEntity(entity: Entity) {
  return entity.id !== SYSTEM_USERS_ENTITY_ID;
}

/**
 * How a host record links to a child entity (owned sub-entity or linked tab).
 * Used by createRecord · multiple and parent auto-link on create.
 */
export type HostChildParentLink = {
  field: EntityField;
  /** Linked-entity tab on the host, when the child is reached that way. */
  tab: EntityTab | null;
};

/**
 * Resolve the child→parent relation field for creating rows under `host`
 * (tab `parentLinkFieldId`, owned `parentEntityId`, or inferred belonging).
 */
export function resolveHostChildParentLinkField(
  host: Entity,
  child: Entity,
): HostChildParentLink | null {
  for (const tab of host.tabs) {
    if (!isEntityTabWithLinkedEntity(tab) || tab.linkedEntityId !== child.id) {
      continue;
    }
    const linkFieldId = resolveLinkedTabParentLinkFieldId(tab, child, host.id);
    if (!linkFieldId) continue;
    const field = child.fields.find((item) => item.id === linkFieldId);
    if (!field) continue;
    if (field.type !== "relation" && field.type !== "belonging") continue;
    if (getEntityRelationTargetId(field) !== host.id) continue;
    return { field, tab };
  }

  if (child.parentEntityId?.trim() === host.id) {
    const owned = getEntityParentLinkField(child);
    if (owned) return { field: owned, tab: null };
  }

  const inferred = child.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      getEntityRelationTargetId(field) === host.id,
  );
  if (inferred) return { field: inferred, tab: null };
  return null;
}

/** Namespace for related-ask draft keys (`related:{scope}:…`). */
export function askRelatedScopeKey(
  ask: Pick<AutomationAskRelatedField, "relationFieldId" | "linkedTabId">,
): string {
  const tabId = ask.linkedTabId?.trim();
  if (tabId) return `tab:${tabId}`;
  return ask.relationFieldId;
}

export type AskRelatedTargetResolution = {
  scopeKey: string;
  label: string;
  relatedEntity: Entity;
  relatedRecordIds: string[];
};

export function resolveLinkedTabParentLinkFieldId(
  tab: EntityTab,
  linkedEntity: Entity,
  parentEntityId: string,
): string | null {
  return resolveEntityTabParentLinkFieldId(tab, linkedEntity, parentEntityId);
}

/** Child record ids for a linked-entity tab on the parent record. */
export async function collectLinkedTabRecordIds(options: {
  tab: EntityTab;
  linkedEntity: Entity;
  parentEntityId: string;
  parentRecordId: string;
}): Promise<string[]> {
  const { tab, linkedEntity, parentEntityId, parentRecordId } = options;
  const linkFieldIds = resolveEntityTabParentLinkFieldIds(
    tab,
    linkedEntity,
    parentEntityId,
  );
  if (linkFieldIds.length === 0) return [];

  const preferredLinkFieldId = linkFieldIds[0]!;
  const isSelfRef = linkedEntity.id === parentEntityId;
  const parentRecord = isSelfRef
    ? ((await getEntityRecordById(linkedEntity, parentRecordId)) ?? null)
    : null;
  const outgoingIds = parseEntityRelationIds(
    parentRecord?.values[preferredLinkFieldId],
  );

  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || id === parentRecordId || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  // Union every child→parent link field so hidden tab-links and user-facing
  // twins both surface the row (сквозное отображение).
  for (const linkFieldId of linkFieldIds) {
    for (const record of await getEntityRecordsLinkedByField(
      linkedEntity,
      linkFieldId,
      parentRecordId,
    )) {
      push(record.id);
    }
  }

  if (!isSelfRef || outgoingIds.length === 0) return ids;
  for (const id of outgoingIds) push(id);
  return ids;
}

/**
 * Child records linked to `parentRecordId` via belonging / relation on the
 * child (createRecord sets this — the parent forward relation may stay empty).
 * Always unions linked-tab hits with a direct parent-link scan so fan-out
 * siblings are not dropped when one discovery path is incomplete.
 */
export async function collectRecordsLinkedToParent(options: {
  childEntity: Entity;
  parentEntityId: string;
  parentRecordId: string;
  host?: Entity | null;
}): Promise<string[]> {
  const { childEntity, parentEntityId, parentRecordId, host } = options;
  if (!parentRecordId.trim()) return [];

  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || id === parentRecordId || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  if (host) {
    for (const tab of host.tabs) {
      if (
        !isEntityTabWithLinkedEntity(tab) ||
        tab.linkedEntityId !== childEntity.id
      ) {
        continue;
      }
      for (const id of await collectLinkedTabRecordIds({
        tab,
        linkedEntity: childEntity,
        parentEntityId: host.id,
        parentRecordId,
      })) {
        push(id);
      }
    }
  }

  const linkField =
    (host ? resolveHostChildParentLinkField(host, childEntity)?.field : null) ??
    (childEntity.parentEntityId?.trim() === parentEntityId
      ? getEntityParentLinkField(childEntity)
      : null) ??
    childEntity.fields.find(
      (field) =>
        (field.type === "relation" || field.type === "belonging") &&
        getEntityRelationTargetId(field) === parentEntityId,
    ) ??
    null;
  if (linkField) {
    for (const record of await getEntityRecordsLinkedByField(
      childEntity,
      linkField.id,
      parentRecordId,
    )) {
      push(record.id);
    }
  }
  return ids;
}

/**
 * One resolver per persist / validate / seed pass: many asks share a tab or
 * relation scope and must not re-hit the database for the same child set.
 */
export function createAskRelatedTargetResolver(options: {
  triggerEntity: Entity;
  entities: readonly Entity[];
  triggerRecordId: string;
  triggerValues: Record<string, string>;
}): (
  ask: AutomationAskRelatedField,
) => Promise<AskRelatedTargetResolution | null> {
  const cache = new Map<string, Promise<AskRelatedTargetResolution | null>>();
  return (ask) => {
    const scopeKey = askRelatedScopeKey(ask);
    const cacheKey = scopeKey || `ask:${ask.id}`;
    const hit = cache.get(cacheKey);
    if (hit) return hit;
    const pending = resolveAskRelatedTarget({ ...options, ask });
    cache.set(cacheKey, pending);
    return pending;
  };
}

/**
 * Resolve related entity + record ids for one ask row
 * (forward relation or linked-entity tab).
 */
export async function resolveAskRelatedTarget(options: {
  triggerEntity: Entity;
  entities: readonly Entity[];
  ask: AutomationAskRelatedField;
  triggerRecordId: string;
  triggerValues: Record<string, string>;
}): Promise<AskRelatedTargetResolution | null> {
  const { triggerEntity, entities, ask, triggerRecordId, triggerValues } =
    options;
  const entityById = new Map(entities.map((item) => [item.id, item]));
  const linkedTabId = ask.linkedTabId?.trim() || null;

  if (linkedTabId) {
    const tab = triggerEntity.tabs.find((item) => item.id === linkedTabId);
    if (!tab || !isEntityTabWithLinkedEntity(tab) || !tab.linkedEntityId) {
      return null;
    }
    const relatedEntity = entityById.get(tab.linkedEntityId);
    if (!relatedEntity) return null;
    // Tab walk already covers this linked entity; only union the reverse
    // parent-link scan so we do not repeat the same linked-field lookup.
    const fromTab = await collectLinkedTabRecordIds({
      tab,
      linkedEntity: relatedEntity,
      parentEntityId: triggerEntity.id,
      parentRecordId: triggerRecordId,
    });
    const linkedIds = await collectRecordsLinkedToParent({
      childEntity: relatedEntity,
      parentEntityId: triggerEntity.id,
      parentRecordId: triggerRecordId,
      host: null,
    });
    return {
      scopeKey: askRelatedScopeKey(ask),
      label:
        tab.name.trim() || getEntityDisplayName(relatedEntity) || "Подсущность",
      relatedEntity,
      relatedRecordIds: await withDeptCalculationParentRows(
        relatedEntity,
        triggerEntity,
        triggerRecordId,
        [...new Set([...fromTab, ...linkedIds])],
      ),
    };
  }

  const relationField = triggerEntity.fields.find(
    (field) => field.id === ask.relationFieldId,
  );
  if (!relationField) return null;
  const targetId = getEntityRelationTargetId(relationField);
  const relatedEntity = targetId ? entityById.get(targetId) : undefined;
  if (!relatedEntity) return null;

  // Prefer the form/live forward relation, but always union children that
  // only link parent←child (fan-out siblings often miss the forward id).
  const forwardIds = parseEntityRelationIds(triggerValues[ask.relationFieldId]);
  const linkedIds = await collectRecordsLinkedToParent({
    childEntity: relatedEntity,
    parentEntityId: triggerEntity.id,
    parentRecordId: triggerRecordId,
    host: triggerEntity,
  });
  const relatedRecordIds = await withDeptCalculationParentRows(
    relatedEntity,
    triggerEntity,
    triggerRecordId,
    [...new Set([...forwardIds, ...linkedIds])],
  );

  return {
    scopeKey: askRelatedScopeKey(ask),
    label: getEntityFieldDisplayName(relationField),
    relatedEntity,
    relatedRecordIds,
  };
}

/**
 * Fan-out rows often hang on a parent link the tab config does not name.
 * Union every «Расчёты отделов» row of this parent into the ask target.
 */
async function withDeptCalculationParentRows(
  relatedEntity: Entity,
  parentEntity: Entity,
  parentRecordId: string,
  ids: string[],
): Promise<string[]> {
  if (!isDeptCalculationsEntity(relatedEntity)) return ids;
  const rows = await collectDeptCalculationRecordsForParent(relatedEntity, {
    entity: parentEntity,
    recordId: parentRecordId,
  });
  return [...new Set([...ids, ...rows.map((record) => record.id)])];
}

/** Linked-entity tabs on the host that can supply related ask fields. */
export function getAskRelatedLinkedTabs(
  entity: Entity,
  entities: readonly Entity[],
): Array<{ tab: EntityTab; target: Entity }> {
  const entityById = new Map(entities.map((item) => [item.id, item]));
  const result: Array<{ tab: EntityTab; target: Entity }> = [];
  for (const tab of entity.tabs) {
    if (!isEntityTabWithLinkedEntity(tab) || !tab.linkedEntityId) continue;
    const target = entityById.get(tab.linkedEntityId);
    if (!target) continue;
    const linkFieldId = resolveLinkedTabParentLinkFieldId(
      tab,
      target,
      entity.id,
    );
    if (!linkFieldId) continue;
    result.push({ tab, target });
  }
  return result;
}

export type CreateParentFromRelatedResolution = {
  parentEntity: Entity;
  parentLabel: string;
  parentRecordIds: string[];
};

/**
 * Intermediate related parents on the trigger that can own `createTarget`
 * (e.g. «Расчёты отделов» for «Подзадачи» when the task is on «Разбор ТКП»).
 */
export type CreateParentFromRelatedOption = {
  parentFrom: AutomationCreateParentFromRelated;
  parentEntity: Entity;
  label: string;
};

function collectChildEntitiesOf(
  parent: Entity,
  entities: readonly Entity[],
): Entity[] {
  const ids = new Set<string>();
  for (const entity of entities) {
    if (entity.parentEntityId === parent.id) ids.add(entity.id);
  }
  for (const tab of parent.tabs) {
    if (isEntityTabWithLinkedEntity(tab) && tab.linkedEntityId) {
      ids.add(tab.linkedEntityId);
    }
  }
  return entities.filter((entity) => ids.has(entity.id));
}

export function getCreateParentFromRelatedOptions(
  sourceEntity: Entity,
  createTarget: Entity,
  entities: readonly Entity[],
): CreateParentFromRelatedOption[] {
  const options: CreateParentFromRelatedOption[] = [];
  const seen = new Set<string>();

  for (const { tab, target } of getAskRelatedLinkedTabs(
    sourceEntity,
    entities,
  )) {
    if (!isCreateRecordParentEntity(target)) continue;
    if (!resolveHostChildParentLinkField(target, createTarget)) continue;
    const key = `tab:${tab.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      parentFrom: { linkedTabId: tab.id },
      parentEntity: target,
      label: tab.name.trim() || getEntityDisplayName(target) || "Подсущность",
    });
  }

  for (const field of sourceEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entities.find((item) => item.id === targetId);
    if (!target || !isCreateRecordParentEntity(target)) continue;
    if (!resolveHostChildParentLinkField(target, createTarget)) continue;
    const key = `rel:${field.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    options.push({
      parentFrom: { relationFieldId: field.id },
      parentEntity: target,
      label: getEntityFieldDisplayName(field),
    });
  }

  return options;
}

/**
 * Ready-made createRecord configs: create rows under already-existing related
 * parents on the trigger (later task — not nested into a create in the same action).
 * e.g. «Подзадачи» inside existing «Расчёты отделов» while the task is on «Разбор ТКП».
 */
export type CreateUnderExistingRelatedOption = {
  createEntity: Entity;
  parentFrom: AutomationCreateParentFromRelated;
  parentEntity: Entity;
  parentLabel: string;
  createLabel: string;
};

export function getCreateUnderExistingRelatedOptions(
  sourceEntity: Entity,
  entities: readonly Entity[],
): CreateUnderExistingRelatedOption[] {
  const options: CreateUnderExistingRelatedOption[] = [];
  const seen = new Set<string>();

  const push = (
    createEntity: Entity,
    parentFrom: AutomationCreateParentFromRelated,
    parentEntity: Entity,
    parentLabel: string,
  ) => {
    if (!resolveHostChildParentLinkField(parentEntity, createEntity)) return;
    const key = `${createEntity.id}:${parentFrom.linkedTabId ?? ""}:${parentFrom.relationFieldId ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    const tabName = parentEntity.tabs
      .find(
        (tab) =>
          isEntityTabWithLinkedEntity(tab) &&
          tab.linkedEntityId === createEntity.id,
      )
      ?.name.trim();
    options.push({
      createEntity,
      parentFrom,
      parentEntity,
      parentLabel,
      createLabel: tabName || getEntityDisplayName(createEntity),
    });
  };

  for (const { tab, target } of getAskRelatedLinkedTabs(
    sourceEntity,
    entities,
  )) {
    if (!isCreateRecordParentEntity(target)) continue;
    const parentLabel =
      tab.name.trim() || getEntityDisplayName(target) || "Подсущность";
    for (const child of collectChildEntitiesOf(target, entities)) {
      push(child, { linkedTabId: tab.id }, target, parentLabel);
    }
  }

  for (const field of sourceEntity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entities.find((item) => item.id === targetId);
    if (!target || !isCreateRecordParentEntity(target)) continue;
    const parentLabel = getEntityFieldDisplayName(field);
    for (const child of collectChildEntitiesOf(target, entities)) {
      push(child, { relationFieldId: field.id }, target, parentLabel);
    }
  }

  return options.sort((left, right) =>
    `${left.parentLabel}/${left.createLabel}`.localeCompare(
      `${right.parentLabel}/${right.createLabel}`,
      "ru",
    ),
  );
}

/**
 * Resolve existing related parent records for `createRecord.parentFromRelated`.
 */
export async function resolveCreateParentFromRelated(options: {
  triggerEntity: Entity;
  entities: readonly Entity[];
  parentFrom: AutomationCreateParentFromRelated;
  triggerRecordId: string;
  triggerValues: Record<string, string>;
}): Promise<CreateParentFromRelatedResolution | null> {
  const {
    triggerEntity,
    entities,
    parentFrom,
    triggerRecordId,
    triggerValues,
  } = options;
  const linkedTabId = parentFrom.linkedTabId?.trim() || null;
  const relationFieldId = parentFrom.relationFieldId?.trim() || null;

  if (linkedTabId) {
    const tab = triggerEntity.tabs.find((item) => item.id === linkedTabId);
    if (!tab || !isEntityTabWithLinkedEntity(tab) || !tab.linkedEntityId) {
      return null;
    }
    const schema =
      entities.find((item) => item.id === tab.linkedEntityId) ?? null;
    const parentEntity = liveEntity(tab.linkedEntityId, schema);
    if (!parentEntity) return null;
    const fromTab = await collectLinkedTabRecordIds({
      tab,
      linkedEntity: parentEntity,
      parentEntityId: triggerEntity.id,
      parentRecordId: triggerRecordId,
    });
    const linkedIds = await collectRecordsLinkedToParent({
      childEntity: parentEntity,
      parentEntityId: triggerEntity.id,
      parentRecordId: triggerRecordId,
      host: triggerEntity,
    });
    return {
      parentEntity,
      parentLabel:
        tab.name.trim() || getEntityDisplayName(parentEntity) || "Подсущность",
      parentRecordIds: [...new Set([...fromTab, ...linkedIds])],
    };
  }

  if (relationFieldId) {
    const relationField = triggerEntity.fields.find(
      (field) => field.id === relationFieldId,
    );
    if (!relationField) return null;
    const targetId = getEntityRelationTargetId(relationField);
    const schema = targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
    const parentEntity = targetId ? liveEntity(targetId, schema) : null;
    if (!parentEntity) return null;
    const forwardIds = parseEntityRelationIds(triggerValues[relationFieldId]);
    const linkedIds = await collectRecordsLinkedToParent({
      childEntity: parentEntity,
      parentEntityId: triggerEntity.id,
      parentRecordId: triggerRecordId,
      host: triggerEntity,
    });
    return {
      parentEntity,
      parentLabel: getEntityFieldDisplayName(relationField),
      parentRecordIds: [...new Set([...forwardIds, ...linkedIds])],
    };
  }

  return null;
}

/**
 * Relation/dependencies field on `parent` that points at `childEntityId`
 * (write created child id back onto the parent — tabs often read this side).
 */
export function resolveParentForwardChildField(
  parent: Entity,
  childEntityId: string,
): EntityField | null {
  const matches = parent.fields.filter(
    (field) =>
      (field.type === "relation" || field.type === "dependencies") &&
      getEntityRelationTargetId(field) === childEntityId,
  );
  return matches[0] ?? null;
}
