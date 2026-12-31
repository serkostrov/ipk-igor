import { useState, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { cn } from "@/shared/lib/cn";
import { formatDateDisplay } from "@/shared/lib/format-date";

export const filterControlClass =
  "box-border h-8 max-h-8 min-h-8 w-full min-w-0 overflow-hidden py-0 text-sm leading-none";

/** Keeps an input's text from running under the clear cross. */
export const filterClearPadClass = "pr-7";

/** «Clear» cross of a filter control; place it inside a positioned parent. */
export function FilterClearButton({
  label,
  onClear,
}: {
  /** Filter name for the assistive label. */
  label: string;
  onClear: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Сбросить фильтр «${label}»`}
      title="Сбросить"
      className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={onClear}
    >
      <X className="size-3.5" aria-hidden />
    </button>
  );
}

/**
 * Filter control with a «clear» cross while the filter has a value. In a
 * select trigger the cross takes the place of the chevron; an input needs
 * `filterClearPadClass`.
 */
export function ClearableFilter({
  label,
  active,
  onClear,
  className,
  children,
}: {
  label: string;
  active: boolean;
  onClear: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      title={active ? label : undefined}
      className={cn(
        "relative h-8 max-h-8 min-h-8 min-w-0",
        active &&
          "[&>[data-slot=select-trigger]>svg:last-of-type]:hidden [&>[data-slot=select-trigger]]:pr-7 [&_[data-slot=popover-trigger]>svg:last-of-type]:hidden [&_[data-slot=popover-trigger]]:pr-7 [&_[aria-label^=Убрать]]:hidden [&_[aria-label='Открыть календарь']]:hidden",
        className,
      )}
    >
      {children}
      {active ? <FilterClearButton label={label} onClear={onClear} /> : null}
    </div>
  );
}

function isEmptyFilterDisplay(value: ReactNode) {
  if (value == null || value === "") return true;
  if (typeof value !== "string") return false;
  const text = value.trim().toLowerCase();
  return text.length === 0 || text === "все";
}

/** Filter title inside an empty control; the value once the filter is set. */
export function FilterValueLabel({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  if (isEmptyFilterDisplay(value)) {
    return (
      <span className="min-w-0 truncate text-muted-foreground">{label}</span>
    );
  }
  return (
    <span className="min-w-0 truncate" title={label}>
      {value}
    </span>
  );
}

function formatDateRangeFilterLabel(from: string, to: string) {
  const fromLabel = formatDateDisplay(from.trim());
  const toLabel = formatDateDisplay(to.trim());
  if (fromLabel && toLabel && from.trim() === to.trim()) return fromLabel;
  if (fromLabel && toLabel) return `${fromLabel} — ${toLabel}`;
  if (fromLabel) return `от ${fromLabel}`;
  if (toLabel) return `до ${toLabel}`;
  return "все";
}

/** Compact date range: same footprint as other filters, pickers in a popover. */
export function DateRangeFilterControl({
  id,
  label,
  from,
  to,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  from: string;
  to: string;
  min?: string;
  max?: string;
  onChange: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const summary = formatDateRangeFilterLabel(from, to);
  const active = Boolean(from.trim() || to.trim());

  return (
    <ClearableFilter
      label={label}
      active={active}
      onClear={() => onChange("", "")}
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          id={id}
          aria-label={`Фильтр: ${label}`}
          render={
            <Button
              type="button"
              variant="outline"
              className={cn(
                filterControlClass,
                "justify-between gap-1.5 px-2.5 font-normal shadow-xs",
              )}
            />
          }
        >
          <FilterValueLabel label={label} value={summary} />
          {active ? null : (
            <ChevronDown className="size-4 shrink-0 opacity-50" aria-hidden />
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-[16.5rem] gap-3 p-3"
          sideOffset={6}
        >
          <div>
            <p className="text-xs font-medium text-foreground">{label}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Один день или период от — до
            </p>
          </div>
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">От</span>
              <DatePicker
                id={`${id}-from`}
                value={from}
                placeholder="Не задано"
                aria-label={`${label}: от`}
                className="h-8"
                min={min}
                max={to || max}
                onChange={(next) => onChange(next, to)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[11px] text-muted-foreground">До</span>
              <DatePicker
                id={`${id}-to`}
                value={to}
                placeholder="Не задано"
                aria-label={`${label}: до`}
                className="h-8"
                min={from || min}
                max={max}
                onChange={(next) => onChange(from, next)}
              />
            </div>
          </div>
          {active ? (
            <button
              type="button"
              className="self-start text-xs font-medium text-primary transition-colors hover:text-primary/80"
              onClick={() => onChange("", "")}
            >
              Сбросить
            </button>
          ) : null}
        </PopoverContent>
      </Popover>
    </ClearableFilter>
  );
}
