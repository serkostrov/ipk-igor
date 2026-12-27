import { toEntityStructure } from "../lib/parse-entity-config";
import { entitySchemasEqual } from "./schema-changes";
import type { Entity, EntityField, EntityRecord } from "./types";

/**
 * List option catalogs evolve in the live draft (automation stages, renames)
 * while records stay pinned to a published schema for formulas/structure.
 * Overlay live catalog/presentation onto the same field id so labels resolve
 * the same way as the table (which reads columns from the live entity).
 */
function overlayLiveListCatalog(
  versioned: EntityField,
  live: EntityField | undefined,
): EntityField {
  if (versioned.type !== "list" || !live || live.type !== "list") {
    return versioned;
  }
  return {
    ...versioned,
    listOptions: live.listOptions,
    listUseColors: live.listUseColors,
    listShowEmptyValue: live.listShowEmptyValue,
    listFixed: live.listFixed,
  };
}

/**
 * Card layout / visibility should follow the live draft for every record
 * (same as `headerFieldId` and tabs). Formulas and field types stay on the
 * published snapshot the record was created with.
 */
function overlayLiveFieldPresentation(
  versioned: EntityField,
  live: EntityField | undefined,
): EntityField {
  if (!live) return overlayLiveListCatalog(versioned, live);
  return overlayLiveListCatalog(
    {
      ...versioned,
      // `daysCount` replaces number+list; old schema snapshots still say
      // "number" while values are already `{days, kind}` JSON.
      type: live.type === "daysCount" ? "daysCount" : versioned.type,
      name: live.name,
      hint: live.hint,
      group: live.group,
      tabId: live.tabId,
      showOnRecord: live.showOnRecord,
      showOnCreate: live.showOnCreate,
      showInTable: live.showInTable,
      showInFilters: live.showInFilters,
      colSpan: live.colSpan,
      rowSpan: live.rowSpan,
      tableOrder: live.tableOrder,
      tableWidthPercent: live.tableWidthPercent,
      visibilityConditions: live.visibilityConditions,
      booleanInline: live.booleanInline,
      numberDisplay: live.numberDisplay,
      numberSignColor: live.numberSignColor,
      datetimeWithTime: live.datetimeWithTime,
      daysCount: live.daysCount ?? versioned.daysCount,
    },
    live,
  );
}

/**
 * Entity structure used for a record: fields/formulas from the published
 * schema version the record was created on.
 *
 * Presentation that should follow current settings for every record comes
 * from the live entity: tabs, time tracking, header field, field groups /
 * layout (incl. «Основное»), records, and list option catalogs.
 */
export function resolveEntityForRecord(
  liveEntity: Entity,
  _record: Pick<EntityRecord, "schemaVersion">,
  versionDefinition: Entity | null | undefined,
): Entity {
  if (!versionDefinition) return liveEntity;
  const liveFieldById = new Map(
    liveEntity.fields.map((field) => [field.id, field]),
  );
  const fields = versionDefinition.fields.map((field) =>
    overlayLiveFieldPresentation(field, liveFieldById.get(field.id)),
  );
  // Header badge field may exist only on the live draft — keep it visible.
  const headerId = liveEntity.headerFieldId?.trim() || null;
  if (headerId && !fields.some((field) => field.id === headerId)) {
    const liveHeader = liveFieldById.get(headerId);
    if (liveHeader) fields.push(liveHeader);
  }
  // New computed formula fields have no stored value of their own, so old
  // records can show them without rewriting the pinned schema snapshot.
  const presentIds = new Set(fields.map((field) => field.id));
  for (const liveField of liveEntity.fields) {
    if (presentIds.has(liveField.id)) continue;
    if (liveField.type !== "formula" || liveField.showOnRecord === false) {
      continue;
    }
    const liveIndex = liveEntity.fields.findIndex(
      (field) => field.id === liveField.id,
    );
    let insertAt = fields.length;
    for (let index = liveIndex - 1; index >= 0; index -= 1) {
      const previousId = liveEntity.fields[index]?.id;
      const previousIndex = fields.findIndex(
        (field) => field.id === previousId,
      );
      if (previousIndex >= 0) {
        insertAt = previousIndex + 1;
        break;
      }
    }
    fields.splice(insertAt, 0, liveField);
    presentIds.add(liveField.id);
  }
  return {
    ...versionDefinition,
    id: liveEntity.id,
    records: liveEntity.records,
    publishedVersion: liveEntity.publishedVersion,
    headerFieldId: liveEntity.headerFieldId,
    tabs: liveEntity.tabs,
    timeTracking: liveEntity.timeTracking,
    fieldGroups: liveEntity.fieldGroups,
    fields,
  };
}

/** True when draft structure differs from the given published snapshot. */
export function entityHasUnpublishedSchemaChanges(
  liveEntity: Entity,
  publishedDefinition: Entity | null | undefined,
) {
  if (!publishedDefinition) return false;
  return !entitySchemasEqual(
    toEntityStructure(liveEntity),
    toEntityStructure(publishedDefinition),
  );
}
