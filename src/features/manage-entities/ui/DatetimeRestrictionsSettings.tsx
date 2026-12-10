import {
  createEmptyDatetimeRestrictions,
  getEntityDatetimeRestrictionFields,
  getEntityFieldDisplayName,
  getEntityFieldTypeLabel,
  type Entity,
  type EntityDatetimeRestrictionRule,
  type EntityDatetimeRestrictionsConfig,
  type EntityField,
} from "@/entities/entity";
import { SettingSelect, SettingSwitch } from "@/shared/ui/setting-controls";

type DatetimeRestrictionsSettingsProps = {
  entity: Entity | null;
  entities: readonly Entity[];
  /** Current field id — excluded from candidates. */
  fieldId: string | null;
  value: EntityDatetimeRestrictionsConfig | null;
  onChange: (value: EntityDatetimeRestrictionsConfig | null) => void;
};

const RESTRICTION_KIND_OPTIONS: Array<{
  value: EntityDatetimeRestrictionRule["kind"];
  label: string;
}> = [{ value: "notBeforeField", label: "Не раньше чем" }];

function getActiveRule(
  value: EntityDatetimeRestrictionsConfig,
): EntityDatetimeRestrictionRule {
  return (
    value.rules.find((item) => item.kind === "notBeforeField") ?? {
      kind: "notBeforeField",
      fieldId: null,
    }
  );
}

function withActiveRule(
  value: EntityDatetimeRestrictionsConfig,
  patch: Partial<Pick<EntityDatetimeRestrictionRule, "kind" | "fieldId">>,
): EntityDatetimeRestrictionsConfig {
  const current = getActiveRule(value);
  const next: EntityDatetimeRestrictionRule = {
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
      label: field.type === "datetime" ? name : `${name} · ${typeLabel}`,
    };
  });
}

/** «Ограничения» of a date field: restriction kind, then comparison field. */
export function DatetimeRestrictionsSettings({
  entity,
  entities,
  fieldId,
  value,
  onChange,
}: DatetimeRestrictionsSettingsProps) {
  const rule = value ? getActiveRule(value) : null;
  const dateFields = entity
    ? getEntityDatetimeRestrictionFields(entity, entities, fieldId)
    : [];
  const selectedFieldId =
    rule?.fieldId && dateFields.some((field) => field.id === rule.fieldId)
      ? rule.fieldId
      : null;

  return (
    <div className="flex flex-col gap-2">
      <SettingSwitch
        id="entity-field-datetime-restrictions"
        title="Ограничения"
        description="Лимиты на ввод даты"
        checked={value != null}
        onCheckedChange={(checked) =>
          onChange(checked ? createEmptyDatetimeRestrictions() : null)
        }
      />
      {value && rule ? (
        <div className="flex flex-col gap-2">
          <SettingSelect
            id="entity-field-datetime-restriction-kind"
            title="Тип ограничения"
            description="Какое условие проверять при вводе"
            value={rule.kind}
            options={RESTRICTION_KIND_OPTIONS}
            onChange={(next) => {
              if (next !== "notBeforeField") return;
              onChange(
                withActiveRule(value, {
                  kind: next,
                  fieldId: selectedFieldId,
                }),
              );
            }}
          />
          <SettingSelect
            id="entity-field-datetime-restriction-field"
            title="Поле"
            description="Дата не может быть раньше выбранного поля"
            value={selectedFieldId}
            options={toOptions(dateFields)}
            emptyLabel="Выберите поле"
            noOptionsLabel="Нет полей с датой в этой сущности"
            onChange={(next) =>
              onChange(withActiveRule(value, { fieldId: next }))
            }
          />
        </div>
      ) : null}
    </div>
  );
}
