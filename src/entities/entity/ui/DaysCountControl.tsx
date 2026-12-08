import { cn } from "@/shared/lib/cn";
import { Chip } from "@/shared/ui/chip";
import { Input } from "@/shared/ui/input";
import {
  ENTITY_DAYS_COUNT_KIND_OPTIONS,
  createDefaultDaysCountConfig,
  parseEntityDaysCount,
  serializeEntityDaysCount,
  type EntityDaysCountConfig,
  type EntityDaysCountDayKind,
  type EntityDaysCountValue,
} from "../model/field";

type DaysCountControlProps = {
  id?: string;
  value: string;
  config?: EntityDaysCountConfig | null;
  "aria-label"?: string;
  className?: string;
  inputClassName?: string;
  disabled?: boolean;
  onChange: (next: string) => void;
};

function resolveConfig(config?: EntityDaysCountConfig | null) {
  return config ?? createDefaultDaysCountConfig();
}

function toDraft(
  value: string,
  config: EntityDaysCountConfig,
): EntityDaysCountValue {
  const parsed = parseEntityDaysCount(value);
  return {
    days: parsed?.days ?? 0,
    kind: parsed?.kind ?? config.defaultDayKind,
  };
}

/** Number of days + optional calendar/work kind picker above a full-width input. */
export function DaysCountControl({
  id,
  value,
  config: configProp,
  "aria-label": ariaLabel,
  className,
  inputClassName,
  disabled = false,
  onChange,
}: DaysCountControlProps) {
  const config = resolveConfig(configProp);
  const draft = toDraft(value, config);
  const kind: EntityDaysCountDayKind = config.askDayKind
    ? draft.kind
    : config.defaultDayKind;

  function commit(next: EntityDaysCountValue) {
    const normalized: EntityDaysCountValue = {
      days: Math.trunc(next.days),
      kind: config.askDayKind ? next.kind : config.defaultDayKind,
    };
    if (!Number.isFinite(normalized.days)) {
      onChange("");
      return;
    }
    onChange(serializeEntityDaysCount(normalized));
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {config.askDayKind ? (
        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label="Тип дней"
        >
          {ENTITY_DAYS_COUNT_KIND_OPTIONS.map((option) => (
            <Chip
              key={option.value}
              active={kind === option.value}
              onClick={() => {
                if (disabled) return;
                commit({ days: draft.days, kind: option.value });
              }}
            >
              {option.label}
            </Chip>
          ))}
        </div>
      ) : (
        <span className="text-xs text-muted-foreground">
          {
            ENTITY_DAYS_COUNT_KIND_OPTIONS.find(
              (item) => item.value === config.defaultDayKind,
            )?.label
          }{" "}
          дни
        </span>
      )}
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        step={1}
        disabled={disabled}
        aria-label={ariaLabel ?? "Количество дней"}
        className={cn("h-9 w-full tabular-nums shadow-xs", inputClassName)}
        value={value.trim() ? String(draft.days) : ""}
        placeholder="0"
        onChange={(event) => {
          const raw = event.target.value.trim();
          if (raw === "") {
            onChange("");
            return;
          }
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return;
          commit({ days: parsed, kind });
        }}
      />
    </div>
  );
}
