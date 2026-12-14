import { useMemo, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import {
  ClearableFilter,
  FilterValueLabel,
  filterClearPadClass,
  filterControlClass,
} from "@/shared/ui/filter-controls";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";

/** The «Все» choice of a DDS filter. */
export const DDS_FILTER_ALL = "__all";

export type DdsFilterOption = { id: string; name: string };

/** Compact «все» select of the DDS views with a reset cross of its own. */
export function DdsFilterSelect({
  label,
  value,
  options,
  onChange,
  className = "w-[180px]",
}: {
  label: string;
  value: string;
  options: readonly DdsFilterOption[];
  onChange: (value: string) => void;
  /** Width of the control in its layout; a filter bar takes a fixed one. */
  className?: string;
}) {
  const selected = useMemo(() => {
    if (value === DDS_FILTER_ALL) return "все";
    return options.find((option) => option.id === value)?.name ?? "все";
  }, [value, options]);

  return (
    <ClearableFilter
      label={label}
      active={value !== DDS_FILTER_ALL}
      onClear={() => onChange(DDS_FILTER_ALL)}
      className={className}
    >
      <Select
        value={value}
        onValueChange={(next) => {
          if (next == null) return;
          onChange(String(next));
        }}
      >
        <SelectTrigger
          size="sm"
          className={cn(filterControlClass, "px-2.5")}
          aria-label={label}
        >
          <SelectValue>
            <FilterValueLabel label={label} value={selected} />
          </SelectValue>
        </SelectTrigger>
        <SelectContent searchable={options.length > 8}>
          <SelectItem value={DDS_FILTER_ALL}>Все</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ClearableFilter>
  );
}

/**
 * Compact multi-select dropdown for DDS / finance filters. Empty `values`
 * means «все» (no constraint). Supports search on long lists, «Выбрать все» /
 * «Сбросить», and a one-click clear cross on the trigger.
 */
export function DdsMultiFilterSelect({
  label,
  values,
  options,
  onChange,
  className = "w-[180px]",
  triggerClassName,
  showLabelPrefix = true,
  allLabel = "все",
}: {
  label: string;
  values: readonly string[];
  options: readonly DdsFilterOption[];
  onChange: (values: string[]) => void;
  className?: string;
  triggerClassName?: string;
  showLabelPrefix?: boolean;
  allLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const selectedSet = useMemo(() => new Set(values), [values]);
  const selectedNames = useMemo(() => {
    if (values.length === 0) return [];
    const byId = new Map(options.map((option) => [option.id, option.name]));
    return values.map((id) => byId.get(id) ?? id);
  }, [options, values]);

  const summary = useMemo(() => {
    if (values.length === 0) return allLabel;
    if (values.length === 1) return selectedNames[0] ?? allLabel;
    return `Выбрано: ${values.length}`;
  }, [values.length, selectedNames, allLabel]);

  const searchable = options.length > 8;
  const visibleOptions = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return options;
    return options.filter((option) =>
      option.name.toLowerCase().includes(trimmed),
    );
  }, [options, query]);

  const allVisibleSelected =
    visibleOptions.length > 0 &&
    visibleOptions.every((option) => selectedSet.has(option.id));

  function toggleOption(id: string) {
    if (selectedSet.has(id)) {
      onChange(values.filter((item) => item !== id));
    } else {
      onChange([...values, id]);
    }
  }

  function selectAllVisible() {
    const merged = new Set(values);
    for (const option of visibleOptions) merged.add(option.id);
    onChange([...merged]);
  }

  const active = values.length > 0;

  return (
    <ClearableFilter
      label={label}
      active={active}
      onClear={() => onChange([])}
      className={className}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger
          aria-label={label}
          title={selectedNames.length > 0 ? selectedNames.join(", ") : label}
          render={
            <Button
              type="button"
              variant="outline"
              className={cn(
                filterControlClass,
                "justify-between gap-1.5 px-2.5 font-normal shadow-xs",
                active && filterClearPadClass,
                triggerClassName,
              )}
            />
          }
        >
          {showLabelPrefix ? (
            <FilterValueLabel label={label} value={summary} />
          ) : (
            <span className="min-w-0 truncate">{summary}</span>
          )}
          {active ? null : (
            <ChevronDown className="size-4 shrink-0 opacity-50" aria-hidden />
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-[240px] gap-2 p-2"
        >
          {searchable ? (
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск…"
                aria-label={`Поиск: ${label}`}
                className="h-7 pl-7 text-xs"
              />
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5 text-[11px]">
            <button
              type="button"
              className="font-medium text-primary transition-colors hover:text-primary/80 disabled:pointer-events-none disabled:opacity-40"
              disabled={visibleOptions.length === 0 || allVisibleSelected}
              onClick={selectAllVisible}
            >
              Выбрать все
            </button>
            <button
              type="button"
              className="text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              disabled={!active}
              onClick={() => onChange([])}
            >
              Сбросить
            </button>
          </div>

          <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto pr-0.5">
            {visibleOptions.length === 0 ? (
              <p className="px-2 py-2 text-center text-xs text-muted-foreground">
                Ничего не найдено
              </p>
            ) : (
              visibleOptions.map((option) => {
                const checked = selectedSet.has(option.id);
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={checked}
                    onClick={() => toggleOption(option.id)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground",
                      checked && "font-medium",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border",
                        checked
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-muted-foreground/40 bg-background",
                      )}
                      aria-hidden
                    >
                      {checked ? <Check className="size-2.5" /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {option.name}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
    </ClearableFilter>
  );
}
