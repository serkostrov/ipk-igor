import { getEntityRecordById } from "./record-queries";
import {
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  parseEntityRelationIds,
} from "./field";
import {
  getEntityValueContext,
  getRecordFieldIds,
  resolveEntityLookupTarget,
  resolveRecordFieldCells,
  type EntityValueContext,
} from "./field-value";
import {
  findSystemUserByAuthId,
  getSystemUsersEntity,
  SYSTEM_USERS_ENTITY_ID,
} from "./system-entities";
import type {
  Entity,
  EntityField,
  EntityRecord,
  EntityRelationFilter,
} from "./types";

const DEPARTMENT_ENTITY_NAMES = [
  "Отделы",
  "Отдел",
  "Departments",
  "Department",
] as const;

const DEPARTMENT_FIELD_KEYS = [
  "отдел",
  "отделы",
  "отдел менеджера",
  "department",
  "departments",
  "manager department",
] as const;

/** Intermediate catalogs that often hop to departments (e.g. leads). */
const DEPARTMENT_HOP_ENTITY_KEYS = [
  "коммерческая группа",
  "коммерческие группы",
  "commercial group",
  "commercial groups",
] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru");
}

function entityNameMatches(
  entity: Pick<Entity, "id" | "name" | "namePlural">,
  keys: readonly string[],
): boolean {
  const candidates = [entity.id, entity.name, entity.namePlural]
    .map((value) => value.trim())
    .filter(Boolean);
  return keys.some((key) =>
    candidates.some((value) => normalizeName(value) === normalizeName(key)),
  );
}

function fieldLooksLikeDepartment(field: EntityField): boolean {
  const name = normalizeName(getEntityFieldDisplayName(field));
  return DEPARTMENT_FIELD_KEYS.some(
    (key) => name === key || name.includes(key),
  );
}

function entityById(
  entities: readonly Entity[],
  id: string,
): Entity | undefined {
  return entities.find((item) => item.id === id);
}

/** Catalog entity «Отделы» (by name, or via Users.«Отдел» relation target). */
export function findDepartmentsEntity(
  entities: readonly Entity[],
): Entity | null {
  const byName =
    entities.find((entity) =>
      entityNameMatches(entity, DEPARTMENT_ENTITY_NAMES),
    ) ?? null;
  if (byName) return byName;

  const users = getSystemUsersEntity(entities);
  if (!users) return null;
  for (const field of users.fields) {
    if (!fieldLooksLikeDepartment(field)) continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entityById(entities, targetId);
    if (target) return target;
  }
  return null;
}

const DEPARTMENT_SPHERE_FIELD_NAMES = ["сфера", "сфера деятельности"] as const;
const DEPARTMENT_PRODUCTION_OPTION_NAME = "производство";
const DEPARTMENT_PRODUCTION_CONDITION_ID = "condition-dept-sphere-production";

function departmentSphereField(departments: Entity): EntityField | null {
  return (
    departments.fields.find((field) => {
      if (field.type !== "list") return false;
      const name = normalizeName(getEntityFieldDisplayName(field));
      return DEPARTMENT_SPHERE_FIELD_NAMES.some((key) => name === key);
    }) ?? null
  );
}

/**
 * Catalog filter: department «Сфера» is «Производство».
 * `null` when the catalog has no such list — callers keep the full set.
 */
export function departmentProductionRelationFilter(
  departments: Entity,
): EntityRelationFilter | null {
  const sphere = departmentSphereField(departments);
  if (!sphere) return null;
  const production = sphere.listOptions.find(
    (option) =>
      normalizeName(option.name) === DEPARTMENT_PRODUCTION_OPTION_NAME,
  );
  if (!production) return null;
  return {
    matches: [],
    conditions: [
      {
        id: DEPARTMENT_PRODUCTION_CONDITION_ID,
        fieldId: sphere.id,
        operator: "in",
        values: [production.id],
      },
    ],
  };
}

/**
 * Nested «Отделы» in «Стадия/отделы» only offer production departments.
 * Other catalogs keep their own level filter.
 */
