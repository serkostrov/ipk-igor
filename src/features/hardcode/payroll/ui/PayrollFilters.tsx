import { Search, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  ClearableFilter,
  DateRangeFilterControl,
  FilterValueLabel,
  filterClearPadClass,
  filterControlClass,
} from "@/shared/ui/filter-controls";
import { FilterPill } from "@/shared/ui/filter-pill";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/cn";
import {
  EMPTY_PAYROLL_DAY_RANGE,
  PAYROLL_FILTER_ALL,
  PAYROLL_GROUP_BY_OPTIONS,
  payrollDayRangeActive,
  type PayrollDayRange,
  type PayrollGroupBy,
  type PayrollViewFilters,
} from "../lib/view";
import { PAYROLL_TIMESHEET_STATUSES } from "../model/labels";

type FilterOption = { id: string; name: string };

export function PayrollFilters({
  filters,
  showDayFilter,
  showDeviationPills,
  showStatusFilter,
  dayRange,
  legalOptions,
  departmentOptions,
  roleOptions,
  staffOptions,
  deviationCount,
  totalCount,
  onFiltersChange,
  onDayRangeChange,
}: {
  filters: PayrollViewFilters;
  showDayFilter: boolean;
  showDeviationPills: boolean;
  showStatusFilter: boolean;
  dayRange: PayrollDayRange;
  legalOptions: FilterOption[];
  departmentOptions: FilterOption[];
  roleOptions: FilterOption[];
  staffOptions: FilterOption[];
  deviationCount: number;
  totalCount: number;
  onFiltersChange: (next: PayrollViewFilters) => void;
  onDayRangeChange: (next: PayrollDayRange) => void;
}) {
  const patch = (partial: Partial<PayrollViewFilters>) =>
    onFiltersChange({ ...filters, ...partial });
  const hasFilters =
    Boolean(filters.search.trim()) ||
    filters.legalId !== PAYROLL_FILTER_ALL ||
    filters.departmentId !== PAYROLL_FILTER_ALL ||
    filters.roleId !== PAYROLL_FILTER_ALL ||
    filters.staffKind !== PAYROLL_FILTER_ALL ||
    filters.status !== PAYROLL_FILTER_ALL ||
    (showDeviationPills && filters.deviationsOnly) ||
    payrollDayRangeActive(dayRange);

  return (
    <div className="grid gap-3 rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filters.search}
            placeholder="Поиск по ФИО, роли или отделу"
            aria-label="Поиск сотрудников"
            className={cn(filterControlClass, filterClearPadClass, "pl-8")}
            onChange={(event) => patch({ search: event.target.value })}
          />
        </div>
        {showDeviationPills ? (
          <>
            <FilterPill
              label="Все"
              count={totalCount}
              active={!filters.deviationsOnly}
              onClick={() => patch({ deviationsOnly: false })}
            />
            <FilterPill
              label="С отклонениями"
              count={deviationCount}
              active={filters.deviationsOnly}
              onClick={() => patch({ deviationsOnly: true })}
            />
          </>
        ) : null}
        {hasFilters ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => {
              onFiltersChange({
                search: "",
                legalId: PAYROLL_FILTER_ALL,
                departmentId: PAYROLL_FILTER_ALL,
                roleId: PAYROLL_FILTER_ALL,
                staffKind: PAYROLL_FILTER_ALL,
                status: PAYROLL_FILTER_ALL,
                deviationsOnly: false,
              });
              onDayRangeChange(EMPTY_PAYROLL_DAY_RANGE);
            }}
          >
            <X className="size-3.5" />
            Сбросить
          </Button>
        ) : null}
      </div>

      <div className="grid gap-2">
        <div className="text-xs font-medium text-muted-foreground">Фильтры</div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          <PayrollFilterSelect
            label="Юрлицо"
            value={filters.legalId}
            options={legalOptions}
            onChange={(legalId) =>
              patch({
                legalId,
                departmentId:
                  legalId === filters.legalId
                    ? filters.departmentId
                    : PAYROLL_FILTER_ALL,
              })
            }
          />
          <PayrollFilterSelect
            label="Отдел"
            value={filters.departmentId}
            options={departmentOptions}
            onChange={(departmentId) => patch({ departmentId })}
          />
          <PayrollFilterSelect
            label="Роль"
            value={filters.roleId}
            options={roleOptions}
            onChange={(roleId) => patch({ roleId })}
          />
          <PayrollFilterSelect
            label="Вид персонала"
            value={filters.staffKind}
            options={staffOptions}
            onChange={(staffKind) => patch({ staffKind })}
          />
          {showStatusFilter ? (
            <PayrollFilterSelect
              label="Статус"
              value={filters.status}
              options={Object.entries(PAYROLL_TIMESHEET_STATUSES).map(
                ([id, name]) => ({ id, name }),
              )}
              onChange={(status) => patch({ status })}
            />
          ) : null}
          {showDayFilter ? (
            <DateRangeFilterControl
              id="payroll-day-range"
              label="Дни"
              from={dayRange.from}
              to={dayRange.to}
              onChange={(from, to) => {
                if (from && !to) {
                  onDayRangeChange({ from, to: from });
                  return;
                }
                if (to && !from) {
                  onDayRangeChange({ from: to, to });
                  return;
                }
                onDayRangeChange({ from, to });
              }}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function PayrollGroupBySwitch({
  groupBy,
  onGroupByChange,
}: {
  groupBy: PayrollGroupBy;
  onGroupByChange: (next: PayrollGroupBy) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Группировка табеля"
      className="inline-flex w-fit max-w-full flex-wrap gap-0.5 rounded-lg bg-muted p-0.5"
    >
      {PAYROLL_GROUP_BY_OPTIONS.map((option) => {
        const active = groupBy === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            className={cn(
              "h-7 rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
            onClick={() => onGroupByChange(option.id)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function PayrollFilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: FilterOption[];
  onChange: (value: string) => void;
}) {
  const selected =
    value === PAYROLL_FILTER_ALL
      ? "Все"
      : (options.find((option) => option.id === value)?.name ?? "Все");
  return (
    <ClearableFilter
      label={label}
      active={value !== PAYROLL_FILTER_ALL}
      onClear={() => onChange(PAYROLL_FILTER_ALL)}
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
          <SelectItem value={PAYROLL_FILTER_ALL}>Все</SelectItem>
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
