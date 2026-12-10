import { canField, type Role } from "@/entities/access";
import {
  buildEntityTableDisplayColumns,
  getEntityFieldDisplayName,
  isEntityInternal,
  isEntityNameField,
  resolveEntityTableParentField,
  resolveEntityTableSubgroupField,
  type Entity,
  type EntityField,
  type EntityTableDisplayColumn,
} from "@/entities/entity";

function listEligibleEntityTableFields(
  entity: Entity,
  role: Role | null,
  excludeFieldIds: ReadonlySet<string>,
): EntityField[] {
  const indexById = new Map(
    entity.fields.map((field, index) => [field.id, index]),
  );
  return entity.fields
    .filter((field) => canField(role, entity.id, field.id, "view"))
    .filter((field) => !excludeFieldIds.has(field.id))
    .slice()
    .sort((a, b) => {
      const aSchema = a.showInTable !== false;
      const bSchema = b.showInTable !== false;
      if (aSchema !== bSchema) return aSchema ? -1 : 1;
      if (aSchema && bSchema && !isEntityInternal(entity)) {
        if (a.tableOrder !== b.tableOrder) return a.tableOrder - b.tableOrder;
      }
      if (aSchema && bSchema) {
        return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
      }
      return getEntityFieldDisplayName(a).localeCompare(
        getEntityFieldDisplayName(b),
        "ru",
      );
    });
}

/**
 * Fields that may appear as table columns for this user:
 * role can view, not used as hierarchy parent/subgroup.
 * Includes fields with schema `showInTable: false` so personal prefs can enable them.
 */
export function getEntityTableEligibleFields(
  entity: Entity,
  role: Role | null,
): EntityField[] {
  const parentField = resolveEntityTableParentField(entity);
  const subgroupField = resolveEntityTableSubgroupField(entity);
  const excludeFieldIds = new Set<string>();
  if (parentField) excludeFieldIds.add(parentField.id);
  if (subgroupField) excludeFieldIds.add(subgroupField.id);
  return listEligibleEntityTableFields(entity, role, excludeFieldIds);
}

/** All toggleable columns: schema table fields first, then other entity fields. */
export function getEntityTableColumnOptions(
  entity: Entity,
  role: Role | null,
): EntityTableDisplayColumn[] {
  return buildEntityTableDisplayColumns(
    getEntityTableEligibleFields(entity, role),
  );
}

export type LinkedEntityTableColumnOptionsInput = {
  /** Relation field pointing at the host record — never a column on the tab. */
  parentLinkFieldId?: string | null;
  /**
   * Extra ids to omit (e.g. hierarchy parent/subgroup while the tab groups by them).
   * Flat / nested-entity tabs pass `null` so those fields stay available as columns.
   */
  hideFieldIds?: ReadonlySet<string> | null;
};

/**
 * Eligible columns for a linked-entity table on a parent record tab.
 * Same prefs model as the browse list, minus the parent-link field and
 * optional hierarchy columns already shown as group headers.
 */
export function getLinkedEntityTableEligibleFields(
  entity: Entity,
  role: Role | null,
  options: LinkedEntityTableColumnOptionsInput = {},
): EntityField[] {
  const excludeFieldIds = new Set<string>();
  const parentLinkFieldId = options.parentLinkFieldId ?? null;
  if (parentLinkFieldId) excludeFieldIds.add(parentLinkFieldId);
  if (options.hideFieldIds) {
    for (const id of options.hideFieldIds) excludeFieldIds.add(id);
  }
  return listEligibleEntityTableFields(entity, role, excludeFieldIds);
}

/** Toggleable columns for a linked-entity table (record tab). */
export function getLinkedEntityTableColumnOptions(
  entity: Entity,
  role: Role | null,
  options: LinkedEntityTableColumnOptionsInput = {},
): EntityTableDisplayColumn[] {
  return buildEntityTableDisplayColumns(
    getLinkedEntityTableEligibleFields(entity, role, options),
  );
}

/** Schema «В таблице» columns — visible until the user hides them. */
export function isEntityTableColumnSchemaDefault(
  column: EntityTableDisplayColumn,
): boolean {
  return column.fields.some((field) => field.showInTable !== false);
}

/**
 * Default personal hide set: every non-schema column.
 * Keeps the first-open table identical to entity settings until the user adds extras.
 */
export function getDefaultHiddenEntityTableColumnIds(
  columns: readonly EntityTableDisplayColumn[],
): string[] {
  return columns
    .filter((column) => !isEntityTableColumnSchemaDefault(column))
    .filter((column) => !isEntityTableColumnRequired(column))
    .map((column) => column.id);
}

/** Name column stays visible so the table never becomes empty of identity. */
export function isEntityTableColumnRequired(
  column: EntityTableDisplayColumn,
): boolean {
  return column.fields.some((field) => isEntityNameField(field));
}

export function filterVisibleEntityTableColumns(
  columns: readonly EntityTableDisplayColumn[],
  hiddenColumnIds: ReadonlySet<string>,
): EntityTableDisplayColumn[] {
  if (hiddenColumnIds.size === 0) return [...columns];
  const visible = columns.filter((column) => {
    if (isEntityTableColumnRequired(column)) return true;
    return !hiddenColumnIds.has(column.id);
  });
  return visible.length > 0 ? visible : [...columns];
}
