import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  getWorkCalendarDayInfo,
  type WorkCalendarConfig,
  type WorkCalendarDayInfo,
} from "@/entities/work-calendar";
import { getProjectZonedParts } from "@/shared/lib/datetime";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"] as const;

const MONTHS = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
] as const;

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function toIso(year: number, monthIndex: number, day: number) {
  return `${year}-${pad2(monthIndex + 1)}-${pad2(day)}`;
}

function buildMonthCells(year: number, monthIndex: number) {
  const first = new Date(year, monthIndex, 1);
  const mondayOffset = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: Array<{ day: number; iso: string } | null> = [];
  for (let i = 0; i < mondayOffset; i += 1) cells.push(null);
  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push({ day, iso: toIso(year, monthIndex, day) });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function dayCellClass(info: WorkCalendarDayInfo | null) {
  if (!info) return "text-muted-foreground/50";
  if (info.kind === "holiday") {
    return "bg-rose-500/15 text-rose-700 ring-1 ring-inset ring-rose-500/25 dark:text-rose-300";
  }
  if (info.kind === "weekend") {
    return "bg-sky-500/12 text-sky-800 dark:text-sky-300";
  }
  if (info.kind === "forcedWorkday") {
    return "bg-emerald-500/15 text-emerald-800 ring-1 ring-inset ring-emerald-500/30 dark:text-emerald-300";
  }
  return "text-foreground";
}

function kindLabel(info: WorkCalendarDayInfo) {
  switch (info.kind) {
    case "holiday":
      return "Праздник / особый нерабочий";
    case "weekend":
      return "Выходной";
    case "forcedWorkday":
      return "Рабочий (исключение)";
    default:
      return "Рабочий день";
  }
}

function MonthCard({
  year,
  monthIndex,
  config,
  todayIso,
}: {
  year: number;
  monthIndex: number;
  config: WorkCalendarConfig;
  todayIso: string;
}) {
  const cells = useMemo(
    () => buildMonthCells(year, monthIndex),
    [year, monthIndex],
  );

  return (
    <div className="rounded-xl border border-border/70 bg-background/80 p-3 shadow-xs">
      <div className="mb-2 px-0.5 text-sm font-medium tracking-tight text-foreground">
        {MONTHS[monthIndex]}
      </div>
      <div className="mb-1 grid grid-cols-7 gap-0.5">
        {WEEKDAYS.map((label) => (
          <div
            key={label}
            className="flex h-6 items-center justify-center text-[10px] font-medium text-muted-foreground"
          >
            {label}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {cells.map((cell, index) => {
          if (!cell) {
            return <div key={`empty-${index}`} className="aspect-square" />;
          }
          const info = getWorkCalendarDayInfo(config, cell.iso);
          const isToday = cell.iso === todayIso;
          return (
            <div
              key={cell.iso}
              title={
                info?.special?.title?.trim() ||
                (info ? kindLabel(info) : undefined)
              }
              className={cn(
                "relative flex aspect-square items-center justify-center rounded-md text-xs tabular-nums",
                dayCellClass(info),
                isToday &&
                  "ring-1 ring-primary/50 ring-offset-1 ring-offset-background",
              )}
            >
              {cell.day}
              {info?.kind === "holiday" || info?.kind === "forcedWorkday" ? (
                <span
                  className="absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full bg-current opacity-70"
                  aria-hidden
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Full-year calendar with weekends / holidays highlighted. */
export function WorkCalendarYearView({
  config,
}: {
  config: WorkCalendarConfig;
}) {
  const todayParts = getProjectZonedParts();
  const todayIso = `${todayParts.year}-${pad2(todayParts.month)}-${pad2(todayParts.day)}`;
  const [year, setYear] = useState(todayParts.year);

  const yearOptions = useMemo(() => {
    const start = todayParts.year - 5;
    const end = todayParts.year + 5;
    return Array.from({ length: end - start + 1 }, (_, index) => start + index);
  }, [todayParts.year]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="icon-sm"
            className="shrink-0"
            aria-label="Предыдущий год"
            onClick={() => setYear((current) => current - 1)}
          >
            <ChevronLeft />
          </Button>
          <Select
            value={String(year)}
            onValueChange={(next) => {
              if (next == null) return;
              const parsed = Number(next);
              if (Number.isFinite(parsed)) setYear(parsed);
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label="Год"
              className="h-8 w-[6.5rem] min-w-0 rounded-[min(var(--radius-md),10px)] border-border bg-background px-2.5 text-xs font-medium tabular-nums shadow-xs"
            >
              <SelectValue>{year}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" className="max-h-64 min-w-24">
              {yearOptions.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {option}
                </SelectItem>
              ))}
              {!yearOptions.includes(year) ? (
                <SelectItem value={String(year)}>{year}</SelectItem>
              ) : null}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="default"
            size="icon-sm"
            className="shrink-0"
            aria-label="Следующий год"
            onClick={() => setYear((current) => current + 1)}
          >
            <ChevronRight />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-rose-500/15 ring-1 ring-rose-500/25" />
            Праздник
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-sky-500/15 ring-1 ring-sky-500/25" />
            Выходной
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm bg-emerald-500/15 ring-1 ring-emerald-500/30" />
            Рабочий (искл.)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm ring-1 ring-primary/50" />
            Сегодня
          </span>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
        {MONTHS.map((_, monthIndex) => (
          <MonthCard
            key={monthIndex}
            year={year}
            monthIndex={monthIndex}
            config={config}
            todayIso={todayIso}
          />
        ))}
      </div>
    </div>
  );
}
