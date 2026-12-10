import {
  applyEntityFieldValue,
  getEntityFieldValueKind,
  getEntityValueContext,
  getRecordFieldIds,
  getRecordFieldIsoDate,
  getRecordFieldNumber,
  resolveRecordFieldCells,
} from "../model/field-value";
import {
  getEntityRelationTargetId,
  isEntityComputedFieldType,
  isEntityFieldManualInputEnabled,
  normalizeEntityDecimalInput,
  normalizeEntityFieldInputValue,
  parseEntityRelationIds,
  serializeEntityRelationIds,
} from "../model/field";
import {
  getEntityFieldDisplayName,
  type Entity,
  type EntityField,
  type EntityFieldAutofillFrom,
  type EntityRecord,
  type EntityRelationAutofillConfig,
  type EntityRelationAutofillMapping,
} from "../model/types";

function findField(
  entity: Pick<Entity, "fields">,
  fieldId: string,
): EntityField | null {
  return entity.fields.find((field) => field.id === fieldId) ?? null;
}

/** Normalized mappings from a relation / belonging field (empty → []). */
export function getRelationAutofillMappings(
  field: Pick<EntityField, "relationAutofill"> | null | undefined,
): EntityRelationAutofillMapping[] {
  const mappings = field?.relationAutofill?.mappings;
  if (!Array.isArray(mappings) || mappings.length === 0) return [];
  return mappings.filter(
    (item) =>
      typeof item?.sourceFieldId === "string" &&
      item.sourceFieldId.trim().length > 0 &&
      typeof item?.targetFieldId === "string" &&
      item.targetFieldId.trim().length > 0,
  );
}

export function normalizeRelationAutofillConfig(
  value: EntityRelationAutofillConfig | null | undefined,
): EntityRelationAutofillConfig | undefined {
  const mappings = getRelationAutofillMappings({
    relationAutofill: value ?? undefined,
  });
  return mappings.length > 0 ? { mappings } : undefined;
}

/** Whether the destination field can receive an autofill write. */
export function isRelationAutofillTargetField(
  field: EntityField,
  bridgeFieldId: string | null,
): boolean {
  if (bridgeFieldId && field.id === bridgeFieldId) return false;
  if (
    field.type === "file" ||
    field.type === "dependencies" ||
    field.type === "relationGroups"
  ) {
    return false;
  }
  if (isEntityComputedFieldType(field.type)) {
    // Only when a manual stand-in can be stored in `values`.
    return isEntityFieldManualInputEnabled(field);
  }
  return true;
}

/**
 * Source fields on the related entity that can be copied (incl. formula /
 * lookup / rollup — resolved at click time).
 */
export function isRelationAutofillSourceField(field: EntityField): boolean {
  return (
    field.type !== "file" &&
    field.type !== "dependencies" &&
    field.type !== "relationGroups"
  );
}

function relationTargetsCompatible(
  hostEntity: Entity,
  relatedEntity: Entity,
  source: EntityField,
  target: EntityField,
): boolean {
  const sourceTarget =
    getEntityRelationTargetId(source) ??
    (source.type === "belonging" ? relatedEntity.id : null);
  const targetTarget =
    getEntityRelationTargetId(target) ??
    (target.type === "belonging" ? hostEntity.id : null);
  return (
    sourceTarget != null &&
    targetTarget != null &&
    sourceTarget === targetTarget
  );
}

/**
 * Whether a source field on the related entity can map into a host field.
 * Matching is by value kind (number/date/relation/list/…); relations must
 * point at the same target entity.
 */
export function canMapRelationAutofillFields(
  hostEntity: Entity,
  relatedEntity: Entity,
  source: EntityField,
  target: EntityField,
  bridgeFieldId: string | null,
  entities: readonly Entity[],
): boolean {
  if (!isRelationAutofillSourceField(source)) return false;
  if (!isRelationAutofillTargetField(target, bridgeFieldId)) return false;

  const sourceKind = getEntityFieldValueKind(relatedEntity, source, entities);
  const targetKind = getEntityFieldValueKind(hostEntity, target, entities);
  if (sourceKind !== targetKind) return false;

  if (sourceKind === "relation") {
    // Stored relation/belonging on both sides → same catalog entity.
    if (
      (source.type === "relation" || source.type === "belonging") &&
      (target.type === "relation" || target.type === "belonging")
    ) {
      return relationTargetsCompatible(
        hostEntity,
        relatedEntity,
        source,
        target,
      );
    }
    // Lookup→relation / formula-as-relation: ids must fit the target catalog.
    if (target.type === "relation" || target.type === "belonging") {
      const targetTarget =
        getEntityRelationTargetId(target) ??
        (target.type === "belonging" ? hostEntity.id : null);
      if (source.type === "relation" || source.type === "belonging") {
        return relationTargetsCompatible(
          hostEntity,
          relatedEntity,
          source,
          target,
        );
      }
      // Computed relation-shaped source: require the target to have a catalog.
      return targetTarget != null;
    }
    return true;
  }

  // Lists: same kind is enough; invalid option ids are sanitized on apply.
  return true;
}

