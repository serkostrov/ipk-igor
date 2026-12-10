"use client";

import { useMemo, useState } from "react";
import { CalendarRange, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/cn";
import { getProjectZonedParts } from "@/shared/lib/datetime";
import {
  caretAfterDateMask,
  commitDateDisplayInput,
  formatDateDisplay,
  maskDateDisplayInput,
  parseDateDisplay,
} from "@/shared/lib/format-date";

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

const YEAR_SPAN = 80;
const DATE_PLACEHOLDER = "ДД.ММ.ГГГГ";

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function parseISODate(value: string) {
  const iso = parseDateDisplay(value);
  if (!iso) return null;
  const [yearRaw, monthRaw, dayRaw] = iso.split("-");
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  const day = Number(dayRaw);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date;
}

function toISODate(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function addMonths(date: Date, amount: number) {
  return new Date(date.getFullYear(), date.getMonth() + amount, 1);
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function dayTime(date: Date) {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

function buildCalendarDays(month: Date) {
  const first = startOfMonth(month);
  const mondayOffset = (first.getDay() + 6) % 7;
  const gridStart = new Date(first);
  gridStart.setDate(first.getDate() - mondayOffset);

  return Array.from({ length: 42 }, (_, index) => {
    const day = new Date(gridStart);
    day.setDate(gridStart.getDate() + index);
    return day;
  });
}

function buildYearOptions(centerYear: number) {
  const start = centerYear - YEAR_SPAN;
  const end = centerYear + 10;
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

function orderedRange(a: string, b: string): DateRangeValue {
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

function rangesEqual(
  a: DateRangeValue | null | undefined,
  b: DateRangeValue | null | undefined,
) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.start === b.start && a.end === b.end;
}

function rangeSyncKey(value: DateRangeValue | null) {
  return value ? `${value.start}|${value.end}` : "";
}

export type DateRangeValue = {
  start: string;
  end: string;
};

type DateRangePickerProps = {
  id?: string;
  value: DateRangeValue | null;
  onChange: (value: DateRangeValue | null) => void;
  /** Kept for API compatibility; each input uses `ДД.ММ.ГГГГ`. */
  placeholder?: string;
  "aria-label"?: string;
  className?: string;
};

export function DateRangePicker({
  id,
  value,
  onChange,
  "aria-label": ariaLabel,
  className,
}: DateRangePickerProps) {
  const start = value?.start ? parseISODate(value.start) : null;
  const end = value?.end ? parseISODate(value.end) : null;
  const startFormatted = formatDateDisplay(value?.start ?? "");
  const endFormatted = formatDateDisplay(value?.end ?? "");
  const valueKey = rangeSyncKey(value);

  const [open, setOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<Date | null>(null);
  const [focusedSide, setFocusedSide] = useState<"start" | "end" | null>(null);
  const [startText, setStartText] = useState(startFormatted);
  const [endText, setEndText] = useState(endFormatted);
  const [invalidStart, setInvalidStart] = useState(false);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() =>
    startOfMonth(start ?? end ?? new Date()),
  );
  const [syncedKey, setSyncedKey] = useState(valueKey);

  // Adjust local UI state when the controlled value changes externally.
  if (valueKey !== syncedKey) {
    setSyncedKey(valueKey);
    if (focusedSide !== "start") {
      setStartText(startFormatted);
      setInvalidStart(false);
    }
    if (focusedSide !== "end") {
      setEndText(endFormatted);
      setInvalidEnd(false);
    }
    const next = start ?? end;
    if (next && focusedSide == null) setVisibleMonth(startOfMonth(next));
  }

  const shownStart = focusedSide === "start" ? startText : startFormatted;
  const shownEnd = focusedSide === "end" ? endText : endFormatted;

  const days = useMemo(() => buildCalendarDays(visibleMonth), [visibleMonth]);
  const today = useMemo(() => {
    const parts = getProjectZonedParts();
    return new Date(parts.year, parts.month - 1, parts.day);
  }, []);
  const years = useMemo(() => buildYearOptions(today.getFullYear()), [today]);

  const selectingEnd = draftStart != null;
  const rangeStart = selectingEnd ? draftStart : start;
  const rangeEnd = selectingEnd ? null : end;

  const monthValue = String(visibleMonth.getMonth());
  const yearValue = String(visibleMonth.getFullYear());

  function commitRange(next: DateRangeValue | null) {
    if (next) {
      const date = parseISODate(next.start);
      if (date) setVisibleMonth(startOfMonth(date));
      setStartText(formatDateDisplay(next.start));
      setEndText(formatDateDisplay(next.end));
    } else {
      setStartText("");
      setEndText("");
    }
    setInvalidStart(false);
    setInvalidEnd(false);
    if (!rangesEqual(next, value)) onChange(next);
  }

  function resolveOtherIso(side: "start" | "end") {
    if (side === "start") {
      return (
        (value?.end && parseDateDisplay(value.end)) ||
        commitDateDisplayInput(endText) ||
        ""
      );
    }
    return (
      (value?.start && parseDateDisplay(value.start)) ||
      commitDateDisplayInput(startText) ||
      ""
    );
  }

  function applyTypedSide(
    side: "start" | "end",
    raw: string,
    input?: HTMLInputElement,
  ) {
    const caret = input?.selectionStart ?? raw.length;
    const masked = maskDateDisplayInput(raw);
    const nextCaret = caretAfterDateMask(raw, caret, masked);
    if (side === "start") {
      setStartText(masked);
      setInvalidStart(false);
    } else {
      setEndText(masked);
      setInvalidEnd(false);
    }
    if (input) {
      requestAnimationFrame(() => {
        if (document.activeElement === input) {
          input.setSelectionRange(nextCaret, nextCaret);
        }
      });
    }

    const committed = commitDateDisplayInput(masked);
    if (committed === "") return;
    if (committed == null) return;

    const date = parseISODate(committed);
    if (date) setVisibleMonth(startOfMonth(date));

    const otherIso = resolveOtherIso(side);
    const next = otherIso
      ? orderedRange(
          side === "start" ? committed : otherIso,
          side === "start" ? otherIso : committed,
        )
      : { start: committed, end: committed };

    setStartText(formatDateDisplay(next.start));
    setEndText(formatDateDisplay(next.end));
    if (!rangesEqual(next, value)) onChange(next);
  }

  function blurSide(side: "start" | "end") {
    setFocusedSide(null);
    const raw = side === "start" ? startText : endText;
    const committed = commitDateDisplayInput(raw);

    if (committed === "") {
      const otherIso = resolveOtherIso(side);
      if (!otherIso) {
        commitRange(null);
        return;
      }
      commitRange({ start: otherIso, end: otherIso });
      return;
    }

    if (committed == null) {
      if (side === "start") {
        setStartText(startFormatted);
        setInvalidStart(Boolean(raw.trim()) && !value?.start);
      } else {
        setEndText(endFormatted);
        setInvalidEnd(Boolean(raw.trim()) && !value?.end);
      }
      return;
    }

    applyTypedSide(side, formatDateDisplay(committed));
  }

  function pickDay(day: Date) {
    if (!draftStart) {
      setDraftStart(day);
      return;
    }
    const a = dayTime(draftStart);
    const b = dayTime(day);
    const nextStart = a <= b ? draftStart : day;
    const nextEnd = a <= b ? day : draftStart;
    commitRange({ start: toISODate(nextStart), end: toISODate(nextEnd) });
    setDraftStart(null);
    setOpen(false);
  }

  return (
    <div
      className={cn(
        "relative flex h-9 w-full min-w-0 items-center gap-0.5 rounded-md border border-input bg-transparent shadow-xs",
        "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        className,
      )}
      aria-label={ariaLabel}
    >
      <Input
        id={id}
        value={shownStart}
        placeholder={DATE_PLACEHOLDER}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        aria-label="Начало периода"
        aria-invalid={invalidStart || undefined}
        className={cn(
          "h-full min-w-0 flex-1 border-0 bg-transparent px-2.5 shadow-none tabular-nums focus-visible:ring-0",
          invalidStart && "aria-invalid",
        )}
        onFocus={() => {
          setFocusedSide("start");
          setStartText(startFormatted);
          setInvalidStart(false);
        }}
        onChange={(event) =>
          applyTypedSide("start", event.target.value, event.target)
        }
        onBlur={() => blurSide("start")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          blurSide("start");
          (event.target as HTMLInputElement).blur();
        }}
      />
      <span className="shrink-0 text-xs text-muted-foreground" aria-hidden>
        —
      </span>
      <Input
        value={shownEnd}
        placeholder={DATE_PLACEHOLDER}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        aria-label="Конец периода"
        aria-invalid={invalidEnd || undefined}
        className={cn(
          "h-full min-w-0 flex-1 border-0 bg-transparent px-2.5 shadow-none tabular-nums focus-visible:ring-0",
          invalidEnd && "aria-invalid",
        )}
        onFocus={() => {
          setFocusedSide("end");
          setEndText(endFormatted);
          setInvalidEnd(false);
        }}
        onChange={(event) =>
          applyTypedSide("end", event.target.value, event.target)
        }
        onBlur={() => blurSide("end")}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          blurSide("end");
          (event.target as HTMLInputElement).blur();
        }}
      />
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) {
            setDraftStart(null);
            setVisibleMonth(startOfMonth(start ?? end ?? new Date()));
          } else {
            setDraftStart(null);
          }
        }}
      >
        <PopoverTrigger
          aria-label="Открыть календарь"
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="mr-1 size-7 shrink-0 text-muted-foreground hover:text-foreground"
            />
          }
        >
          <CalendarRange className="size-4" aria-hidden />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-[20rem] gap-3 overflow-hidden p-0"
          sideOffset={6}
        >
          <div className="flex items-center gap-2 border-b border-border/70 px-3 py-2.5">
            <Button
              type="button"
              variant="default"
              size="icon-sm"
              aria-label="Предыдущий месяц"
              className="shrink-0"
              onClick={() =>
                setVisibleMonth((current) => addMonths(current, -1))
              }
            >
              <ChevronLeft />
            </Button>

            <div className="grid min-w-0 flex-1 grid-cols-[1.4fr_0.9fr] gap-1.5">
              <Select
                value={monthValue}
                onValueChange={(next) => {
                  if (next == null) return;
                  const month = Number(next);
                  setVisibleMonth(
                    new Date(visibleMonth.getFullYear(), month, 1),
                  );
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Месяц"
                  className="h-8 w-full min-w-0 rounded-[min(var(--radius-md),10px)] border-border bg-background px-2.5 text-xs font-medium shadow-xs"
                >
                  <SelectValue>{MONTHS[visibleMonth.getMonth()]}</SelectValue>
                </SelectTrigger>
                <SelectContent align="start" className="max-h-64 min-w-40">
                  {MONTHS.map((month, index) => (
                    <SelectItem key={month} value={String(index)}>
                      {month}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              <Select
                value={yearValue}
                onValueChange={(next) => {
                  if (next == null) return;
                  const year = Number(next);
                  setVisibleMonth(new Date(year, visibleMonth.getMonth(), 1));
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="Год"
                  className="h-8 w-full min-w-0 rounded-[min(var(--radius-md),10px)] border-border bg-background px-2.5 text-xs font-medium tabular-nums shadow-xs"
                >
                  <SelectValue>{visibleMonth.getFullYear()}</SelectValue>
                </SelectTrigger>
                <SelectContent align="end" className="max-h-64 min-w-24">
                  {years.map((year) => (
                    <SelectItem key={year} value={String(year)}>
                      {year}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              type="button"
              variant="default"
              size="icon-sm"
              aria-label="Следующий месяц"
              className="shrink-0"
              onClick={() =>
                setVisibleMonth((current) => addMonths(current, 1))
              }
            >
              <ChevronRight />
            </Button>
          </div>

          <p className="px-3 pt-2 text-[11px] text-muted-foreground">
            {selectingEnd
              ? "Выберите конец периода или ещё раз этот же день"
              : "Один день — два клика по дате. Период — начало, затем конец"}
          </p>

          <div className="grid grid-cols-7 gap-0.5 px-3 pt-1">
            {WEEKDAYS.map((day) => (
              <div
                key={day}
                className="flex h-8 items-center justify-center text-[11px] font-medium text-muted-foreground"
              >
                {day}
              </div>
            ))}
            {days.map((day) => {
              const inMonth = day.getMonth() === visibleMonth.getMonth();
              const t = dayTime(day);
              const startT = rangeStart ? dayTime(rangeStart) : null;
              const endT = rangeEnd ? dayTime(rangeEnd) : null;
              const isStart = startT != null && t === startT;
              const isEnd = endT != null && t === endT;
              const inRange =
                startT != null && endT != null && t > startT && t < endT;
              const isToday = isSameDay(day, today);
              const isEdge = isStart || isEnd;

              return (
                <button
                  key={day.toISOString()}
                  type="button"
                  onClick={() => pickDay(day)}
                  className={cn(
                    "relative flex size-8 items-center justify-center rounded-[min(var(--radius-md),10px)] text-sm transition-colors",
                    !inMonth && "text-muted-foreground/40",
                    inMonth &&
                      !isEdge &&
                      !inRange &&
                      "text-foreground hover:bg-muted",
                    inRange && "rounded-none bg-primary/10 text-foreground",
                    isToday && !isEdge && "ring-1 ring-primary/35 ring-inset",
                    isEdge &&
                      "bg-primary font-medium text-primary-foreground hover:bg-primary/90",
                    isStart &&
                      endT != null &&
                      startT !== endT &&
                      "rounded-r-none",
                    isEnd &&
                      startT != null &&
                      startT !== endT &&
                      "rounded-l-none",
                  )}
                >
                  {day.getDate()}
                </button>
              );
            })}
          </div>

          <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-3 py-2.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground"
              onClick={() => {
                commitRange(null);
                setDraftStart(null);
                setOpen(false);
              }}
            >
              Очистить
            </Button>
            <div className="flex items-center gap-1">
              {draftStart ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:bg-muted"
                  onClick={() => {
                    const iso = toISODate(draftStart);
                    commitRange({ start: iso, end: iso });
                    setDraftStart(null);
                    setOpen(false);
                  }}
                >
                  Только этот день
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-primary hover:bg-primary/10 hover:text-primary"
                onClick={() => {
                  const iso = toISODate(today);
                  commitRange({ start: iso, end: iso });
                  setDraftStart(null);
                  setVisibleMonth(startOfMonth(today));
                  setOpen(false);
                }}
              >
                Сегодня
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
