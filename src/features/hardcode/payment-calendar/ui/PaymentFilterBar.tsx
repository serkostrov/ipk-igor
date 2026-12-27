import { Search, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  ClearableFilter,
  DateRangeFilterControl,
  FilterValueLabel,
  filterControlClass,
} from "@/shared/ui/filter-controls";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/cn";
import { STATUS_ORDER, STATUS_VIEW } from "../model/labels";
import type {
  PaymentCalendarFilters,
  PaymentStatus,
  RecordRef,
} from "../model/types";

const ALL = "__all__";

function RefFilter({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  options: readonly RecordRef[];
  onChange: (value: string | null) => void;
}) {
  const selected = options.find((option) => option.id === value);
  return (
    <ClearableFilter
      label={label}
      active={value != null}
      onClear={() => onChange(null)}
    >
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? null : String(next))}
      >
        <SelectTrigger
          id={id}
          size="sm"
          className={filterControlClass}
          aria-label={`Фильтр: ${label}`}
        >
          <SelectValue>
            <FilterValueLabel label={label} value={selected?.name ?? "все"} />
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>Все</SelectItem>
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

/** Filter bar in the style of the DDS entity table. */
export function PaymentFilterBar({
  filters,
  legalOptions,
  counterpartyOptions,
  contractOptions,
  stageOptions,
  showReferenceFilters,
  statusCounts,
  onChange,
  onReset,
}: {
  filters: PaymentCalendarFilters;
  legalOptions: readonly RecordRef[];
  counterpartyOptions: readonly RecordRef[];
  contractOptions: readonly RecordRef[];
  stageOptions: readonly RecordRef[];
  showReferenceFilters: boolean;
  statusCounts?: Record<PaymentStatus, number>;
  onChange: (patch: Partial<PaymentCalendarFilters>) => void;
  onReset: () => void;
}) {
  const hasActive =
    filters.search.trim() !== "" ||
    filters.dateFrom !== "" ||
    filters.dateTo !== "" ||
    (showReferenceFilters &&
      (filters.legalId != null ||
        filters.counterpartyId != null ||
        filters.contractId != null ||
        filters.stageId != null)) ||
    (statusCounts != null && filters.status != null);

  return (
    <div className="grid shrink-0 grid-cols-2 items-center gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
      <div className="relative col-span-2 h-8">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          id="payment-calendar-search"
          value={filters.search}
          onChange={(event) => onChange({ search: event.target.value })}
          placeholder="Поиск"
          aria-label="Поиск по календарю"
          className={cn(
            filterControlClass,
            "absolute inset-0 box-border py-0 pl-8 leading-none md:text-sm",
          )}
        />
      </div>
      <DateRangeFilterControl
        id="payment-calendar-period"
        label="Период"
        from={filters.dateFrom}
        to={filters.dateTo}
        onChange={(dateFrom, dateTo) => onChange({ dateFrom, dateTo })}
      />
      {showReferenceFilters ? (
        <>
          <RefFilter
            id="payment-calendar-legal"
            label="Юрлицо"
            value={filters.legalId}
            options={legalOptions}
            onChange={(legalId) => onChange({ legalId })}
          />
          <RefFilter
            id="payment-calendar-counterparty"
            label="Контрагент"
            value={filters.counterpartyId}
            options={counterpartyOptions}
            onChange={(counterpartyId) => onChange({ counterpartyId })}
          />
          <RefFilter
            id="payment-calendar-contract"
            label="Договор"
            value={filters.contractId}
            options={contractOptions}
            onChange={(contractId) => onChange({ contractId, stageId: null })}
          />
          <RefFilter
            id="payment-calendar-stage"
            label="Этап"
            value={filters.stageId}
            options={stageOptions}
            onChange={(stageId) => onChange({ stageId })}
          />
        </>
      ) : null}
      {statusCounts ? (
        <ClearableFilter
          label="Статус"
          active={filters.status != null}
          onClear={() => onChange({ status: null })}
        >
          <Select
            value={filters.status ?? ALL}
            onValueChange={(next) =>
              onChange({
                status: STATUS_ORDER.find((status) => status === next) ?? null,
              })
            }
          >
            <SelectTrigger
              id="payment-calendar-status"
              size="sm"
              className={filterControlClass}
              aria-label="Фильтр: Статус"
            >
              <SelectValue>
                <FilterValueLabel
                  label="Статус"
                  value={
                    filters.status ? STATUS_VIEW[filters.status].label : "все"
                  }
                />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Все</SelectItem>
              {STATUS_ORDER.map((status) => (
                <SelectItem key={status} value={status}>
                  {STATUS_VIEW[status].label} ({statusCounts[status]})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ClearableFilter>
      ) : null}
      {hasActive ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-self-start text-muted-foreground"
          onClick={onReset}
        >
          <X className="size-3.5" aria-hidden />
          Сбросить
        </Button>
      ) : null}
    </div>
  );
}
