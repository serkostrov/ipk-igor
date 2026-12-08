import {
  createEmptyNumberRestrictions,
  getEntityFieldDisplayName,
  getEntityFieldTypeLabel,
  getEntityNumberRestrictionFields,
  type Entity,
  type EntityField,
  type EntityNumberRestrictionRule,
  type EntityNumberRestrictionsConfig,
} from "@/entities/entity";
import { SettingSelect, SettingSwitch } from "@/shared/ui/setting-controls";

type NumberRestrictionsSettingsProps = {
  entity: Entity | null;
  entities: readonly Entity[];
  /** Current field id — excluded from candidates. */
  fieldId: string | null;
  value: EntityNumberRestrictionsConfig | null;
  onChange: (value: EntityNumberRestrictionsConfig | null) => void;
};

const RESTRICTION_KIND_OPTIONS: Array<{
  value: EntityNumberRestrictionRule["kind"];
  label: string;
}> = [{ value: "notAboveField", label: "Не больше чем" }];

function getActiveRule(
  value: EntityNumberRestrictionsConfig,
): EntityNumberRestrictionRule {
  return (
    value.rules.find((item) => item.kind === "notAboveField") ?? {
      kind: "notAboveField",
      fieldId: null,
    }
  );
}

function withActiveRule(
  value: EntityNumberRestrictionsConfig,
  patch: Partial<Pick<EntityNumberRestrictionRule, "kind" | "fieldId">>,
): EntityNumberRestrictionsConfig {
  const current = getActiveRule(value);
  const next: EntityNumberRestrictionRule = {
    kind: patch.kind ?? current.kind,
    fieldId: patch.fieldId !== undefined ? patch.fieldId : current.fieldId,
  };
  return { rules: [next] };
}

function toOptions(fields: EntityField[]) {
  return fields.map((field) => {
    const name = getEntityFieldDisplayName(field);
    const typeLabel = getEntityFieldTypeLabel(field.type);
    return {
      value: field.id,
      label: field.type === "number" ? name : `${name} · ${typeLabel}`,
    };
  });
}

/** «Ограничения» of a number field: restriction kind, then comparison field. */
export function NumberRestrictionsSettings({
  entity,
  entities,
  fieldId,
  value,
  onChange,
}: NumberRestrictionsSettingsProps) {
  const rule = value ? getActiveRule(value) : null;
  const numberFields = entity
    ? getEntityNumberRestrictionFields(entity, entities, fieldId)
    : [];
  const selectedFieldId =
    rule?.fieldId && numberFields.some((field) => field.id === rule.fieldId)
      ? rule.fieldId
      : null;

  return (
    <div className="flex flex-col gap-2">
      <SettingSwitch
        id="entity-field-number-restrictions"
        title="Ограничения"
        description="Лимиты на ввод числа"
        checked={value != null}
        onCheckedChange={(checked) =>
          onChange(checked ? createEmptyNumberRestrictions() : null)
        }
      />
      {value && rule ? (
        <div className="flex flex-col gap-2">
          <SettingSelect
            id="entity-field-number-restriction-kind"
            title="Тип ограничения"
            description="Какое условие проверять при вводе"
            value={rule.kind}
            options={RESTRICTION_KIND_OPTIONS}
            onChange={(next) => {
              if (next !== "notAboveField") return;
              onChange(
                withActiveRule(value, {
                  kind: next,
                  fieldId: selectedFieldId,
                }),
              );
            }}
          />
          <SettingSelect
            id="entity-field-number-restriction-field"
            title="Поле"
            description="Число не может превышать выбранное поле"
            value={selectedFieldId}
            options={toOptions(numberFields)}
            emptyLabel="Выберите поле"
            noOptionsLabel="Нет числовых полей в этой сущности"
            onChange={(next) =>
              onChange(withActiveRule(value, { fieldId: next }))
            }
          />
        </div>
      ) : null}
    </div>
  );
}
