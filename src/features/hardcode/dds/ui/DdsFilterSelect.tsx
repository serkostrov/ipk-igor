import { useMemo } from "react";
import { cn } from "@/shared/lib/cn";
import {
  ClearableFilter,
  FilterValueLabel,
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
}: {
  label: string;
  value: string;
  options: readonly DdsFilterOption[];
  onChange: (value: string) => void;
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
      className="w-[180px]"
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
