import {
  ENTITY_DAYS_COUNT_KIND_OPTIONS,
  createDefaultDaysCountConfig,
  type EntityDaysCountConfig,
  type EntityDaysCountDayKind,
} from "@/entities/entity";
import { SettingSelect, SettingSwitch } from "@/shared/ui/setting-controls";

type DaysCountSettingsProps = {
  value: EntityDaysCountConfig | null;
  onChange: (value: EntityDaysCountConfig) => void;
};

/** Settings for «Количество дней»: ask kind toggle + default calendar/work. */
export function DaysCountSettings({ value, onChange }: DaysCountSettingsProps) {
  const config = value ?? createDefaultDaysCountConfig();

  return (
    <div className="flex flex-col gap-2">
      <SettingSwitch
        id="entity-field-days-count-ask"
        title="Запрашивать тип дней"
        description="В форме записи можно выбрать календарные или рабочие"
        checked={config.askDayKind}
        onCheckedChange={(askDayKind) => onChange({ ...config, askDayKind })}
      />
      <SettingSelect
        id="entity-field-days-count-kind"
        title={config.askDayKind ? "Тип по умолчанию" : "Тип дней"}
        description={
          config.askDayKind
            ? "Подставляется при открытии, можно сменить"
            : "Фиксированный тип для этого поля"
        }
        value={config.defaultDayKind}
        options={ENTITY_DAYS_COUNT_KIND_OPTIONS}
        onChange={(next) => {
          if (next !== "calendar" && next !== "work") return;
          onChange({
            ...config,
            defaultDayKind: next as EntityDaysCountDayKind,
          });
        }}
      />
    </div>
  );
}