export function getRelationAutofillSourceFields(
  relatedEntity: Entity,
): EntityField[] {
  return relatedEntity.fields.filter(isRelationAutofillSourceField);
}

export function getRelationAutofillTargetFields(
  hostEntity: Entity,
  bridgeFieldId: string | null,
): EntityField[] {
  return hostEntity.fields.filter((field) =>
    isRelationAutofillTargetField(field, bridgeFieldId),
  );
}

function normalizeFieldLabel(value: string) {
  return value.trim().toLocaleLowerCase("ru");
}

/**
 * Pick the host field that should receive a related source value.
 * Prefer same display name + compatible kind; otherwise first free match.
 */
export function resolveRelationAutofillTargetField(
  hostEntity: Entity,
  relatedEntity: Entity,
  source: EntityField,
  bridgeFieldId: string | null,
  entities: readonly Entity[],
  usedTargetIds: ReadonlySet<string> = new Set(),
  preferTargetId?: string | null,
): EntityField | null {
  const targetFields = getRelationAutofillTargetFields(
    hostEntity,
    bridgeFieldId,
  );
  if (preferTargetId) {
    const preferred = targetFields.find((field) => field.id === preferTargetId);
    if (
      preferred &&
      canMapRelationAutofillFields(
        hostEntity,
        relatedEntity,
        source,
        preferred,
        bridgeFieldId,
        entities,
      )
    ) {
      return preferred;
    }
  }

  const sourceName = normalizeFieldLabel(getEntityFieldDisplayName(source));
  const byName = targetFields.find(
    (field) =>
      !usedTargetIds.has(field.id) &&
      normalizeFieldLabel(getEntityFieldDisplayName(field)) === sourceName &&
      canMapRelationAutofillFields(
        hostEntity,
        relatedEntity,
        source,
        field,
        bridgeFieldId,
        entities,
      ),
  );
  if (byName) return byName;

  return (
    targetFields.find(
      (field) =>
        !usedTargetIds.has(field.id) &&
        canMapRelationAutofillFields(
          hostEntity,
          relatedEntity,
          source,
          field,
          bridgeFieldId,
          entities,
        ),
    ) ?? null
  );
}

/** Source fields on the related entity that have a place to land on the host. */
export function listRelationAutofillCandidates(
  hostEntity: Entity,
  relatedEntity: Entity,
  bridgeFieldId: string | null,
  entities: readonly Entity[],
): Array<{ source: EntityField; target: EntityField }> {
  const result: Array<{ source: EntityField; target: EntityField }> = [];
  for (const source of getRelationAutofillSourceFields(relatedEntity)) {
    // Each source resolves independently (same-name preferred). Enabling two
    // sources that land on the same host field is handled in the settings UI.
    const target = resolveRelationAutofillTargetField(
      hostEntity,
      relatedEntity,
      source,
      bridgeFieldId,
      entities,
    );
    if (!target) continue;
    result.push({ source, target });
  }
  return result;
}

/** First selected related record id on the bridge field. */
export function getRelationAutofillSourceRecordId(
  field: Pick<EntityField, "id">,
  values: Record<string, string>,
): string | null {
  const id = parseEntityRelationIds(values[field.id] ?? "")[0]?.trim() ?? "";
  return id.length > 0 ? id : null;
}

/**
 * Effective mappings for a bridge field: destination `autofillFrom` plus
 * legacy `relationAutofill` (destination wins on the same target).
 */
export function collectRelationAutofillMappings(
  entity: Entity,
  bridgeField: Pick<EntityField, "id" | "relationAutofill">,
): EntityRelationAutofillMapping[] {
  const byTarget = new Map<string, EntityRelationAutofillMapping>();
  for (const item of getRelationAutofillMappings(bridgeField)) {
    byTarget.set(item.targetFieldId, item);
  }
  for (const field of entity.fields) {
    if (field.id === bridgeField.id) continue;
    const from = field.autofillFrom;
    if (!from) continue;
    if (from.relationFieldId !== bridgeField.id) continue;
    if (!from.sourceFieldId.trim()) continue;
    byTarget.set(field.id, {
      sourceFieldId: from.sourceFieldId,
      targetFieldId: field.id,
    });
  }
  return [...byTarget.values()];
}

