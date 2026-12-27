import {
  SYSTEM_USERS_ENTITY_ID,
  getEntityDisplayName,
  getEntityFieldDisplayName,
  resolveEntityFieldSource,
  resolveEntityListFieldOptions,
  type Entity,
  type EntityCondition,
  type EntityField,
  type EntityFieldType,
  type EntityTab,
  type EntityTabKind,
} from "@/entities/entity";
import {
  flattenMenuEntriesToItems,
  isEntityLinkedMenuItem,
  isSystemMenuItem,
  type MenuEntry,
} from "@/entities/menu";
import { normalizeRole } from "./parse-roles-config";
import {
  ROLE_ADMIN_ID,
  normalizeEntityAccess,
  type EntityAccess,
  type FieldAccess,
  type Role,
} from "../model/types";

export const ROLES_BUNDLE_KIND = "ipk-roles-bundle" as const;
export const ROLES_BUNDLE_VERSION = 1 as const;

export type RolesBundleFieldMeta = {
  name: string;
  type: EntityFieldType;
  listOptions?: Record<string, { name: string }>;
};

export type RolesBundleTabMeta = {
  name: string;
  kind: EntityTabKind;
};

export type RolesBundleEntityMeta = {
  name: string;
  systemKey?: string;
  fields: Record<string, RolesBundleFieldMeta>;
  tabs: Record<string, RolesBundleTabMeta>;
};

export type RolesBundleMenuItemMeta = {
  label: string;
  isEntityLinked?: boolean;
};

export type RolesBundleMeta = {
  entities: Record<string, RolesBundleEntityMeta>;
  menuItems: Record<string, RolesBundleMenuItemMeta>;
  roles: Record<string, { name: string }>;
};

export type RolesExportBundle = {
  kind: typeof ROLES_BUNDLE_KIND;
  version: typeof ROLES_BUNDLE_VERSION;
  exportedAt: string;
  meta: RolesBundleMeta;
  roles: Role[];
};

export type RolesImportSyncMode = "merge" | "replace";

export type RolesImportIssueSeverity = "error" | "warning";

export type RolesImportIssue = {
  severity: RolesImportIssueSeverity;
  scope: string;
  message: string;
};

export type RolesImportDiffKind = "create" | "update" | "unchanged";

export type RoleImportItemPlan = {
  sourceRoleId: string;
  targetRoleId: string;
  roleName: string;
  kind: RolesImportDiffKind;
  remappedByNameCount: number;
  issues: RolesImportIssue[];
  hasErrors: boolean;
  changedAreas: string[];
  role: Role;
};

export type RemovedRolePreview = {
  id: string;
  name: string;
};

export type RolesImportPlan = {
  bundle: RolesExportBundle;
  roles: RoleImportItemPlan[];
  /** Existing non-system roles absent from the bundle (removed only in `replace` mode). */
  removedRoles: RemovedRolePreview[];
  totalErrors: number;
  totalWarnings: number;
  totalRemappedByName: number;
};

export type ParseRolesBundleResult =
  { ok: true; bundle: RolesExportBundle } | { ok: false; error: string };

function normalizeLabel(value: string | undefined | null): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

function canonicalizeForCompare(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForCompare);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const sorted: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      sorted[k] = canonicalizeForCompare(v);
    }
    return sorted;
  }
  return value;
}

function canonicalEqual(a: unknown, b: unknown): boolean {
  return (
    JSON.stringify(canonicalizeForCompare(a)) ===
    JSON.stringify(canonicalizeForCompare(b))
  );
}

function buildEntityMeta(
  entity: Entity,
  entities: readonly Entity[],
): RolesBundleEntityMeta {
  const fields: Record<string, RolesBundleFieldMeta> = {};
  for (const field of entity.fields) {
    const fieldMeta: RolesBundleFieldMeta = {
      name: getEntityFieldDisplayName(field),
      type: field.type,
    };
    const resolvedListField =
      field.type === "list"
        ? field
        : field.type === "lookup"
          ? (() => {
              const source = resolveEntityFieldSource(entity, field, entities);
              return source?.field.type === "list" ? source.field : null;
            })()
          : null;
    if (resolvedListField) {
      const options = resolveEntityListFieldOptions(
        resolvedListField,
        entities,
      );
      if (options.length > 0) {
        const listOptions: Record<string, { name: string }> = {};
        for (const opt of options) {
          listOptions[opt.id] = { name: opt.name };
        }
        fieldMeta.listOptions = listOptions;
      }
    }
    fields[field.id] = fieldMeta;
  }

  const tabs: Record<string, RolesBundleTabMeta> = {};
  for (const tab of entity.tabs) {
    tabs[tab.id] = { name: tab.name, kind: tab.kind };
  }

  return {
    name: getEntityDisplayName(entity),
    ...(entity.systemKey ? { systemKey: entity.systemKey } : {}),
    fields,
    tabs,
  };
}