export function withDepartmentProductionCatalogFilter(
  entities: readonly Entity[],
  levelEntity: Entity | null | undefined,
  filter: EntityRelationFilter | null,
): EntityRelationFilter | null {
  if (!levelEntity) return filter;
  const departments = findDepartmentsEntity(entities);
  if (!departments || departments.id !== levelEntity.id) return filter;
  const production = departmentProductionRelationFilter(departments);
  if (!production) return filter;
  if (!filter) return production;
  const sphereFieldId = production.conditions[0]?.fieldId;
  const productionId = production.conditions[0]?.values?.[0];
  if (!sphereFieldId || !productionId) return filter;
  const already = filter.conditions.some(
    (condition) =>
      condition.fieldId === sphereFieldId &&
      condition.operator === "in" &&
      (condition.values ?? []).includes(productionId),
  );
  if (already) return filter;
  return {
    matches: filter.matches,
    conditions: [...filter.conditions, ...production.conditions],
  };
}

/** Relation / belonging fields that target the departments catalog. */
export function getDepartmentLinkFields(
  entity: Pick<Entity, "fields">,
  departmentsEntityId: string,
) {
  return entity.fields.filter((field) => {
    if (getEntityRelationTargetId(field) !== departmentsEntityId) return false;
    // Prefer fields named like «Отдел»; still accept any direct catalog link.
    return true;
  });
}

function getNamedDepartmentLinkFields(
  entity: Pick<Entity, "fields">,
  departmentsEntityId: string,
) {
  const links = getDepartmentLinkFields(entity, departmentsEntityId);
  const named = links.filter((field) => fieldLooksLikeDepartment(field));
  return named.length > 0 ? named : links;
}

/**
 * Head of a department or commercial group. «Менеджер» / «Менеджеры» is
 * membership, not headship — matching it made every member see every department.
 */
function findDepartmentHeadField(entity: Entity): EntityField | null {
  for (const field of entity.fields) {
    if (field.type !== "relation" && field.type !== "belonging") continue;
    if (getEntityRelationTargetId(field) !== SYSTEM_USERS_ENTITY_ID) continue;
    const name = getEntityFieldDisplayName(field)
      .trim()
      .toLocaleLowerCase("ru");
    if (name.includes("руководитель")) return field;
  }
  return null;
}

function lookupResolvesToDepartments(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
  departmentsEntityId: string,
): boolean {
  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) return false;
  if (target.entity.id === departmentsEntityId) return true;
  return getEntityRelationTargetId(target.field) === departmentsEntityId;
}

/** User-relation fields (to the system Users entity). */
function getUserLinkFields(entity: Pick<Entity, "fields">) {
  return entity.fields.filter((field) => {
    if (field.type !== "relation" && field.type !== "belonging") return false;
    return getEntityRelationTargetId(field) === SYSTEM_USERS_ENTITY_ID;
  });
}

const userDepartmentIdsCache = new WeakMap<
  readonly Entity[],
  Map<string, string[]>
>();
const viewerDepartmentIdsCache = new WeakMap<
  readonly Entity[],
  Map<string, string[]>
>();
const departmentLinkCache = new WeakMap<
  readonly Entity[],
  Map<string, boolean>
>();
const recordsByIdCache = new WeakMap<
  readonly EntityRecord[],
  Map<string, EntityRecord>
>();
const absentLinkedRecords = new Set<string>();

function readLocalRecord(
  entity: Entity,
  recordId: string,
): EntityRecord | undefined {
  let index = recordsByIdCache.get(entity.records);
  if (!index) {
    index = new Map(entity.records.map((record) => [record.id, record]));
    recordsByIdCache.set(entity.records, index);
  }
  return index.get(recordId);
}

/**
 * Linked row for department matching. A list filter loads the whole set once
 * and then reads locally — a miss must not turn into one request per record.
 */
async function readLinkedRecord(
  entity: Entity,
  recordId: string,
  resolveMissing: boolean,
): Promise<EntityRecord | undefined> {
  const local = readLocalRecord(entity, recordId);
  if (local) return local;
  if (!resolveMissing) return undefined;
  const absentKey = `${entity.id}:${recordId}`;
  if (absentLinkedRecords.has(absentKey)) return undefined;
  const loaded = await getEntityRecordById(entity, recordId);
  if (!loaded) absentLinkedRecords.add(absentKey);
  return loaded;
}