export function canRelationAutofill(
  entity: Entity,
  field: Pick<EntityField, "id" | "relationAutofill">,
  values: Record<string, string>,
): boolean {
  return (
    collectRelationAutofillMappings(entity, field).length > 0 &&
    getRelationAutofillSourceRecordId(field, values) != null
  );
}

export function normalizeAutofillFromConfig(
  value: EntityFieldAutofillFrom | null | undefined,
): EntityFieldAutofillFrom | undefined {
  const relationFieldId = value?.relationFieldId?.trim() ?? "";
  const sourceFieldId = value?.sourceFieldId?.trim() ?? "";
  if (!relationFieldId || !sourceFieldId) return undefined;
  return { relationFieldId, sourceFieldId };
}

/** Relation / belonging bridges on this entity that can drive autofill. */
export function getAutofillBridgeFields(
  entity: Entity,
  excludeFieldId: string | null,
): EntityField[] {
  return entity.fields.filter(
    (field) =>
      field.id !== excludeFieldId &&
      (field.type === "relation" || field.type === "belonging") &&
      getEntityRelationTargetId(field) != null,
  );
}

/** Unique related-entity ids reachable via autofill bridges. */
export function getAutofillBridgeEntityIds(
  entity: Entity,
  excludeFieldId: string | null,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const bridge of getAutofillBridgeFields(entity, excludeFieldId)) {
    const targetId = getEntityRelationTargetId(bridge);
    if (!targetId || seen.has(targetId)) continue;
    seen.add(targetId);
    ids.push(targetId);
  }
  return ids;
}

/** Bridges on this entity that point at `relatedEntityId`. */
export function getAutofillBridgesToEntity(
  entity: Entity,
  excludeFieldId: string | null,
  relatedEntityId: string,
): EntityField[] {
  const targetId = relatedEntityId.trim();
  if (!targetId) return [];
  return getAutofillBridgeFields(entity, excludeFieldId).filter(
    (bridge) => getEntityRelationTargetId(bridge) === targetId,
  );
}

/**
 * Pick which local relation drives autofill for a chosen related entity.
 * Prefer a bridge whose name matches the destination; otherwise the first.
 */
export function resolveAutofillBridgeForEntity(
  hostEntity: Entity,
  destination: EntityField,
  excludeFieldId: string | null,
  relatedEntityId: string,
  preferBridgeId?: string | null,
): EntityField | null {
  const bridges = getAutofillBridgesToEntity(
    hostEntity,
    excludeFieldId,
    relatedEntityId,
  );
  if (bridges.length === 0) return null;
  if (preferBridgeId) {
    const preferred = bridges.find((item) => item.id === preferBridgeId);
    if (preferred) return preferred;
  }
  const destName = getEntityFieldDisplayName(destination)
    .trim()
    .toLocaleLowerCase("ru");
  const byName = bridges.find(
    (bridge) =>
      getEntityFieldDisplayName(bridge).trim().toLocaleLowerCase("ru") ===
      destName,
  );
  return byName ?? bridges[0] ?? null;
}

/** Source fields on the bridge target that can fill `destination`. */
export function getAutofillSourceFieldsForDestination(
  hostEntity: Entity,
  destination: EntityField,
  bridge: EntityField,
  entities: readonly Entity[],
): EntityField[] {
  const relatedEntityId =
    getEntityRelationTargetId(bridge) ??
    (bridge.type === "belonging" ? hostEntity.id : null);
  const relatedEntity = relatedEntityId
    ? (entities.find((item) => item.id === relatedEntityId) ?? null)
    : null;
  if (!relatedEntity) return [];
  return getRelationAutofillSourceFields(relatedEntity).filter((source) =>
    canMapRelationAutofillFields(
      hostEntity,
      relatedEntity,
      source,
      destination,
      bridge.id,
      entities,
    ),
  );
}

/**
 * Button label: «Автозаполнить из «Договор»» using the target entity name.
 */
export function getRelationAutofillButtonLabel(
  relatedEntity: Pick<Entity, "name"> | null | undefined,
): string {
  const name = relatedEntity?.name?.trim() ?? "";
  if (!name) return "Автозаполнить из связи";
  return `Автозаполнить из «${name}»`;
}