function collectReferencedMeta(input: {
  roles: readonly Role[];
  allRoles: readonly Role[];
  entities: readonly Entity[];
  menuEntries: readonly MenuEntry[];
}): RolesBundleMeta {
  const entityIds = new Set<string>([SYSTEM_USERS_ENTITY_ID]);
  const menuIds = new Set<string>();
  const roleIds = new Set<string>();

  const inspectConditions = (
    conditions: readonly EntityCondition[] | undefined,
  ) => {
    for (const cond of conditions ?? []) {
      if (
        (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") &&
        cond.values
      ) {
        for (const rid of cond.values) {
          if (rid.trim()) roleIds.add(rid.trim());
        }
      }
    }
  };

  for (const role of input.roles) {
    roleIds.add(role.id);
    if (Array.isArray(role.permissions.menuItemIds)) {
      for (const itemId of role.permissions.menuItemIds) {
        menuIds.add(itemId);
        if (isEntityLinkedMenuItem(itemId)) {
          entityIds.add(itemId);
        }
      }
    }
    if (Array.isArray(role.permissions.entities)) {
      for (const access of role.permissions.entities) {
        entityIds.add(access.entityId);
        inspectConditions(access.scopeFilter);
      }
    }
    if (role.permissions.automationTasksScopeEntityId) {
      entityIds.add(role.permissions.automationTasksScopeEntityId);
    }
    inspectConditions(role.permissions.automationTasksScopeFilter);
  }

  const entitiesMeta: Record<string, RolesBundleEntityMeta> = {};
  for (const entity of input.entities) {
    if (!entityIds.has(entity.id)) continue;
    entitiesMeta[entity.id] = buildEntityMeta(entity, input.entities);
  }

  const flatMenuItems = flattenMenuEntriesToItems([...input.menuEntries]);
  const menuMeta: Record<string, RolesBundleMenuItemMeta> = {};
  for (const item of flatMenuItems) {
    if (!menuIds.has(item.id)) continue;
    menuMeta[item.id] = {
      label: item.label,
      ...(isEntityLinkedMenuItem(item.id) ? { isEntityLinked: true } : {}),
    };
  }

  const rolesMeta: Record<string, { name: string }> = {};
  for (const role of input.allRoles) {
    if (!roleIds.has(role.id)) continue;
    rolesMeta[role.id] = { name: role.name };
  }

  return {
    entities: entitiesMeta,
    menuItems: menuMeta,
    roles: rolesMeta,
  };
}

/** Build a portable JSON export bundle for the selected roles (structure/permissions only). */
export function exportRolesBundle(input: {
  roles: readonly Role[];
  roleIds: readonly string[];
  entities: readonly Entity[];
  menuEntries: readonly MenuEntry[];
}): RolesExportBundle {
  const selectedIds = new Set(input.roleIds);
  const selected = input.roles
    .filter((role) => selectedIds.has(role.id))
    .map((role) => structuredClone(normalizeRole(role)));

  const meta = collectReferencedMeta({
    roles: selected,
    allRoles: input.roles,
    entities: input.entities,
    menuEntries: input.menuEntries,
  });

  return {
    kind: ROLES_BUNDLE_KIND,
    version: ROLES_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    meta,
    roles: selected,
  };
}

function normalizeMeta(raw: unknown): RolesBundleMeta {
  const empty: RolesBundleMeta = { entities: {}, menuItems: {}, roles: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const entities =
    obj.entities &&
    typeof obj.entities === "object" &&
    !Array.isArray(obj.entities)
      ? (obj.entities as RolesBundleMeta["entities"])
      : {};
  const menuItems =
    obj.menuItems &&
    typeof obj.menuItems === "object" &&
    !Array.isArray(obj.menuItems)
      ? (obj.menuItems as RolesBundleMeta["menuItems"])
      : {};
  const roles =
    obj.roles && typeof obj.roles === "object" && !Array.isArray(obj.roles)
      ? (obj.roles as RolesBundleMeta["roles"])
      : {};
  return { entities, menuItems, roles };
}

/** Parse and validate a JSON string into a normalized RolesExportBundle. */
export function parseRolesBundle(rawJson: string): ParseRolesBundleResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "Файл или текст JSON пустой." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Некорректный JSON — проверьте формат файла." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Ожидался JSON-объект экспорта ролей." };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== ROLES_BUNDLE_KIND) {
    return {
      ok: false,
      error: `Неизвестный формат файла (ожидался kind = "${ROLES_BUNDLE_KIND}").`,
    };
  }
  if (obj.version !== ROLES_BUNDLE_VERSION) {
    return {
      ok: false,
      error: `Неподдерживаемая версия формата: ${String(obj.version)} (поддерживается v${ROLES_BUNDLE_VERSION}).`,
    };
  }

  if (!Array.isArray(obj.roles)) {
    return { ok: false, error: "В файле отсутствует список ролей." };
  }

  const roles: Role[] = [];
  const seenIds = new Set<string>();
  for (const item of obj.roles) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    const name = typeof raw.name === "string" ? raw.name : "";
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    roles.push(
      normalizeRole({
        id,
        name,
        description: typeof raw.description === "string" ? raw.description : "",
        isSystem: raw.isSystem === true || id === ROLE_ADMIN_ID,
        permissions: raw.permissions as Role["permissions"],
      }),
    );
  }

  if (roles.length === 0) {
    return {
      ok: false,
      error: "В файле нет ни одной корректной роли.",
    };
  }

  return {
    ok: true,
    bundle: {
      kind: ROLES_BUNDLE_KIND,
      version: ROLES_BUNDLE_VERSION,
      exportedAt:
        typeof obj.exportedAt === "string" && obj.exportedAt.trim()
          ? obj.exportedAt
          : new Date().toISOString(),
      meta: normalizeMeta(obj.meta),
      roles,
    },
  };
}

