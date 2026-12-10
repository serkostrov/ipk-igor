"use client";

import { useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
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

function isIsoInRange(iso: string, min?: string, max?: string) {
  if (min && iso < min) return false;
  if (max && iso > max) return false;
  return true;
}

type DatePickerProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  "aria-label"?: string;
  className?: string;
  disabled?: boolean;
  /** Inclusive min `YYYY-MM-DD` — earlier days are not selectable. */
  min?: string;
  /** Inclusive max `YYYY-MM-DD` — later days are not selectable. */
  max?: string;
};

export function DatePicker({
  id,
  value,
  onChange,
  placeholder = "ДД.ММ.ГГГГ",
  "aria-label": ariaLabel,
  className,
  disabled = false,
  min,
  max,
}: DatePickerProps) {
  const selected = parseISODate(value);
  const formatted = formatDateDisplay(value);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(formatted);
  const [invalid, setInvalid] = useState(false);
  const [visibleMonth, setVisibleMonth] = useState(() =>
    startOfMonth(selected ?? new Date()),
  );
  const [syncedValue, setSyncedValue] = useState(value);

  // Adjust local UI state when the controlled value changes externally.
  if (value !== syncedValue) {
    setSyncedValue(value);
    if (!focused) {
      setDraft(formatted);
      setInvalid(false);
      if (selected) setVisibleMonth(startOfMonth(selected));
    }
  }

  const shown = focused ? draft : formatted;

  const days = useMemo(() => buildCalendarDays(visibleMonth), [visibleMonth]);
  const today = useMemo(() => {
    const parts = getProjectZonedParts();
    return new Date(parts.year, parts.month - 1, parts.day);
  }, []);
  const years = useMemo(() => buildYearOptions(today.getFullYear()), [today]);

  const monthValue = String(visibleMonth.getMonth());
  const yearValue = String(visibleMonth.getFullYear());

  function applyIso(iso: string, close = false) {
    if (iso && !isIsoInRange(iso, min, max)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(formatDateDisplay(iso));
    if (iso) {
      const date = parseISODate(iso);
      if (date) setVisibleMonth(startOfMonth(date));
    }
    if (iso !== value) onChange(iso);
    if (close) setOpen(false);
  }

  function handleDraftChange(input: HTMLInputElement) {
    const nextRaw = input.value;
    const caret = input.selectionStart ?? nextRaw.length;
    const next = maskDateDisplayInput(nextRaw);
    const nextCaret = caretAfterDateMask(nextRaw, caret, next);
    setDraft(next);
    setInvalid(false);
    requestAnimationFrame(() => {
      if (document.activeElement === input) {
        input.setSelectionRange(nextCaret, nextCaret);
      }
    });
    const committed = commitDateDisplayInput(next);
    if (committed === "") {
      if (value) onChange("");
      return;
    }
    if (committed == null) return;
    if (!isIsoInRange(committed, min, max)) {
      setInvalid(true);
      return;
    }
    const date = parseISODate(committed);
    if (date) setVisibleMonth(startOfMonth(date));
    if (committed !== value) onChange(committed);
  }

  function handleDraftBlur() {
    setFocused(false);
    const committed = commitDateDisplayInput(draft);
    if (committed === "") {
      setDraft("");
      setInvalid(false);
      if (value) onChange("");
      return;
    }
    if (committed == null || !isIsoInRange(committed, min, max)) {
      setDraft(formatted);
      setInvalid(Boolean(draft.trim()) && !formatted);
      return;
    }
    applyIso(committed);
  }

  return (
    <div
      className={cn("relative flex h-9 w-full min-w-0 items-center", className)}
    >
      <Input
        id={id}
        value={shown}
        disabled={disabled}
        placeholder={placeholder}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        className={cn("pr-9 tabular-nums", invalid && "aria-invalid")}
        onFocus={() => {
          setFocused(true);
          setDraft(formatted);
          setInvalid(false);
        }}
        onChange={(event) => handleDraftChange(event.target)}
        onBlur={handleDraftBlur}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          handleDraftBlur();
          (event.target as HTMLInputElement).blur();
        }}
      />
      <Popover
        open={disabled ? false : open}
        onOpenChange={(next) => {
          if (disabled) return;
          setOpen(next);
          if (next) {
            setVisibleMonth(startOfMonth(selected ?? new Date()));
          }
        }}
      >
        <PopoverTrigger
          disabled={disabled}
          aria-label="Открыть календарь"
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              className="absolute top-1/2 right-1 size-7 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            />
          }
        >
          <CalendarDays className="size-4" aria-hidden />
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
              const isSelected = selected ? isSameDay(day, selected) : false;
              const isToday = isSameDay(day, today);
              const iso = toISODate(day);
              const outOfRange = !isIsoInRange(iso, min, max);

              return (
                <button
                  key={day.toISOString()}
                  type="button"
                  disabled={outOfRange}
                  onClick={() => {
                    if (outOfRange) return;
                    applyIso(iso, true);
                  }}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-[min(var(--radius-md),10px)] text-sm transition-colors",
                    !inMonth && "text-muted-foreground/40",
                    inMonth &&
                      !isSelected &&
                      !outOfRange &&
                      "text-foreground hover:bg-muted",
                    outOfRange && "cursor-not-allowed text-muted-foreground/35",
                    isToday &&
                      !isSelected &&
                      "ring-1 ring-primary/35 ring-inset",
                    isSelected &&
                      "bg-primary font-medium text-primary-foreground hover:bg-primary/90",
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
                applyIso("", true);
              }}
            >
              Очистить
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-primary hover:bg-primary/10 hover:text-primary"
              disabled={!isIsoInRange(toISODate(today), min, max)}
              onClick={() => {
                const next = toISODate(today);
                if (!isIsoInRange(next, min, max)) return;
                applyIso(next, true);
              }}
            >
              Сегодня
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