/** Ensure the related row is visible to formula / lookup resolution. */
function entitiesWithRelatedRecord(
  entities: readonly Entity[],
  relatedEntity: Entity,
  relatedRecord: EntityRecord,
): Entity[] {
  return entities.map((item) => {
    if (item.id !== relatedEntity.id) return item;
    const index = item.records.findIndex(
      (record) => record.id === relatedRecord.id,
    );
    if (index >= 0) {
      const nextRecords = item.records.slice();
      nextRecords[index] = relatedRecord;
      return { ...item, records: nextRecords };
    }
    return { ...item, records: [...item.records, relatedRecord] };
  });
}

/**
 * Resolve a copyable storage string from the related record field
 * (stored value or computed formula/lookup/rollup result).
 */
export function resolveRelationAutofillSourceValue(
  relatedEntity: Entity,
  relatedRecord: EntityRecord,
  source: EntityField,
  target: EntityField,
  entities: readonly Entity[],
): string {
  const scopedEntities = entitiesWithRelatedRecord(
    entities,
    relatedEntity,
    relatedRecord,
  );
  const ctx = getEntityValueContext(scopedEntities);
  const kind = getEntityFieldValueKind(relatedEntity, source, scopedEntities);

  // Prefer the entity object from the scoped list (same id, with record overlay).
  const related =
    scopedEntities.find((item) => item.id === relatedEntity.id) ??
    relatedEntity;

  if (kind === "number") {
    const number = getRecordFieldNumber(ctx, related, relatedRecord, source);
    if (number == null) return "";
    if (target.type === "number" || isEntityComputedFieldType(target.type)) {
      return normalizeEntityDecimalInput(String(number), target.decimals ?? 2);
    }
    return String(number);
  }

  if (kind === "date") {
    return getRecordFieldIsoDate(ctx, related, relatedRecord, source) ?? "";
  }

  if (kind === "relation" || kind === "list") {
    return serializeEntityRelationIds(
      getRecordFieldIds(ctx, related, relatedRecord, source),
    );
  }

  if (kind === "boolean") {
    if (source.type === "boolean") {
      return relatedRecord.values[source.id] === "true" ? "true" : "false";
    }
    const cell = resolveRecordFieldCells(
      ctx,
      related,
      relatedRecord,
      source,
    )[0];
    if (!cell) return "";
    return cell.record.values[cell.field.id] === "true" ? "true" : "false";
  }

  // Text-like: prefer stored value; for computed, first cell raw or joined.
  if (!isEntityComputedFieldType(source.type)) {
    return relatedRecord.values[source.id] ?? "";
  }
  const cells = resolveRecordFieldCells(ctx, related, relatedRecord, source);
  if (cells.length === 0) {
    // Manual override on the lookup/formula itself.
    return relatedRecord.values[source.id] ?? "";
  }
  if (cells.length === 1) {
    return cells[0]!.record.values[cells[0]!.field.id] ?? "";
  }
  const parts = [
    ...new Set(
      cells
        .map((cell) => (cell.record.values[cell.field.id] ?? "").trim())
        .filter((part) => part.length > 0),
    ),
  ];
  return parts.join(", ");
}

export function applyRelationAutofill({
  entity,
  field,
  values,
  entities,
  relatedRecord,
}: {
  entity: Entity;
  field: EntityField;
  values: Record<string, string>;
  entities: readonly Entity[];
  relatedRecord: EntityRecord;
}): Record<string, string> {
  const relatedEntityId = getEntityRelationTargetId(field);
  const relatedEntity =
    (relatedEntityId
      ? entities.find((item) => item.id === relatedEntityId)
      : null) ?? (field.type === "belonging" ? entity : null);
  if (!relatedEntity) return values;

  const mappings = collectRelationAutofillMappings(entity, field);
  if (mappings.length === 0) return values;

  let next = values;
  for (const mapping of mappings) {
    const source = findField(relatedEntity, mapping.sourceFieldId);
    const target = findField(entity, mapping.targetFieldId);
    if (!source || !target) continue;
    if (
      !canMapRelationAutofillFields(
        entity,
        relatedEntity,
        source,
        target,
        field.id,
        entities,
      )
    ) {
      continue;
    }
    const raw = resolveRelationAutofillSourceValue(
      relatedEntity,
      relatedRecord,
      source,
      target,
      entities,
    );
    const normalized = normalizeEntityFieldInputValue(target, raw);
    if ((next[target.id] ?? "") === normalized) continue;
    next = applyEntityFieldValue(entity, next, target.id, normalized, entities);
  }
  return next;
}

/** Options helpers for admin UI selects. */
export function relationAutofillFieldOptions(fields: EntityField[]) {
  return fields.map((field) => ({
    value: field.id,
    label: getEntityFieldDisplayName(field),
  }));
}