type MapperContext = {
  meta: RolesBundleMeta;
  entities: readonly Entity[];
  menuItems: readonly { id: string; label: string }[];
  existingRoles: readonly Role[];
  roleIdMap: Map<string, string>;
  issues: RolesImportIssue[];
  remappedByNameCount: number;
};

function pushIssue(
  ctx: MapperContext,
  severity: RolesImportIssueSeverity,
  scope: string,
  message: string,
) {
  const duplicate = ctx.issues.some(
    (item) =>
      item.severity === severity &&
      item.scope === scope &&
      item.message === message,
  );
  if (!duplicate) {
    ctx.issues.push({ severity, scope, message });
  }
}

function entityLabelHint(ctx: MapperContext, sourceEntityId: string): string {
  const name = ctx.meta.entities[sourceEntityId]?.name;
  return name ? `«${name}» (${sourceEntityId})` : sourceEntityId;
}

function fieldLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.name;
  return name ? `«${name}» (${sourceFieldId})` : sourceFieldId;
}

function tabLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceTabId: string,
): string {
  const name = ctx.meta.entities[sourceEntityId]?.tabs?.[sourceTabId]?.name;
  return name ? `«${name}» (${sourceTabId})` : sourceTabId;
}

function optionLabelHint(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
  sourceOptionId: string,
): string {
  const name =
    ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.listOptions?.[
      sourceOptionId
    ]?.name;
  return name ? `«${name}» (${sourceOptionId})` : sourceOptionId;
}

function resolveEntity(
  ctx: MapperContext,
  sourceEntityId: string,
): Entity | null {
  const id = sourceEntityId.trim();
  if (!id) return null;

  const byId = ctx.entities.find((item) => item.id === id);
  if (byId) return byId;

  const meta = ctx.meta.entities[id];
  if (meta?.systemKey) {
    const bySystemKey = ctx.entities.find(
      (item) => item.systemKey === meta.systemKey,
    );
    if (bySystemKey) {
      ctx.remappedByNameCount += 1;
      return bySystemKey;
    }
  }

  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const matches = ctx.entities.filter(
      (item) => normalizeLabel(getEntityDisplayName(item)) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return matches[0]!;
    }
  }

  return null;
}