/**
 * Department ids for a Users record: «Отдел» field + catalogs where the user
 * is listed as «Руководитель» + «Отдел» of commercial groups they head.
 */
export function collectUserDepartmentIds(
  userRecord: EntityRecord,
  usersEntity: Entity,
  departmentsEntity: Entity,
  entities: readonly Entity[],
): string[] {
  let byUser = userDepartmentIdsCache.get(entities);
  if (!byUser) {
    byUser = new Map();
    userDepartmentIdsCache.set(entities, byUser);
  }
  const cached = byUser.get(userRecord.id);
  if (cached) return cached;

  const found = new Set<string>();
  const ctx = getEntityValueContext(entities);

  for (const field of getNamedDepartmentLinkFields(
    usersEntity,
    departmentsEntity.id,
  )) {
    for (const id of parseEntityRelationIds(userRecord.values[field.id])) {
      if (id) found.add(id);
    }
  }

  const managerField = findDepartmentHeadField(departmentsEntity);
  if (managerField) {
    for (const department of ctx.getRecords(departmentsEntity.id)) {
      const managers = parseEntityRelationIds(
        department.values[managerField.id],
      );
      if (managers.includes(userRecord.id)) found.add(department.id);
    }
  }

  // Commercial groups (and similar): head → group.«Отдел».
  for (const entity of entities) {
    if (!entityNameMatches(entity, DEPARTMENT_HOP_ENTITY_KEYS)) continue;
    const headField = findDepartmentHeadField(entity);
    if (!headField) continue;
    const deptFields = getDepartmentLinkFields(entity, departmentsEntity.id);
    if (deptFields.length === 0) continue;
    for (const group of ctx.getRecords(entity.id)) {
      const heads = parseEntityRelationIds(group.values[headField.id]);
      if (!heads.includes(userRecord.id)) continue;
      for (const field of deptFields) {
        for (const id of parseEntityRelationIds(group.values[field.id])) {
          if (id) found.add(id);
        }
      }
    }
  }

  const result = [...found];
  byUser.set(userRecord.id, result);
  return result;
}

/**
 * Direct «Отдел» or a hop through «Коммерческая группа».
 * An empty structural binding stays empty (no manager escape for orphan leads).
 */
function entityHasStructuralDepartmentBinding(
  entity: Entity,
  departmentsEntityId: string,
  entities: readonly Entity[],
): boolean {
  if (getDepartmentLinkFields(entity, departmentsEntityId).length > 0) {
    return true;
  }
  for (const field of entity.fields) {
    if (field.type !== "belonging" && field.type !== "relation") continue;
    const targetId = getEntityRelationTargetId(field);
    if (!targetId) continue;
    const target = entityById(entities, targetId);
    if (!target) continue;
    if (entityNameMatches(target, DEPARTMENT_HOP_ENTITY_KEYS)) return true;
  }
  return false;
}

/** Direct «Отдел», a department lookup, or a hop through «Коммерческая группа». */
function entityHasExplicitDepartmentBinding(
  entity: Entity,
  departmentsEntityId: string,
  entities: readonly Entity[],
): boolean {
  if (
    entityHasStructuralDepartmentBinding(entity, departmentsEntityId, entities)
  ) {
    return true;
  }
  return entity.fields.some(
    (field) =>
      field.type === "lookup" &&
      lookupResolvesToDepartments(entity, field, entities, departmentsEntityId),
  );
}

/** Whether «Своего отдела» can apply (department field, lookup, or hop). */
export function entitySupportsDepartmentScope(
  entity: Entity,
  entities: readonly Entity[],
): boolean {
  const departmentsEntity = findDepartmentsEntity(entities);
  if (!departmentsEntity) return false;
  return entityCanLinkToDepartments(entity, departmentsEntity.id, entities);
}

/**
 * Department ids of the current viewer (Users profile + managed departments).
 */
