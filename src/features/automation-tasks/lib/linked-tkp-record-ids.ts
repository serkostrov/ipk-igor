import {
  fetchEntityRecordsByFieldContains,
  parseEntityRelationIds,
  type Entity,
} from "@/entities/entity";

function norm(value: string): string {
  return value.trim().toLocaleLowerCase("ru-RU");
}

function entityHasName(entity: Entity, names: readonly string[]): boolean {
  const labels = [entity.name, entity.namePlural].map(norm);
  return names.some((name) => labels.includes(norm(name)));
}

/** Разборы ТКП, у которых поле «Лид» ссылается на эту карточку лида. */
export async function linkedTkpRecordIds(
  entities: readonly Entity[],
  entityId: string,
  recordId: string,
): Promise<string[]> {
  const leadId = recordId.trim();
  if (!leadId) return [];

  const leadEntity = entities.find((entity) => entity.id === entityId);
  if (!leadEntity || !entityHasName(leadEntity, ["Лид", "Лиды"])) return [];

  const tkpEntity = entities.find((entity) =>
    entityHasName(entity, ["Разбор ТКП", "Разборы ТКП"]),
  );
  if (!tkpEntity) return [];

  const leadField = tkpEntity.fields.find((field) => {
    const name = norm(field.name);
    return field.type === "relation" && (name === "лид" || name === "лиды");
  });
  if (!leadField) return [];

  const rows = await fetchEntityRecordsByFieldContains(
    tkpEntity.id,
    leadField.id,
    leadId,
  );
  return [
    ...new Set(
      rows
        .filter((record) =>
          parseEntityRelationIds(record.values[leadField.id]).includes(leadId),
        )
        .map((record) => record.id),
    ),
  ];
}