function resolveField(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  sourceFieldId: string,
): EntityField | null {
  const id = sourceFieldId.trim();
  if (!id || !targetEntity) return null;

  const byId = targetEntity.fields.find((item) => item.id === id);
  if (byId) return byId;

  const meta = ctx.meta.entities[sourceEntityId]?.fields?.[id];
  if (meta?.name) {
    const targetName = normalizeLabel(meta.name);
    const sameType = targetEntity.fields.filter(
      (item) =>
        item.type === meta.type &&
        normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
    );
    if (sameType.length === 1) {
      ctx.remappedByNameCount += 1;
      return sameType[0]!;
    }
    const byName = targetEntity.fields.filter(
      (item) => normalizeLabel(getEntityFieldDisplayName(item)) === targetName,
    );
    if (byName.length === 1) {
      ctx.remappedByNameCount += 1;
      return byName[0]!;
    }
  }

  return null;
}

function resolveTab(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  sourceTabId: string,
): EntityTab | null {
  const id = sourceTabId.trim();
  if (!id || !targetEntity) return null;

  const byId = targetEntity.tabs.find((item) => item.id === id);
  if (byId) return byId;

  const metaTab = ctx.meta.entities[sourceEntityId]?.tabs?.[id];
  if (metaTab?.name) {
    const targetName = normalizeLabel(metaTab.name);
    const sameKind = targetEntity.tabs.filter(
      (item) =>
        item.kind === metaTab.kind && normalizeLabel(item.name) === targetName,
    );
    if (sameKind.length === 1) {
      ctx.remappedByNameCount += 1;
      return sameKind[0]!;
    }
    const byName = targetEntity.tabs.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (byName.length === 1) {
      ctx.remappedByNameCount += 1;
      return byName[0]!;
    }
  }

  return null;
}

function resolveListOption(
  ctx: MapperContext,
  sourceEntityId: string,
  sourceFieldId: string,
  targetListField: EntityField,
  sourceOptionId: string,
): { id: string; found: boolean } {
  const id = sourceOptionId.trim();
  if (!id) return { id, found: false };

  const options = resolveEntityListFieldOptions(targetListField, ctx.entities);
  const byId = options.find((item) => item.id === id);
  if (byId) return { id: byId.id, found: true };

  const metaOption =
    ctx.meta.entities[sourceEntityId]?.fields?.[sourceFieldId]?.listOptions?.[
      id
    ];
  if (metaOption?.name) {
    const targetName = normalizeLabel(metaOption.name);
    const matches = options.filter(
      (item) => normalizeLabel(item.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true };
    }
  }

  return { id, found: false };
}

function resolveRoleRef(
  ctx: MapperContext,
  sourceRoleId: string,
): { id: string; found: boolean } {
  const id = sourceRoleId.trim();
  if (!id) return { id, found: false };

  const fromBundle = ctx.roleIdMap.get(id);
  if (fromBundle) return { id: fromBundle, found: true };

  const byId = ctx.existingRoles.find((r) => r.id === id);
  if (byId) return { id: byId.id, found: true };

  const metaRole = ctx.meta.roles[id];
  if (metaRole?.name) {
    const targetName = normalizeLabel(metaRole.name);
    const matches = ctx.existingRoles.filter(
      (r) => normalizeLabel(r.name) === targetName,
    );
    if (matches.length === 1) {
      ctx.remappedByNameCount += 1;
      return { id: matches[0]!.id, found: true };
    }
  }

  return { id, found: false };
}

