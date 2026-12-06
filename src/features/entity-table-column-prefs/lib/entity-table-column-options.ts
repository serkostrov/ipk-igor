import { canField, type Role } from "@/entities/access";
import {
  buildEntityTableDisplayColumns,
  getEntityTableFields,
  isEntityInternal,
  isEntityNameField,
  resolveEntityTableParentField,
  resolveEntityTableSubgroupField,
  type Entity,
  type EntityTableDisplayColumn,
} from "@/entities/entity";

/** Schema columns the user may toggle (respects role + hierarchy exclusions). */
export function getEntityTableColumnOptions(
  entity: Entity,
  role: Role | null,
): EntityTableDisplayColumn[] {
  const parentField = resolveEntityTableParentField(entity);
  const subgroupField = resolveEntityTableSubgroupField(entity);
  const fields = getEntityTableFields(entity.fields, {
    preferArrayOrder: isEntityInternal(entity),
  }).filter((field) => canField(role, entity.id, field.id, "view"));
  const tableFields = parentField
    ? fields.filter(
        (field) =>
          field.id !== parentField.id && field.id !== subgroupField?.id,
      )
    : fields;
  return buildEntityTableDisplayColumns(tableFields);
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
