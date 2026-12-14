import {
  getAutofillBridgeEntityIds,
  getAutofillBridgesToEntity,
  getAutofillSourceFieldsForDestination,
  getEntityFieldDisplayName,
  getEntityRelationTargetId,
  normalizeAutofillFromConfig,
  resolveAutofillBridgeForEntity,
  type Entity,
  type EntityField,
  type EntityFieldAutofillFrom,
} from "@/entities/entity";
import { SettingLabel, SettingSelect } from "@/shared/ui/setting-controls";

function entityLabel(entity: Pick<Entity, "name" | "namePlural">) {
  return entity.namePlural.trim() || entity.name.trim() || "Без названия";
}

/**
 * On a destination field: pick related entity, then source field.
 * The local relation (кнопка «Автозаполнить») is resolved automatically.
 */
export function FieldAutofillFromSettings({
  entity,
  field,
  fieldId,
  entities,
  value,
  onChange,
}: {
  entity: Entity | null;
  /** Draft field being edited (type / relation target already applied). */
  field: EntityField;
  fieldId: string | null;
  entities: Entity[];
  value: EntityFieldAutofillFrom | null;
  onChange: (value: EntityFieldAutofillFrom | null) => void;
}) {
  if (!entity) return null;

  const relatedEntityIds = getAutofillBridgeEntityIds(entity, fieldId);
  if (relatedEntityIds.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <SettingLabel
          title="Автозаполнение"
          description="Сначала добавьте на эту сущность поле «Связь» — из него будет кнопка подстановки"
        />
      </div>
    );
  }

  const selectedBridge =
    (value?.relationFieldId
      ? entity.fields.find((item) => item.id === value.relationFieldId)
      : null) ?? null;
  const selectedEntityId =
    (selectedBridge ? getEntityRelationTargetId(selectedBridge) : null) ?? null;

  const bridgesToSelected = selectedEntityId
    ? getAutofillBridgesToEntity(entity, fieldId, selectedEntityId)
    : [];
  const bridge =
    selectedBridge &&
    selectedEntityId &&
    bridgesToSelected.some((item) => item.id === selectedBridge.id)
      ? selectedBridge
      : selectedEntityId
        ? resolveAutofillBridgeForEntity(
            entity,
            field,
            fieldId,
            selectedEntityId,
            value?.relationFieldId,
          )
        : null;

  const relatedEntity = selectedEntityId
    ? (entities.find((item) => item.id === selectedEntityId) ?? null)
    : null;

  const sourceFields = bridge
    ? getAutofillSourceFieldsForDestination(entity, field, bridge, entities)
    : [];

  const preferredSource =
    sourceFields.find(
      (item) =>
        getEntityFieldDisplayName(item).trim().toLocaleLowerCase("ru") ===
        getEntityFieldDisplayName(field).trim().toLocaleLowerCase("ru"),
    ) ?? sourceFields[0];

  function commit(next: EntityFieldAutofillFrom | null) {
    onChange(normalizeAutofillFromConfig(next) ?? null);
  }

  function pickSourceForBridge(nextBridge: EntityField) {
    const sources = getAutofillSourceFieldsForDestination(
      entity!,
      field,
      nextBridge,
      entities,
    );
    return (
      sources.find(
        (item) =>
          getEntityFieldDisplayName(item).trim().toLocaleLowerCase("ru") ===
          getEntityFieldDisplayName(field).trim().toLocaleLowerCase("ru"),
      ) ?? sources[0]
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <SettingLabel
        title="Автозаполнение"
        description="Сначала сущность, потом поле — значение подставится при выборе связи и по кнопке у неё"
      />
      <SettingSelect
        id="entity-field-autofill-from-entity"
        title="Сущность"
        description="Из записей какой сущности брать значение"
        value={selectedEntityId}
        emptyLabel="Не заполнять"
        options={relatedEntityIds.map((id) => {
          const related = entities.find((item) => item.id === id);
          return {
            value: id,
            label: related ? entityLabel(related) : id,
          };
        })}
        onChange={(relatedEntityId) => {
          if (!relatedEntityId) {
            commit(null);
            return;
          }
          const nextBridge = resolveAutofillBridgeForEntity(
            entity,
            field,
            fieldId,
            relatedEntityId,
          );
          if (!nextBridge) {
            commit(null);
            return;
          }
          const source = pickSourceForBridge(nextBridge);
          if (!source) {
            commit(null);
            return;
          }
          commit({
            relationFieldId: nextBridge.id,
            sourceFieldId: source.id,
          });
        }}
      />
      {selectedEntityId && bridgesToSelected.length > 1 ? (
        <SettingSelect
          id="entity-field-autofill-from-bridge"
          title="Связь"
          description="На этой сущности несколько связей к выбранной — у какой показать кнопку"
          value={bridge?.id ?? null}
          options={bridgesToSelected.map((item) => ({
            value: item.id,
            label: getEntityFieldDisplayName(item),
          }))}
          onChange={(relationFieldId) => {
            if (!relationFieldId || !selectedEntityId) {
              commit(null);
              return;
            }
            const nextBridge = bridgesToSelected.find(
              (item) => item.id === relationFieldId,
            );
            if (!nextBridge) {
              commit(null);
              return;
            }
            const source =
              sourceFields.find((item) => item.id === value?.sourceFieldId) ??
              pickSourceForBridge(nextBridge);
            if (!source) {
              commit(null);
              return;
            }
            commit({
              relationFieldId: nextBridge.id,
              sourceFieldId: source.id,
            });
          }}
        />
      ) : null}
      {bridge ? (
        sourceFields.length === 0 ? (
          <p className="text-[11px] leading-snug text-muted-foreground">
            В «{relatedEntity ? entityLabel(relatedEntity) : "сущности"}» нет
            совместимого поля для подстановки сюда
          </p>
        ) : (
          <SettingSelect
            id="entity-field-autofill-from-source"
            title="Поле"
            description="Откуда взять значение в выбранной записи"
            value={value?.sourceFieldId ?? preferredSource?.id ?? null}
            options={sourceFields.map((item) => ({
              value: item.id,
              label: getEntityFieldDisplayName(item),
            }))}
            onChange={(sourceFieldId) => {
              if (!sourceFieldId || !bridge) {
                commit(null);
                return;
              }
              commit({
                relationFieldId: bridge.id,
                sourceFieldId,
              });
            }}
          />
        )
      ) : null}
    </div>
  );
}