function remapConditions(
  ctx: MapperContext,
  sourceEntityId: string,
  targetEntity: Entity | null,
  conditions: readonly EntityCondition[] | undefined,
  scope: string,
): EntityCondition[] | undefined {
  if (!conditions) return undefined;
  const usersEntity =
    ctx.entities.find((item) => item.id === SYSTEM_USERS_ENTITY_ID) ?? null;

  return conditions.map((cond) => {
    const field = resolveField(ctx, sourceEntityId, targetEntity, cond.fieldId);
    if (!field && targetEntity) {
      pushIssue(
        ctx,
        "warning",
        scope,
        `Поле фильтра ${fieldLabelHint(ctx, sourceEntityId, cond.fieldId)} не найдено в сущности «${getEntityDisplayName(targetEntity)}».`,
      );
    }

    const next: EntityCondition = {
      ...cond,
      fieldId: field?.id ?? cond.fieldId,
    };

    if (
      (cond.operator === "equalsCurrentUserField" ||
        cond.operator === "notEqualsCurrentUserField") &&
      cond.value
    ) {
      const userField = resolveField(
        ctx,
        SYSTEM_USERS_ENTITY_ID,
        usersEntity,
        cond.value,
      );
      if (!userField && usersEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Поле пользователя ${fieldLabelHint(ctx, SYSTEM_USERS_ENTITY_ID, cond.value)} не найдено.`,
        );
      }
      next.value = userField?.id ?? cond.value;
    } else if (cond.operator === "equalsRecordField" && cond.value) {
      const otherField = resolveField(
        ctx,
        sourceEntityId,
        targetEntity,
        cond.value,
      );
      if (!otherField && targetEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Поле сравнения ${fieldLabelHint(ctx, sourceEntityId, cond.value)} не найдено.`,
        );
      }
      next.value = otherField?.id ?? cond.value;
    } else if (
      (cond.operator === "userRoleIn" || cond.operator === "userRoleNotIn") &&
      cond.values
    ) {
      next.values = cond.values.map((rid) => {
        const res = resolveRoleRef(ctx, rid);
        if (!res.found) {
          const hint = ctx.meta.roles[rid]?.name;
          pushIssue(
            ctx,
            "warning",
            scope,
            `Роль ${hint ? `«${hint}» (${rid})` : rid} в фильтре не найдена на целевом стенде.`,
          );
        }
        return res.id;
      });
    } else if (
      (cond.operator === "in" || cond.operator === "notIn") &&
      cond.values &&
      cond.values.length > 0 &&
      field &&
      targetEntity
    ) {
      const sourceField =
        resolveEntityFieldSource(targetEntity, field, ctx.entities)?.field ??
        field;
      if (sourceField.type === "list") {
        next.values = cond.values.map((optId) => {
          const res = resolveListOption(
            ctx,
            sourceEntityId,
            cond.fieldId,
            sourceField,
            optId,
          );
          if (!res.found) {
            pushIssue(
              ctx,
              "warning",
              scope,
              `Вариант списка ${optionLabelHint(ctx, sourceEntityId, cond.fieldId, optId)} не найден в поле «${getEntityFieldDisplayName(field)}».`,
            );
          }
          return res.id;
        });
      } else if (
        sourceField.type === "relation" ||
        sourceField.type === "belonging" ||
        sourceField.type === "relationGroups"
      ) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Фильтр по полю «${getEntityFieldDisplayName(field)}» использует конкретные ID записей (${cond.values.length}) — проверьте их на целевом стенде.`,
        );
      }
    }

    return next;
  });
}

function remapMenuItemIds(
  ctx: MapperContext,
  menuItemIds: string[] | "*",
  scope: string,
): string[] | "*" {
  if (menuItemIds === "*") return "*";
  const result: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    result.push(id);
  };

  for (const srcId of menuItemIds) {
    if (isSystemMenuItem(srcId)) {
      pushUnique(srcId);
      continue;
    }

    if (isEntityLinkedMenuItem(srcId)) {
      const entity = resolveEntity(ctx, srcId);
      if (!entity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Пункт меню сущности ${entityLabelHint(ctx, srcId)} не найден на целевом стенде.`,
        );
        pushUnique(srcId);
      } else {
        pushUnique(entity.id);
      }
      continue;
    }

    const byId = ctx.menuItems.find((item) => item.id === srcId);
    if (byId) {
      pushUnique(byId.id);
      continue;
    }

    const metaItem = ctx.meta.menuItems[srcId];
    if (metaItem?.label) {
      const targetLabel = normalizeLabel(metaItem.label);
      const matches = ctx.menuItems.filter(
        (item) => normalizeLabel(item.label) === targetLabel,
      );
      if (matches.length === 1) {
        ctx.remappedByNameCount += 1;
        pushUnique(matches[0]!.id);
        continue;
      }
    }

    pushIssue(
      ctx,
      "warning",
      scope,
      `Пункт меню ${metaItem?.label ? `«${metaItem.label}» (${srcId})` : srcId} не найден на целевом стенде.`,
    );
    pushUnique(srcId);
  }

  return result;
}

