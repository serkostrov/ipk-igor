import {
  getEntityRelationTargetId,
  parseEntityRelationIds,
  parseEntityRelationGroups,
  collectRelationGroupsLeafIds,
  collectRelationGroupsIdsAtDepth,
} from "./field";
import {
  getRecordFieldIds,
  resolveEntityLookupTarget,
  type EntityValueContext,
} from "./field-value";
import type { Entity, EntityField, EntityRecord } from "./types";

/**
 * Distinct list/relation ids present on host records for a browse filter field.
 * Uses the host field (including lookups) so option lists match filter matching.
 */
export function collectDistinctBrowseFilterValueIds(
  ctx: EntityValueContext,
  entity: Entity,
  field: EntityField,
  scopeRecords: readonly EntityRecord[],
): Set<string> {
  const ids = new Set<string>();
  for (const record of scopeRecords) {
    for (const id of getRecordFieldIds(ctx, entity, record, field)) {
      const trimmed = id.trim();
      if (trimmed) ids.add(trimmed);
    }
  }
  return ids;
}

const BROWSE_FACET_FIELD_TYPES = new Set([
  "list",
  "relation",
  "belonging",
  "relationGroups",
  "lookup",
]);

/**
 * Filter fields whose option lists come from distinct ids on the visible set.
 * The table page asks the server for these facets instead of scanning rows.
 */
export function entityBrowseFacetFieldIds(
  fields: readonly Pick<EntityField, "id" | "type">[],
): string[] {
  return fields
    .filter((field) => BROWSE_FACET_FIELD_TYPES.has(field.type))
    .map((field) => field.id);
}

/** Keep catalog options that appear on records, plus active filter values. */
export function retainBrowseFilterOptionIds<T extends { id: string }>(
  options: readonly T[],
  usedIds: ReadonlySet<string>,
  keepOptionIds: readonly string[] = [],
): T[] {
  const keep = new Set(
    keepOptionIds.map((id) => id.trim()).filter((id) => id.length > 0),
  );
  return options.filter(
    (option) => usedIds.has(option.id) || keep.has(option.id),
  );
}

function pushRelationIdsFromValue(
  field: EntityField,
  values: Record<string, string>,
  relationGroupsDepth: number | undefined,
  into: Set<string>,
) {
  if (field.type === "relation" || field.type === "belonging") {
    for (const id of parseEntityRelationIds(values[field.id])) {
      const trimmed = id.trim();
      if (trimmed) into.add(trimmed);
    }
    return;
  }
  if (field.type === "relationGroups") {
    const nodes = parseEntityRelationGroups(values[field.id]);
    const ids =
      relationGroupsDepth != null && Number.isFinite(relationGroupsDepth)
        ? collectRelationGroupsIdsAtDepth(
            nodes,
            Math.max(0, Math.floor(relationGroupsDepth)),
          )
        : collectRelationGroupsLeafIds(nodes);
    for (const id of ids) {
      const trimmed = id.trim();
      if (trimmed) into.add(trimmed);
    }
  }
}

/**
 * Bridge / via record ids that must be loaded before lookup filter options
 * can resolve (e.g. manager users before «Отдел менеджера»).
 */
export function collectBrowseFilterPrerequisiteRecordIds(
  entity: Entity,
  field: EntityField,
  scopeRecords: readonly EntityRecord[],
  entities: readonly Entity[],
): string[] {
  if (field.type !== "lookup" || !field.lookup) return [];
  const lookup = field.lookup;
  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) return [];

  const bridgeIds = new Set<string>();
  for (const record of scopeRecords) {
    pushRelationIdsFromValue(
      target.relationField,
      record.values,
      lookup.relationGroupsDepth,
      bridgeIds,
    );
  }
  if (bridgeIds.size === 0) return [];

  const viaFieldId = lookup.viaFieldId?.trim();
  if (!viaFieldId) return [...bridgeIds];

  // Via hop needs bridge records in context; callers ensure these first, then
  // a second pass can collect via ids. Still return bridge ids here.
  return [...bridgeIds];
}

/**
 * When a lookup lands on a scalar of a related catalog (department name via
 * manager), browse filters should pick related records — not free text.
 */
export function resolveBrowseFilterRelationTargetEntity(
  entity: Entity,
  field: EntityField,
  entities: readonly Entity[],
): Entity | null {
  if (field.type === "relation" || field.type === "belonging") {
    const targetId =
      field.type === "belonging" ? entity.id : getEntityRelationTargetId(field);
    return targetId
      ? (entities.find((item) => item.id === targetId) ?? null)
      : null;
  }
  if (field.type !== "lookup" || !field.lookup) return null;
  const target = resolveEntityLookupTarget(entity, field, entities);
  if (!target) return null;
  const viaFieldId = field.lookup.viaFieldId?.trim();
  if (!viaFieldId) return null;
  if (
    target.field.type === "relation" ||
    target.field.type === "belonging" ||
    target.field.type === "list" ||
    target.field.type === "relationGroups"
  ) {
    return null;
  }
  return target.entity.id !== entity.id ? target.entity : null;
}
