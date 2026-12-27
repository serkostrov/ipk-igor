import { useMemo, useState } from "react";
import { CalendarDays, List, Pencil, Plus, Trash2 } from "lucide-react";
import {
  addSpecialDay,
  createWorkCalendarSpecialDay,
  getSpecialDayEndDate,
  removeSpecialDay,
  setRegionSpecialDays,
  toggleWeekendDay,
  updateSpecialDay,
  useWorkCalendarConfig,
  useWorkCalendarError,
  useWorkCalendarStatus,
  WORK_CALENDAR_REGIONS,
  WORK_CALENDAR_WEEKDAYS,
  type WorkCalendarRegionId,
  type WorkCalendarSpecialDay,
} from "@/entities/work-calendar";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";
import { Button } from "@/shared/ui/button";
import { Chip } from "@/shared/ui/chip";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import { Input } from "@/shared/ui/input";
import { SettingLabel, SettingSelect } from "@/shared/ui/setting-controls";
import { Textarea } from "@/shared/ui/textarea";
import { WorkCalendarYearView } from "./WorkCalendarYearView";

type SettingsView = "edit" | "calendar";

const KIND_OPTIONS = [
  { value: "holiday", label: "Нерабочий день" },
  { value: "workday", label: "Рабочий день" },
];

function ViewToggle({
  value,
  onChange,
}: {
  value: SettingsView;
  onChange: (next: SettingsView) => void;
}) {
  return (
    <div
      className="inline-flex rounded-md border border-border bg-muted/30 p-0.5"
      role="group"
      aria-label="Вид календаря"
    >
      <button
        type="button"
        aria-pressed={value === "calendar"}
        onClick={() => onChange("calendar")}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-[calc(var(--radius-md)-2px)] px-2.5 text-xs font-medium transition-colors",
          value === "calendar"
            ? "bg-background text-foreground shadow-xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <CalendarDays className="size-3.5" aria-hidden />
        Календарь
      </button>
      <button
        type="button"
        aria-pressed={value === "edit"}
        onClick={() => onChange("edit")}
        className={cn(
          "inline-flex h-8 items-center gap-1.5 rounded-[calc(var(--radius-md)-2px)] px-2.5 text-xs font-medium transition-colors",
          value === "edit"
            ? "bg-background text-foreground shadow-xs"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <List className="size-3.5" aria-hidden />
        Настройка
      </button>
    </div>
  );
}

function formatSpecialDayRange(day: WorkCalendarSpecialDay) {
  if (!day.date) return "Дата не выбрана";
  const start = formatDateDisplay(day.date);
  const endIso = getSpecialDayEndDate(day);
  const end = formatDateDisplay(endIso);
  if (!start) return "Дата не выбрана";
  if (!end || day.date === endIso) return start;
  return `${start} — ${end}`;
}

function kindLabel(kind: WorkCalendarSpecialDay["kind"]) {
  return KIND_OPTIONS.find((item) => item.value === kind)?.label ?? kind;
}

function sortSpecialDays(days: WorkCalendarSpecialDay[]) {
  return [...days].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      getSpecialDayEndDate(a).localeCompare(getSpecialDayEndDate(b)) ||
      a.id.localeCompare(b.id),
  );
}

function patchSpecialDay(
  day: WorkCalendarSpecialDay,
  patch: Partial<Omit<WorkCalendarSpecialDay, "id">>,
): WorkCalendarSpecialDay {
  const next = { ...day, ...patch };
  const date = next.date ?? "";
  const endDate = next.endDate || date;
  return {
    ...next,
    date,
    endDate: date && endDate && endDate < date ? date : endDate,
  };
}

function SpecialDayCompact({
  day,
  onEdit,
  onRemove,
}: {
  day: WorkCalendarSpecialDay;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const title = day.title.trim() || "Без названия";
  const description = day.description.trim();
  const isHoliday = day.kind === "holiday";

  return (
    <div className="flex min-w-0 items-start gap-3 rounded-xl border border-border/70 bg-card px-3 py-2.5 transition-colors hover:border-border">
      <span
        className={cn(
          "mt-1.5 size-2.5 shrink-0 rounded-full",
          isHoliday
            ? "bg-rose-500/80 ring-1 ring-rose-500/25"
            : "bg-emerald-500/80 ring-1 ring-emerald-500/25",
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium tracking-tight text-foreground">
          {title}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {formatSpecialDayRange(day)}
          <span className="text-muted-foreground/50"> · </span>
          {kindLabel(day.kind)}
        </p>
        {description ? (
          <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-foreground"
          aria-label={`Редактировать «${title}»`}
          onClick={onEdit}
        >
          <Pencil className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-destructive"
          aria-label={`Удалить «${title}»`}
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function SpecialDayEditor({
  day,
  onPatch,
  onSave,
  onCancel,
  onRemove,
}: {
  day: WorkCalendarSpecialDay;
  onPatch: (patch: Partial<Omit<WorkCalendarSpecialDay, "id">>) => void;
  onSave: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  const dateId = `work-cal-date-${day.id}`;
  const titleId = `work-cal-title-${day.id}`;
  const descId = `work-cal-desc-${day.id}`;
  const endDate = getSpecialDayEndDate(day);
  const rangeValue =
    day.date && endDate ? { start: day.date, end: endDate } : null;
  const canSave = Boolean(day.date);

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <SettingLabel
            htmlFor={dateId}
            title="Дата или период"
            description="Один день или диапазон, например 01.01 — 08.01"
          />
          <DateRangePicker
            id={dateId}
            value={rangeValue}
            aria-label="Дата или период особого дня"
            placeholder="Выберите день или период"
            onChange={(next) =>
              onPatch({
                date: next?.start ?? "",
                endDate: next?.end ?? "",
              })
            }
          />
        </div>
        <SettingSelect
          id={`work-cal-kind-${day.id}`}
          title="Тип дня"
          value={day.kind}
          options={KIND_OPTIONS}
          onChange={(next) => {
            if (next !== "holiday" && next !== "workday") return;
            onPatch({ kind: next });
          }}
        />
        <div className="flex flex-col gap-1.5">
          <SettingLabel htmlFor={titleId} title="Название" />
          <Input
            id={titleId}
            value={day.title}
            placeholder="Например, Новогодние каникулы"
            className="h-8"
            onChange={(event) => onPatch({ title: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <SettingLabel htmlFor={descId} title="Описание" />
          <Textarea
            id={descId}
            value={day.description}
            placeholder="Почему этот день особый — постановление, перенос…"
            className="min-h-16 resize-y"
            onChange={(event) => onPatch({ description: event.target.value })}
          />
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
          Удалить
        </Button>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            Отмена
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canSave}
            onClick={() => {
              onPatch({
                title: day.title.trim(),
                description: day.description.trim(),
              });
              onSave();
            }}
          >
            Сохранить
          </Button>
        </div>
      </div>
    </div>
  );
}

function SpecialDayCard({
  day,
  editing,
  onPatch,
  onEdit,
  onSave,
  onCancel,
  onRemove,
}: {
  day: WorkCalendarSpecialDay;
  editing: boolean;
  onPatch: (patch: Partial<Omit<WorkCalendarSpecialDay, "id">>) => void;
  onEdit: () => void;
  onSave: () => void;
  onCancel: () => void;
  onRemove: () => void;
}) {
  if (editing) {
    return (
      <SpecialDayEditor
        day={day}
        onPatch={onPatch}
        onSave={onSave}
        onCancel={onCancel}
        onRemove={() => {
          onRemove();
          onCancel();
        }}
      />
    );
  }

  return <SpecialDayCompact day={day} onEdit={onEdit} onRemove={onRemove} />;
}

function EditView({
  weekendDays,
  specialDays,
}: {
  weekendDays: number[];
  specialDays: WorkCalendarSpecialDay[];
}) {
  const [editingId, setEditingId] = useState<string | null>(() => {
    const draft = specialDays.find((day) => !day.date);
    return draft?.id ?? null;
  });

  return (
    <div className="flex flex-col gap-5">
      <section className="rounded-xl border border-border p-4">
        <h3 className="text-sm font-semibold">Выходные дни недели</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          По умолчанию суббота и воскресенье. Можно отметить любые дни недели
          как постоянные выходные.
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {WORK_CALENDAR_WEEKDAYS.map((weekday) => (
            <Chip
              key={weekday.value}
              active={weekendDays.includes(weekday.value)}
              onClick={() => toggleWeekendDay(weekday.value)}
              className="min-w-9 justify-center px-2.5 py-1 text-xs"
            >
              <span title={weekday.label}>{weekday.shortLabel}</span>
            </Chip>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-border p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold">Особые дни</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Праздники, переносы и другие исключения с названием и описанием.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0"
            onClick={() => {
              const id = addSpecialDay();
              setEditingId(id);
            }}
          >
            <Plus className="size-4" />
            Добавить
          </Button>
        </div>

        {specialDays.length === 0 ? (
          <p className="mt-3 rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-muted-foreground">
            Пока нет особых дней — добавьте праздник или перенос.
          </p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {specialDays.map((day) => (
              <SpecialDayCard
                key={day.id}
                day={day}
                editing={editingId === day.id}
                onPatch={(patch) => updateSpecialDay(day.id, patch)}
                onEdit={() => setEditingId(day.id)}
                onSave={() => setEditingId(null)}
                onRemove={() => removeSpecialDay(day.id)}
                onCancel={() => {
                  if (!day.date) {
                    removeSpecialDay(day.id);
                  }
                  setEditingId(null);
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/** Settings tab: weekly weekends + custom holidays, or year calendar view. */
export function WorkCalendarSettings() {
  const config = useWorkCalendarConfig();
  const status = useWorkCalendarStatus();
  const error = useWorkCalendarError();
  const [view, setView] = useState<SettingsView>("calendar");

  const specialDays = useMemo(
    () => sortSpecialDays(config.specialDays),
    [config.specialDays],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5">
      <div className="sticky top-0 z-20 flex min-h-9 items-center justify-end bg-background pb-3">
        <ViewToggle value={view} onChange={setView} />
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-4">
        {status === "error" && error ? (
          <p className="mb-4 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {view === "calendar" ? (
          <WorkCalendarYearView config={config} />
        ) : (
          <>
            <EditView
              weekendDays={config.weekendDays}
              specialDays={specialDays}
            />
            <RegionHolidaysEditor regions={config.regions} />
          </>
        )}
      </div>
    </div>
  );
}

function RegionHolidaysEditor({
  regions,
}: {
  regions: Partial<Record<WorkCalendarRegionId, WorkCalendarSpecialDay[]>>;
}) {
  const [editingId, setEditingId] = useState<string | null>(() => {
    for (const region of WORK_CALENDAR_REGIONS) {
      const draft = (regions[region.id] ?? []).find((day) => !day.date);
      if (draft) return draft.id;
    }
    return null;
  });

  const replaceRegionDays = (
    regionId: WorkCalendarRegionId,
    days: WorkCalendarSpecialDay[],
  ) => {
    setRegionSpecialDays(regionId, days);
  };

  return (
    <section className="mt-5 rounded-xl border border-border p-4">
      <h3 className="text-sm font-semibold">Региональные праздники</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Добавляются к федеральному календарю для сотрудников соответствующего
        города.
      </p>
      <div className="mt-3 flex flex-col gap-4">
        {WORK_CALENDAR_REGIONS.map((region) => {
          const days = sortSpecialDays(regions[region.id] ?? []);
          return (
            <div key={region.id} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-medium">{region.label}</div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => {
                    const day = createWorkCalendarSpecialDay({
                      kind: "holiday",
                    });
                    replaceRegionDays(region.id, [...days, day]);
                    setEditingId(day.id);
                  }}
                >
                  <Plus className="size-4" />
                  Добавить
                </Button>
              </div>
              {days.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                  Пока нет праздников для этого региона.
                </p>
              ) : (
                days.map((day) => (
                  <SpecialDayCard
                    key={day.id}
                    day={day}
                    editing={editingId === day.id}
                    onPatch={(patch) =>
                      replaceRegionDays(
                        region.id,
                        days.map((item) =>
                          item.id === day.id
                            ? patchSpecialDay(item, patch)
                            : item,
                        ),
                      )
                    }
                    onEdit={() => setEditingId(day.id)}
                    onSave={() => setEditingId(null)}
                    onRemove={() =>
                      replaceRegionDays(
                        region.id,
                        days.filter((item) => item.id !== day.id),
                      )
                    }
                    onCancel={() => {
                      if (!day.date) {
                        replaceRegionDays(
                          region.id,
                          days.filter((item) => item.id !== day.id),
                        );
                      }
                      setEditingId(null);
                    }}
                  />
                ))
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