export function collectViewerDepartmentIds(
  entities: readonly Entity[],
  options: {
    authUserId: string | null;
    currentUserRecordId: string | null;
  },
): string[] {
  const departmentsEntity = findDepartmentsEntity(entities);
  const usersEntity = getSystemUsersEntity(entities);
  if (!departmentsEntity || !usersEntity) return [];

  const cacheKey = `${options.currentUserRecordId ?? ""}\0${options.authUserId ?? ""}`;
  let byViewer = viewerDepartmentIdsCache.get(entities);
  if (!byViewer) {
    byViewer = new Map();
    viewerDepartmentIdsCache.set(entities, byViewer);
  }
  const cached = byViewer.get(cacheKey);
  if (cached) return cached;

  const userRecord =
    (options.currentUserRecordId
      ? getEntityValueContext(entities).getRecord(
          usersEntity.id,
          options.currentUserRecordId,
        )
      : null) ?? findSystemUserByAuthId(entities, options.authUserId);

  if (!userRecord) {
    byViewer.set(cacheKey, []);
    return [];
  }
  const result = collectUserDepartmentIds(
    userRecord,
    usersEntity,
    departmentsEntity,
    entities,
  );
  byViewer.set(cacheKey, result);
  return result;
}

function entityCanLinkToDepartments(
  entity: Entity,
  departmentsEntityId: string,
  entities: readonly Entity[],
  depth = 0,
  seen = new Set<string>(),
): boolean {
  if (depth === 0 && seen.size === 0) {
    let cache = departmentLinkCache.get(entities);
    if (!cache) {
      cache = new Map();
      departmentLinkCache.set(entities, cache);
    }
    const key = `${entity.id}:${departmentsEntityId}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const value = computeEntityCanLinkToDepartments(
      entity,
      departmentsEntityId,
      entities,
      depth,
      seen,
    );
    cache.set(key, value);
    return value;
  }
  return computeEntityCanLinkToDepartments(
    entity,
    departmentsEntityId,
    entities,
    depth,
    seen,
  );
}

function computeEntityCanLinkToDepartments(
  entity: Entity,
  departmentsEntityId: string,
  entities: readonly Entity[],
  depth: number,
  seen: Set<string>,
): boolean {
  if (entity.id === departmentsEntityId) return true;
  if (entity.id === SYSTEM_USERS_ENTITY_ID) return true;
  if (depth > 3 || seen.has(entity.id)) return false;
  seen.add(entity.id);

  if (getDepartmentLinkFields(entity, departmentsEntityId).length > 0) {
    return true;
  }
  if (
    entity.fields.some(
      (field) =>
        field.type === "lookup" &&
        lookupResolvesToDepartments(
          entity,
          field,
          entities,
          departmentsEntityId,
        ),
    )
  ) {
    return true;
  }
  if (getUserLinkFields(entity).length > 0) return true;

  for (const field of entity.fields) {
    const targetId = getEntityRelationTargetId(field);
    if (!targetId || targetId === departmentsEntityId) continue;
    if (field.type !== "belonging" && field.type !== "relation") continue;
    const target = entityById(entities, targetId);
    if (!target) continue;
    const hopNamed = entityNameMatches(target, DEPARTMENT_HOP_ENTITY_KEYS);
    if (field.type === "relation" && field.relationMultiple && !hopNamed) {
      continue;
    }
    if (hopNamed) {
      // Commercial group binding is enough for department scope (empty
      // group.«Отдел» → record hidden). Do not require the link yet — and
      // never treat the group head Users as the department path.
      return true;
    }
    if (
      entityCanLinkToDepartments(
        target,
        departmentsEntityId,
        entities,
        depth + 1,
        seen,
      )
    ) {
      return true;
    }
  }
  return false;
}

type LookupTarget = {
  entity: Entity;
  field: EntityField;
};

/**
 * Department ids behind a lookup.
 * «Отдел менеджера» lands on the departments catalog and displays «Название».
 * The name is text, so the department id is the catalog row the lookup
 * reached (the manager's «Отдел»), not an id parsed out of that text.
 */
async function addLookupDepartmentIds(
  entity: Entity,
  record: EntityRecord,
  departmentsEntity: Entity,
  entities: readonly Entity[],
  found: Set<string>,
  scope?: { valueContext?: EntityValueContext; resolveMissing?: boolean },
): Promise<void> {
  const resolveMissing = scope?.resolveMissing !== false;
  for (const field of entity.fields) {
    if (field.type !== "lookup") continue;
    const target = resolveEntityLookupTarget(entity, field, entities);
    if (!target) continue;
    const onCatalog = target.entity.id === departmentsEntity.id;
    const fieldPointsAtDepartment =
      getEntityRelationTargetId(target.field) === departmentsEntity.id;
    if (!onCatalog && !fieldPointsAtDepartment) continue;

    const before = found.size;
    if (onCatalog) {
      for (const id of await lookupDepartmentIdsFromStoredLinks(
        entity,
        record,
        field,
        target,
        departmentsEntity,
        entities,
        resolveMissing,
      )) {
        if (id) found.add(id);
      }
      if (found.size === before && scope?.valueContext) {
        for (const cell of resolveRecordFieldCells(
          scope.valueContext,
          entity,
          record,
          field,
        )) {
          if (cell.entity.id === departmentsEntity.id && cell.record.id) {
            found.add(cell.record.id);
          }
        }
      }
      continue;
    }

    if (scope?.valueContext) {
      for (const id of getRecordFieldIds(
        scope.valueContext,
        entity,
        record,
        field,
      )) {
        if (id) found.add(id);
      }
    }
    if (found.size > before) continue;
    for (const id of await lookupDepartmentIdsFromStoredLinks(
      entity,
      record,
      field,
      target,
      departmentsEntity,
      entities,
      resolveMissing,
    )) {
      if (id) found.add(id);
    }
  }
}

async function lookupDepartmentIdsFromStoredLinks(
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
  target: LookupTarget,
  departmentsEntity: Entity,
  entities: readonly Entity[],
  resolveMissing: boolean,
): Promise<string[]> {
  const lookup = field.lookup;
  if (!lookup) return [];
  const bridge = entity.fields.find(
    (item) => item.id === lookup.relationFieldId,
  );
  if (!bridge || (bridge.type !== "relation" && bridge.type !== "belonging")) {
    return [];
  }
  const bridgeEntity = entityById(
    entities,
    getEntityRelationTargetId(bridge) ?? "",
  );
  if (!bridgeEntity) return [];

  const onCatalog = target.entity.id === departmentsEntity.id;
  const fieldPointsAtDepartment =
    getEntityRelationTargetId(target.field) === departmentsEntity.id;
  const viaFieldId = lookup.viaFieldId?.trim() ?? "";
  const ids: string[] = [];

  for (const bridgeId of parseEntityRelationIds(record.values[bridge.id])) {
    const bridgeRecord = await readLinkedRecord(
      bridgeEntity,
      bridgeId,
      resolveMissing,
    );
    if (!bridgeRecord) continue;
    if (!viaFieldId) {
      if (fieldPointsAtDepartment) {
        ids.push(
          ...parseEntityRelationIds(bridgeRecord.values[target.field.id]),
        );
      } else if (onCatalog && bridgeEntity.id === departmentsEntity.id) {
        ids.push(bridgeRecord.id);
      }
      continue;
    }
    const viaField = bridgeEntity.fields.find((item) => item.id === viaFieldId);
    if (!viaField || viaField.type !== "relation") continue;
    const viaIds = parseEntityRelationIds(bridgeRecord.values[viaField.id]);
    const viaTargetId = getEntityRelationTargetId(viaField);
    if (onCatalog || viaTargetId === departmentsEntity.id) {
      ids.push(...viaIds);
      continue;
    }
    if (!fieldPointsAtDepartment || !viaTargetId) continue;
    const viaEntity = entityById(entities, viaTargetId);
    if (!viaEntity) continue;
    for (const viaId of viaIds) {
      const viaRecord = await readLinkedRecord(
        viaEntity,
        viaId,
        resolveMissing,
      );
      if (!viaRecord) continue;
      ids.push(...parseEntityRelationIds(viaRecord.values[target.field.id]));
    }
  }
  return ids;
}

/**
 * User, department and commercial-group ids a department-scope pass will read.
 * Loaded once for a list, instead of one request per row.
 */
export function collectDepartmentScopeLinkIds(
  entity: Entity,
  records: readonly EntityRecord[],
  entities: readonly Entity[],
): string[] {
  const departmentsEntity = findDepartmentsEntity(entities);
  const ids = new Set<string>();
  const addValue = (value: string | undefined) => {
    for (const id of parseEntityRelationIds(value)) {
      if (id) ids.add(id);
    }
  };

  for (const record of records) {
    for (const field of entity.fields) {
      if (field.type === "lookup") {
        if (
          !departmentsEntity ||
          !lookupResolvesToDepartments(
            entity,
            field,
            entities,
            departmentsEntity.id,
          )
        ) {
          continue;
        }
        const bridge = entity.fields.find(
          (item) => item.id === field.lookup?.relationFieldId,
        );
        if (
          bridge &&
          (bridge.type === "relation" || bridge.type === "belonging")
        ) {
          addValue(record.values[bridge.id]);
        }
        continue;
      }
      if (field.type !== "relation" && field.type !== "belonging") continue;
      const targetId = getEntityRelationTargetId(field);
      if (!targetId) continue;
      if (targetId === SYSTEM_USERS_ENTITY_ID) {
        addValue(record.values[field.id]);
        continue;
      }
      if (departmentsEntity && targetId === departmentsEntity.id) {
        addValue(record.values[field.id]);
        continue;
      }
      const target = entityById(entities, targetId);
      if (target && entityNameMatches(target, DEPARTMENT_HOP_ENTITY_KEYS)) {
        addValue(record.values[field.id]);
      }
    }
  }
  return [...ids];
}

/**
 * Collect department ids linked to a record.
 * Prefer explicit «Отдел» / «Коммерческая группа»→«Отдел». Users-field hops
 * (менеджер, наблюдатели) are only a fallback when the entity has no such
 * binding — otherwise «своего отдела» leaks via people on the card.
 */
export async function collectRecordDepartmentIds(
  entity: Entity,
  record: EntityRecord,
  departmentsEntity: Entity,
  entities: readonly Entity[],
  depth = 0,
  visited = new Set<string>(),
  scope?: { valueContext?: EntityValueContext; resolveMissing?: boolean },
): Promise<string[]> {
  const key = `${entity.id}:${record.id}`;
  if (depth > 3 || visited.has(key)) return [];
  visited.add(key);

  if (entity.id === departmentsEntity.id) return [record.id];

  const found = new Set<string>();
  const usersEntity = getSystemUsersEntity(entities);

  if (entity.id === SYSTEM_USERS_ENTITY_ID && usersEntity) {
    for (const id of collectUserDepartmentIds(
      record,
      usersEntity,
      departmentsEntity,
      entities,
    )) {
      found.add(id);
    }
    return [...found];
  }

  // Commercial group / similar hops: only direct «Отдел», never head Users.
  if (entityNameMatches(entity, DEPARTMENT_HOP_ENTITY_KEYS)) {
    for (const field of getDepartmentLinkFields(entity, departmentsEntity.id)) {
      for (const id of parseEntityRelationIds(record.values[field.id])) {
        if (id) found.add(id);
      }
    }
    return [...found];
  }

  const explicitOnly = entityHasExplicitDepartmentBinding(
    entity,
    departmentsEntity.id,
    entities,
  );

  for (const field of getDepartmentLinkFields(entity, departmentsEntity.id)) {
    for (const id of parseEntityRelationIds(record.values[field.id])) {
      if (id) found.add(id);
    }
  }

  await addLookupDepartmentIds(
    entity,
    record,
    departmentsEntity,
    entities,
    found,
    scope,
  );

  for (const field of entity.fields) {
    const targetId = getEntityRelationTargetId(field);
    if (!targetId || targetId === departmentsEntity.id) continue;
    if (targetId === SYSTEM_USERS_ENTITY_ID) continue;
    if (field.type !== "belonging" && field.type !== "relation") continue;
    const target = entityById(entities, targetId);
    if (!target) continue;
    const hopNamed = entityNameMatches(target, DEPARTMENT_HOP_ENTITY_KEYS);
    // Skip wide multi-relations unless they are a known dept hop (comm. group).
    if (field.type === "relation" && field.relationMultiple && !hopNamed) {
      continue;
    }
    if (explicitOnly && !hopNamed) continue;
    if (
      !hopNamed &&
      !entityCanLinkToDepartments(
        target,
        departmentsEntity.id,
        entities,
        0,
        new Set([entity.id]),
      )
    ) {
      continue;
    }
    for (const relatedId of parseEntityRelationIds(record.values[field.id])) {
      const related = await readLinkedRecord(
        target,
        relatedId,
        scope?.resolveMissing !== false,
      );
      if (!related) continue;
      for (const id of await collectRecordDepartmentIds(
        target,
        related,
        departmentsEntity,
        entities,
        depth + 1,
        visited,
        scope,
      )) {
        found.add(id);
      }
    }
  }

  // Fallback: departments of the responsible user when there is no structural
  // «Отдел» / «Коммерческая группа» binding. A department *lookup* alone
  // (e.g. empty «Отдел менеджера» via «Лид») must not block this — otherwise
  // the manager never sees their own card under department scope.
  // Structural bindings that resolve stay authoritative; empty structural
  // bindings stay empty (orphan leads without a group remain hidden).
  const structuralBinding = entityHasStructuralDepartmentBinding(
    entity,
    departmentsEntity.id,
    entities,
  );
  if (!structuralBinding && usersEntity) {
    const responsible = getUserLinkFields(entity).filter((field) => {
      const name = getEntityFieldDisplayName(field)
        .trim()
        .toLocaleLowerCase("ru");
      return (
        name.includes("менеджер") ||
        name.includes("руководитель") ||
        name.includes("исполнител") ||
        name.includes("ответствен")
      );
    });
    for (const field of responsible) {
      for (const userId of parseEntityRelationIds(record.values[field.id])) {
        const user = await readLinkedRecord(
          usersEntity,
          userId,
          scope?.resolveMissing !== false,
        );
        if (!user) continue;
        for (const id of collectUserDepartmentIds(
          user,
          usersEntity,
          departmentsEntity,
          entities,
        )) {
          found.add(id);
        }
      }
    }
  }

  return [...found];
}

/**
 * «Своего отдела»:
 * - Entity linked to departments: visible only when record department ids
 *   intersect the viewer’s. Empty dept on a department-capable entity → hide
 *   (no «own» escape for orphan admin leads that merely list the viewer).
 * - Entity not linked to departments: hide. «Своего отдела» does not
 *   widen into «только свои».
 * - No departments catalog / empty viewer depts → hide.
 */
export async function recordMatchesDepartmentScope(
  entity: Entity,
  record: EntityRecord,
  viewerDepartmentIds: readonly string[],
  departmentsEntity: Entity | null,
  entities: readonly Entity[],
  options: {
    authUserId: string | null;
    currentUserRecordId: string | null;
    valueContext?: EntityValueContext;
    /** False after a list filter has already loaded the linked rows. */
    resolveMissing?: boolean;
  },
): Promise<boolean> {
  if (!departmentsEntity) return false;

  const capable = entityCanLinkToDepartments(
    entity,
    departmentsEntity.id,
    entities,
  );
  if (!capable) return false;

  if (viewerDepartmentIds.length === 0) return false;

  const allowed = new Set(viewerDepartmentIds);
  const linked = await collectRecordDepartmentIds(
    entity,
    record,
    departmentsEntity,
    entities,
    0,
    new Set<string>(),
    {
      valueContext: options.valueContext,
      resolveMissing: options.resolveMissing,
    },
  );

  // Orphan / unbound record on a department-capable entity — not visible
  // under department scope even if the viewer is listed on the card.
  if (linked.length === 0) return false;

  if (linked.some((id) => allowed.has(id))) {
    // In the viewer’s department: allow, including own involvement there.
    return true;
  }

  // Tagged with other departments only — do not leak via own / creator hop.
  return false;
}
