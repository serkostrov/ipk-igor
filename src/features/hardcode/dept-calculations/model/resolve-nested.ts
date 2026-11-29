import {
  getEntityRelationTargetId,
  getEntityTableNestedTargets,
  resolveEntityTableNestedTarget,
  type Entity,
  type EntityTableNestedTarget,
} from "@/entities/entity";

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function looksLikeDeptLine(entity: Entity): boolean {
  const text = normalizeName(`${entity.name} ${entity.namePlural}`);
  return text.includes("подзадач");
}

/** Parent link on a child that belongs to this department-calculation host. */
function nestedTargetFromChild(
  host: Entity,
  child: Entity,
): EntityTableNestedTarget | null {
  const link = child.fields.find(
    (field) =>
      (field.type === "relation" || field.type === "belonging") &&
      getEntityRelationTargetId(field) === host.id,
  );
  if (!link) return null;
  return {
    entityId: child.id,
    entity: child,
    parentLinkFieldId: link.id,
    label: child.namePlural.trim() || child.name.trim() || "Подзадачи",
  };
}

/**
 * Nested «Подзадачи отдела».
 * A configured nested table wins. Otherwise a host tab, then a child whose
 * `parentEntityId` is this calculation — the tab link is often missing or
 * points at a stale field, which hid «Строка» from the assignee.
 */
export function resolveDeptCalculationsNestedTarget(
  host: Entity,
  entities: readonly Entity[],
): EntityTableNestedTarget | null {
  const configuredId = host.tableNestedEntityId?.trim() ?? "";
  if (configuredId) {
    const configured = resolveEntityTableNestedTarget(host, entities);
    if (configured) return configured;
    const child = entities.find((item) => item.id === configuredId);
    const fromConfigured = child ? nestedTargetFromChild(host, child) : null;
    if (fromConfigured) return fromConfigured;
  }

  const targets = getEntityTableNestedTargets(host, entities);
  const byName = targets.find((item) => {
    const label = normalizeName(item.label);
    const entityName = normalizeName(item.entity.name);
    const plural = normalizeName(item.entity.namePlural);
    return (
      label.includes("подзадач") ||
      entityName.includes("подзадач") ||
      plural.includes("подзадач")
    );
  });
  if (byName) return byName;
  if (targets[0]) return targets[0];

  const owned = entities.filter(
    (item) => item.parentEntityId?.trim() === host.id,
  );
  const named = owned.find((item) => looksLikeDeptLine(item)) ?? owned[0];
  if (named) {
    const fromParent = nestedTargetFromChild(host, named);
    if (fromParent) return fromParent;
  }

  const linked = entities.find(
    (item) =>
      item.id !== host.id &&
      looksLikeDeptLine(item) &&
      nestedTargetFromChild(host, item) != null,
  );
  return linked ? nestedTargetFromChild(host, linked) : null;
}