function remapEntityAccess(
  ctx: MapperContext,
  access: EntityAccess,
  roleScope: string,
): EntityAccess {
  const targetEntity = resolveEntity(ctx, access.entityId);
  const entLabel = targetEntity
    ? getEntityDisplayName(targetEntity)
    : entityLabelHint(ctx, access.entityId);
  const scope = `${roleScope} → ${entLabel}`;

  if (!targetEntity) {
    pushIssue(
      ctx,
      "warning",
      roleScope,
      `Сущность ${entityLabelHint(ctx, access.entityId)} в матрице прав не найдена на целевом стенде.`,
    );
  }

  let fields: Record<string, FieldAccess> | "*" = "*";
  if (access.fields !== "*") {
    const mappedFields: Record<string, FieldAccess> = {};
    for (const [srcFieldId, perm] of Object.entries(access.fields)) {
      const targetField = resolveField(
        ctx,
        access.entityId,
        targetEntity,
        srcFieldId,
      );
      if (!targetField && targetEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Поле ${fieldLabelHint(ctx, access.entityId, srcFieldId)} не найдено в сущности «${getEntityDisplayName(targetEntity)}».`,
        );
      }
      mappedFields[targetField?.id ?? srcFieldId] = {
        view: perm.view === true,
        edit: perm.edit === true,
      };
    }
    fields = mappedFields;
  }

  let tabs: Record<string, FieldAccess> | "*" | undefined = access.tabs;
  if (access.tabs && access.tabs !== "*") {
    const mappedTabs: Record<string, FieldAccess> = {};
    for (const [srcTabId, perm] of Object.entries(access.tabs)) {
      const targetTab = resolveTab(
        ctx,
        access.entityId,
        targetEntity,
        srcTabId,
      );
      if (!targetTab && targetEntity) {
        pushIssue(
          ctx,
          "warning",
          scope,
          `Вкладка ${tabLabelHint(ctx, access.entityId, srcTabId)} не найдена в сущности «${getEntityDisplayName(targetEntity)}».`,
        );
      }
      mappedTabs[targetTab?.id ?? srcTabId] = {
        view: perm.view === true,
        edit: perm.edit === true,
      };
    }
    tabs = mappedTabs;
  }

  const ownFieldIds = access.ownFieldIds?.map((srcFieldId) => {
    const targetField = resolveField(
      ctx,
      access.entityId,
      targetEntity,
      srcFieldId,
    );
    return targetField?.id ?? srcFieldId;
  });

  const scopeFilter =
    access.scope === "filter"
      ? remapConditions(
          ctx,
          access.entityId,
          targetEntity,
          access.scopeFilter,
          scope,
        )
      : undefined;

  return normalizeEntityAccess({
    entityId: targetEntity?.id ?? access.entityId,
    create: access.create,
    read: access.read,
    update: access.update,
    delete: access.delete,
    scope: access.scope,
    ...(ownFieldIds ? { ownFieldIds } : {}),
    ...(scopeFilter ? { scopeFilter } : {}),
    fields,
    ...(tabs !== undefined ? { tabs } : {}),
  });
}

function summarizeRoleChanges(existing: Role | null, mapped: Role): string[] {
  if (!existing) return ["новая роль"];
  const areas: string[] = [];
  if (
    existing.name !== mapped.name ||
    existing.description !== mapped.description
  ) {
    areas.push("название/описание");
  }
  if (
    !canonicalEqual(
      existing.permissions.menuItemIds,
      mapped.permissions.menuItemIds,
    ) ||
    existing.permissions.menuFlat !== mapped.permissions.menuFlat
  ) {
    areas.push("меню");
  }
  if (
    !canonicalEqual(
      existing.permissions.settingsTabs,
      mapped.permissions.settingsTabs,
    )
  ) {
    areas.push("вкладки настроек");
  }
  if (
    existing.permissions.canInviteUsers !== mapped.permissions.canInviteUsers ||
    existing.permissions.canExportUsers !== mapped.permissions.canExportUsers ||
    existing.permissions.canAccessHistory !==
      mapped.permissions.canAccessHistory ||
    existing.permissions.canAccessNotifications !==
      mapped.permissions.canAccessNotifications ||
    existing.permissions.canAccessMessenger !==
      mapped.permissions.canAccessMessenger ||
    existing.permissions.canAccessMail !== mapped.permissions.canAccessMail ||
    existing.permissions.canAccessNewsFeed !==
      mapped.permissions.canAccessNewsFeed ||
    existing.permissions.canCreateNewsPosts !==
      mapped.permissions.canCreateNewsPosts ||
    existing.permissions.ddsLevel !== mapped.permissions.ddsLevel ||
    !canonicalEqual(
      existing.permissions.legalEntityIds,
      mapped.permissions.legalEntityIds,
    )
  ) {
    areas.push("общие права");
  }
  if (
    existing.permissions.canAccessAutomationTasks !==
      mapped.permissions.canAccessAutomationTasks ||
    existing.permissions.canDeleteAutomationTasks !==
      mapped.permissions.canDeleteAutomationTasks ||
    existing.permissions.automationTasksScope !==
      mapped.permissions.automationTasksScope ||
    existing.permissions.automationTasksScopeEntityId !==
      mapped.permissions.automationTasksScopeEntityId ||
    !canonicalEqual(
      existing.permissions.automationTasksScopeFilter,
      mapped.permissions.automationTasksScopeFilter,
    )
  ) {
    areas.push("задачи автоматизаций");
  }
  if (
    !canonicalEqual(existing.permissions.entities, mapped.permissions.entities)
  ) {
    if (
      Array.isArray(existing.permissions.entities) &&
      Array.isArray(mapped.permissions.entities)
    ) {
      const prevMap = new Map(
        existing.permissions.entities.map((item) => [item.entityId, item]),
      );
      let added = 0;
      let changed = 0;
      for (const next of mapped.permissions.entities) {
        const prev = prevMap.get(next.entityId);
        if (!prev) added += 1;
        else if (!canonicalEqual(prev, next)) changed += 1;
      }
      const nextIds = new Set(
        mapped.permissions.entities.map((item) => item.entityId),
      );
      let removed = 0;
      for (const prev of existing.permissions.entities) {
        if (!nextIds.has(prev.entityId)) removed += 1;
      }
      const parts: string[] = [];
      if (added > 0) parts.push(`+${added}`);
      if (changed > 0) parts.push(`~${changed}`);
      if (removed > 0) parts.push(`−${removed}`);
      areas.push(
        parts.length > 0 ? `сущности (${parts.join(" / ")})` : "сущности",
      );
    } else {
      areas.push("права сущностей");
    }
  }
  return areas;
}

/**
 * Plan importing a parsed roles bundle into the current stand:
 * matches roles (ID first, then name fallback), remaps entity/field/tab/option/menu/role
 * references, validates links, and computes an exact diff.
 */
export function planRolesImport(input: {
  bundle: RolesExportBundle;
  existingRoles: readonly Role[];
  entities: readonly Entity[];
  menuEntries: readonly MenuEntry[];
  includedSourceRoleIds?: ReadonlySet<string>;
}): RolesImportPlan {
  const {
    bundle,
    existingRoles,
    entities,
    menuEntries,
    includedSourceRoleIds,
  } = input;

  const flatMenuItems = flattenMenuEntriesToItems([...menuEntries]).map(
    (item) => ({ id: item.id, label: item.label }),
  );

  // Pass 1: match source roles to existing target roles without collisions.
  const matchedExistingBySource = new Map<string, Role | null>();
  const targetIdBySource = new Map<string, string>();
  const usedExistingRoleIds = new Set<string>();
  const roleIdMap = new Map<string, string>();

  for (const srcRole of bundle.roles) {
    const exact =
      existingRoles.find(
        (item) => !usedExistingRoleIds.has(item.id) && item.id === srcRole.id,
      ) ?? null;
    if (exact) {
      usedExistingRoleIds.add(exact.id);
      matchedExistingBySource.set(srcRole.id, exact);
    }
  }

  for (const srcRole of bundle.roles) {
    let existing = matchedExistingBySource.get(srcRole.id) ?? null;
    if (!existing && srcRole.id !== ROLE_ADMIN_ID) {
      const targetName = normalizeLabel(srcRole.name);
      const candidates = existingRoles.filter(
        (item) =>
          !usedExistingRoleIds.has(item.id) &&
          normalizeLabel(item.name) === targetName,
      );
      if (candidates.length === 1) {
        existing = candidates[0]!;
        usedExistingRoleIds.add(existing.id);
      }
    }

    matchedExistingBySource.set(srcRole.id, existing);
    const targetId =
      srcRole.id === ROLE_ADMIN_ID
        ? ROLE_ADMIN_ID
        : existing
          ? existing.id
          : existingRoles.some((item) => item.id === srcRole.id)
            ? `role-${crypto.randomUUID()}`
            : srcRole.id;
    targetIdBySource.set(srcRole.id, targetId);

    if (!includedSourceRoleIds || includedSourceRoleIds.has(srcRole.id)) {
      roleIdMap.set(srcRole.id, targetId);
    }
  }

  // Pass 2: remap permissions & compute diff per role.
  const rolePlans: RoleImportItemPlan[] = [];
  for (const srcRole of bundle.roles) {
    const ctx: MapperContext = {
      meta: bundle.meta,
      entities,
      menuItems: flatMenuItems,
      existingRoles,
      roleIdMap,
      issues: [],
      remappedByNameCount: 0,
    };

    const existing = matchedExistingBySource.get(srcRole.id) ?? null;
    const targetId = targetIdBySource.get(srcRole.id) ?? srcRole.id;
    const roleScope = `Роль «${srcRole.name}»`;

    const menuItemIds = remapMenuItemIds(
      ctx,
      srcRole.permissions.menuItemIds,
      roleScope,
    );

    let mappedEntities: EntityAccess[] | "*" = "*";
    if (srcRole.permissions.entities !== "*") {
      const seenEntityIds = new Set<string>();
      const list: EntityAccess[] = [];
      for (const access of srcRole.permissions.entities) {
        const mapped = remapEntityAccess(ctx, access, roleScope);
        if (seenEntityIds.has(mapped.entityId)) continue;
        seenEntityIds.add(mapped.entityId);
        list.push(mapped);
      }
      mappedEntities = list;
    }

    let automationTasksScopeEntityId =
      srcRole.permissions.automationTasksScopeEntityId;
    let automationTasksScopeFilter =
      srcRole.permissions.automationTasksScopeFilter;
    if (
      srcRole.permissions.automationTasksScope === "filter" &&
      automationTasksScopeEntityId
    ) {
      const scopeEntity = resolveEntity(ctx, automationTasksScopeEntityId);
      if (!scopeEntity) {
        pushIssue(
          ctx,
          "warning",
          roleScope,
          `Сущность ${entityLabelHint(ctx, automationTasksScopeEntityId)} для фильтра задач автоматизаций не найдена.`,
        );
      }
      automationTasksScopeFilter = remapConditions(
        ctx,
        automationTasksScopeEntityId,
        scopeEntity,
        srcRole.permissions.automationTasksScopeFilter,
        `${roleScope} → фильтр задач`,
      );
      automationTasksScopeEntityId =
        scopeEntity?.id ?? automationTasksScopeEntityId;
    }

    if (srcRole.permissions.legalEntityIds.length > 0) {
      pushIssue(
        ctx,
        "warning",
        roleScope,
        `Указано ограничение по юрлицам (${srcRole.permissions.legalEntityIds.length} ID) — проверьте, что ID записей юрлиц совпадают на целевом стенде.`,
      );
    }

    const mappedRole = normalizeRole({
      id: targetId,
      name: srcRole.name,
      description: srcRole.description,
      isSystem: targetId === ROLE_ADMIN_ID ? true : srcRole.isSystem,
      permissions: {
        ...structuredClone(srcRole.permissions),
        menuItemIds,
        entities: mappedEntities,
        ...(automationTasksScopeEntityId
          ? { automationTasksScopeEntityId }
          : {}),
        ...(automationTasksScopeFilter ? { automationTasksScopeFilter } : {}),
      },
    });

    const normalizedExisting = existing ? normalizeRole(existing) : null;
    const kind: RolesImportDiffKind = !normalizedExisting
      ? "create"
      : canonicalEqual(normalizedExisting, mappedRole)
        ? "unchanged"
        : "update";

    rolePlans.push({
      sourceRoleId: srcRole.id,
      targetRoleId: targetId,
      roleName: mappedRole.name,
      kind,
      remappedByNameCount: ctx.remappedByNameCount,
      issues: ctx.issues,
      hasErrors: ctx.issues.some((i) => i.severity === "error"),
      changedAreas: summarizeRoleChanges(normalizedExisting, mappedRole),
      role: mappedRole,
    });
  }

  const removedRoles: RemovedRolePreview[] = existingRoles
    .filter(
      (role) =>
        !usedExistingRoleIds.has(role.id) &&
        role.id !== ROLE_ADMIN_ID &&
        !role.isSystem,
    )
    .map((role) => ({ id: role.id, name: role.name }));

  let totalErrors = 0;
  let totalWarnings = 0;
  let totalRemappedByName = 0;
  for (const plan of rolePlans) {
    for (const issue of plan.issues) {
      if (issue.severity === "error") totalErrors += 1;
      else totalWarnings += 1;
    }
    totalRemappedByName += plan.remappedByNameCount;
  }

  return {
    bundle,
    roles: rolePlans,
    removedRoles,
    totalErrors,
    totalWarnings,
    totalRemappedByName,
  };
}
