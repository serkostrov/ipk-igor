import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { useCallback, useMemo, type ComponentProps } from "react";
import { Search, X } from "lucide-react";
import {
  canField,
  canTab,
  retainVisibleEntityRecords,
  useCurrentRole,
  useDisplayValueContext,
  type Role,
} from "@/entities/access";
import { Button } from "@/shared/ui/button";
import {
  ClearableFilter,
  DateRangeFilterControl,
  FilterClearButton,
  FilterValueLabel,
  filterClearPadClass,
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
import {
  collectBrowseFilterPrerequisiteRecordIds,
  collectDistinctBrowseFilterValueIds,
  ENTITY_CREATED_AT_FILTER_ID,
  formatEntityFieldFilesSummary,
  formatEntityPeriodDisplay,
  formatRecordFieldValue,
  getEntityCreatedAtLabel,
  getEntityFieldDisplayName,
  getEntityFieldTabId,
  getEntityRelationTargetId,
  getRecordFieldIds,
  getRecordFieldNumber,
  getRelationRecordOptions,
  isEntityCreatedAtFilterEnabled,
  isEntityFieldManualInputEnabled,
  isEntityNameField,
  isRoleConfigurableTab,
  isEntityNumericFieldType,
  ListSelect,
  normalizeEntityDecimalInput,
  parseEntityDecimal,
  parseEntityListValueIds,
  parseEntityPeriod,
  parseEntityRelationIds,
  RelationSelect,
  resolveBrowseFilterRelationTargetEntity,
  resolveEntityComputedManualEditField,
  resolveEntityLookupStoredEditField,
  resolveEntityFieldSource,
  resolveEntityListFieldOptions,
  resolveEntityListFieldPresentation,
  resolveEntityLookupTarget,
  resolveRecordFieldCells,
  retainBrowseFilterOptionIds,
  serializeEntityListValueIds,
  serializeEntityRelationIds,
  useEnsureRecordsByIds,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import {
  formatDatetimeDisplay,
  getLocalTimestampParts,
} from "@/shared/lib/format-date";
import { excludePaymentRegistryPaidStatusOptions } from "@/features/hardcode";

/** Fields the role must not see in tables, search, or filters. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function roleHiddenFieldIds(
  role: Role | null | undefined,
  entity: Entity,
): Set<string> {
  const hidden = new Set<string>();
  for (const field of entity.fields) {
    const tabId = getEntityFieldTabId(field);
    const tab = entity.tabs.find((item) => item.id === tabId);
    if (
      !canField(role, entity.id, field.id, "view") ||
      (tab &&
        isRoleConfigurableTab(tab) &&
        !canTab(role, entity.id, tab.id, "view"))
    ) {
      hidden.add(field.id);
    }
  }
  return hidden;
}

/** Fields shown in the browse filter bar (`showInFilters`, excluding name). */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function getEntityBrowseFilterFields(
  entity: Entity,
  role?: Role | null,
): EntityField[] {
  const hidden = role ? roleHiddenFieldIds(role, entity) : null;
  return entity.fields.filter(
    (field) =>
      field.showInFilters !== false &&
      !isEntityNameField(field) &&
      !hidden?.has(field.id),
  );
}

/** Drop fields the user hid in personal browse-filter prefs. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function applyHiddenBrowseFilterFields(
  fields: readonly EntityField[],
  hiddenFilterFieldIds?: ReadonlySet<string> | null,
): EntityField[] {
  if (!hiddenFilterFieldIds || hiddenFilterFieldIds.size === 0) {
    return [...fields];
  }
  return fields.filter((field) => !hiddenFilterFieldIds.has(field.id));
}

/**
 * Field that drives the filter control (lookups inherit the target field type).
 * Manual-input lookups reuse the same stand-in as the form editor.
 */
function resolveBrowseFilterSource(
  entity: Entity,
  field: EntityField,
  entities: Entity[],
): { entity: Entity; field: EntityField } | null {
  if (field.type !== "lookup") return { entity, field };

  if (isEntityFieldManualInputEnabled(field)) {
    const editField = resolveEntityComputedManualEditField(
      entity,
      field,
      entities,
    );
    if (editField) {
      const target = resolveEntityLookupTarget(entity, field, entities);
      return { entity: target?.entity ?? entity, field: editField };
    }
  }

  return resolveEntityFieldSource(entity, field, entities);
}

/**
 * Stored / looked-up raw strings used by range and boolean filters.
 * When auto lookup cells are empty, falls back to a manual override on the host.
 */
function getBrowseFilterRawValues(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string[] {
  if (field.type !== "lookup") return [record.values[field.id] ?? ""];

  const fromCells = resolveRecordFieldCells(ctx, entity, record, field)
    .map((cell) => cell.record.values[cell.field.id] ?? "")
    .filter((raw) => raw.trim().length > 0);
  if (fromCells.length > 0) return fromCells;

  const storedField = resolveEntityLookupStoredEditField(
    entity,
    field,
    ctx.entities ?? [],
  );
  const stored = (record.values[field.id] ?? "").trim();
  if (storedField && stored) return [stored];
  if (!isEntityFieldManualInputEnabled(field)) return [];
  const editField = resolveEntityComputedManualEditField(
    entity,
    field,
    ctx.entities ?? [],
  );
  if (!editField) return [];
  return stored ? [stored] : [];
}

export const ENTITY_FILTER_ALL_OPTION = "__all__";

export type EntityFieldFilter =
  | { kind: "text"; query: string }
  | { kind: "boolean"; value: string }
  | { kind: "list"; optionIds: string[] }
  | { kind: "number"; from: string; to: string }
  | { kind: "datetime"; from: string; to: string }
  | { kind: "period"; from: string; to: string };

export type EntityFiltersState = Record<string, EntityFieldFilter>;

/** Selected ids for a list/relation browse filter. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function getEntityFilterListOptionIds(
  filter: EntityFieldFilter | undefined,
): string[] {
  if (!filter || filter.kind !== "list") return [];
  return filter.optionIds.map((id) => id.trim()).filter((id) => id.length > 0);
}

function fieldSearchText(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
) {
  const raw = record.values[field.id] ?? "";
  if (field.type === "boolean") {
    if (raw === "true") return "да true";
    if (raw === "false") return "нет false";
    return "";
  }
  if (field.type === "file") {
    const summary = formatEntityFieldFilesSummary(raw);
    return summary === "—" ? "" : summary;
  }
  if (field.type === "datetime") {
    const display = formatDatetimeDisplay(raw);
    return `${raw} ${display}`.trim();
  }
  if (field.type === "period") {
    const display = formatEntityPeriodDisplay(raw);
    return display === "—" ? "" : display;
  }
  const display = formatRecordFieldValue(ctx, entity, record, field);
  return display === "—" ? "" : display;
}

// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function recordMatchesSearch(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  search: string,
  hiddenFieldIds?: ReadonlySet<string>,
) {
  const query = search.trim().toLowerCase();
  if (!query) return true;

  return entity.fields.some((field) => {
    if (hiddenFieldIds?.has(field.id)) return false;
    return fieldSearchText(ctx, entity, record, field)
      .toLowerCase()
      .includes(query);
  });
}

function extractDatePart(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed.replace(" ", "T"));
  return match?.[1] ?? "";
}

function extractCreatedAtDatePart(value: string) {
  const parts = getLocalTimestampParts(value);
  if (parts?.date) return parts.date;
  return extractDatePart(value);
}

// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function isEntityFilterActive(filter: EntityFieldFilter | undefined) {
  if (!filter) return false;
  if (filter.kind === "text") return filter.query.trim().length > 0;
  if (filter.kind === "boolean") return filter.value.length > 0;
  if (filter.kind === "list")
    return getEntityFilterListOptionIds(filter).length > 0;
  return filter.from.trim().length > 0 || filter.to.trim().length > 0;
}

function recordMatchesCreatedAtFilter(
  record: EntityRecord,
  filter: EntityFieldFilter | undefined,
) {
  if (!filter || filter.kind !== "datetime" || !isEntityFilterActive(filter)) {
    return true;
  }
  const raw = record.createdAt?.trim() ?? "";
  if (!raw) return false;
  const date = extractCreatedAtDatePart(raw);
  if (!date) return false;
  if (filter.from && date < filter.from) return false;
  if (filter.to && date > filter.to) return false;
  return true;
}

// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function recordMatchesFilters(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  fields: EntityField[],
  filters: EntityFiltersState,
) {
  const fieldsMatch = fields.every((field) => {
    const filter = filters[field.id];
    if (!filter || !isEntityFilterActive(filter)) return true;

    if (filter.kind === "boolean") {
      return getBrowseFilterRawValues(ctx, entity, record, field).some(
        (raw) => raw === filter.value,
      );
    }

    if (filter.kind === "list") {
      // Covers list / relation / belonging and lookups of those kinds.
      const selected = new Set(getEntityFilterListOptionIds(filter));
      if (selected.size === 0) return true;
      return getRecordFieldIds(ctx, entity, record, field).some((id) =>
        selected.has(id),
      );
    }

    if (filter.kind === "datetime") {
      return getBrowseFilterRawValues(ctx, entity, record, field).some(
        (raw) => {
          const date = extractDatePart(raw);
          if (!date) return false;
          if (filter.from && date < filter.from) return false;
          if (filter.to && date > filter.to) return false;
          return true;
        },
      );
    }

    if (filter.kind === "period") {
      return getBrowseFilterRawValues(ctx, entity, record, field).some(
        (raw) => {
          const period = parseEntityPeriod(raw);
          if (!period) return false;
          // Overlap: period intersects the filter window.
          if (filter.from && period.end < filter.from) return false;
          if (filter.to && period.start > filter.to) return false;
          return true;
        },
      );
    }

    if (filter.kind === "number") {
      const numeric = getRecordFieldNumber(ctx, entity, record, field);
      if (numeric == null) return false;
      if (filter.from.trim()) {
        const from = parseEntityDecimal(filter.from);
        if (Number.isFinite(from) && numeric < from) return false;
      }
      if (filter.to.trim()) {
        const to = parseEntityDecimal(filter.to);
        if (Number.isFinite(to) && numeric > to) return false;
      }
      return true;
    }

    return fieldSearchText(ctx, entity, record, field)
      .toLowerCase()
      .includes(filter.query.trim().toLowerCase());
  });
  if (!fieldsMatch) return false;
  return recordMatchesCreatedAtFilter(
    record,
    filters[ENTITY_CREATED_AT_FILTER_ID],
  );
}

/** Match SelectTrigger `size="sm"` box model (native input UA styles otherwise add height). */
const filterSearchClass = cn(
  filterControlClass,
  "box-border py-0 leading-none md:text-sm",
);

export function EntityBrowseFilters({
  entity,
  fields,
  entities = [],
  scopeRecords = [],
  /** Id-наборы из серверной страницы (facets) — вместо скана scopeRecords (B-05). */
  facetValueIds,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
  periodFilter,
  compact = false,
  layout = "bar",
  searchId = "entity-browse-search",
}: {
  /** Host entity — needed to resolve lookup filter controls. */
  entity: Entity;
  fields: EntityField[];
  entities?: Entity[];
  /**
   * Host rows that define which filter options appear.
   * Relation/list filters only offer values present on these records.
   */
  scopeRecords?: readonly EntityRecord[];
  /**
   * Server page facets (B-05): fieldId → distinct id над видимым множеством.
   * Когда переданы — скан `scopeRecords` не выполняется.
   */
  facetValueIds?: Record<string, string[]>;
  search: string;
  onSearchChange: (value: string) => void;
  filters: EntityFiltersState;
  onFiltersChange: (next: EntityFiltersState) => void;
  periodFilter?: ComponentProps<typeof DateRangeFilterControl>;
  /** Dense layout for narrow dialogs. */
  compact?: boolean;
  /** `sidebar` — vertical stack for a filters panel. */
  layout?: "bar" | "sidebar";
  searchId?: string;
}) {
  const role = useCurrentRole();
  const valueContext = useDisplayValueContext(entity);

  const usedValueIdsByField = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const field of fields) {
      const used = facetValueIds
        ? new Set(facetValueIds[field.id] ?? [])
        : collectDistinctBrowseFilterValueIds(
            valueContext,
            entity,
            field,
            scopeRecords,
          );
      for (const id of getEntityFilterListOptionIds(filters[field.id])) {
        used.add(id);
      }
      map.set(field.id, used);
    }
    return map;
  }, [entity, fields, filters, facetValueIds, scopeRecords, valueContext]);

  const ensureRelationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const field of fields) {
      for (const id of collectBrowseFilterPrerequisiteRecordIds(
        entity,
        field,
        scopeRecords,
        entities,
      )) {
        ids.add(id);
      }
      for (const id of usedValueIdsByField.get(field.id) ?? []) {
        ids.add(id);
      }
    }
    return [...ids];
  }, [entities, entity, fields, scopeRecords, usedValueIdsByField]);

  useEnsureRecordsByIds(ensureRelationIds);

  const resolveFilterRelationTarget = useCallback(
    (field: EntityField): Entity | null => {
      const viaTarget = resolveBrowseFilterRelationTargetEntity(
        entity,
        field,
        entities,
      );
      if (viaTarget) return viaTarget;
      const source = resolveBrowseFilterSource(entity, field, entities);
      if (!source) return null;
      if (source.field.type === "belonging") return source.entity;
      if (source.field.type === "relation") {
        const targetId = getEntityRelationTargetId(source.field);
        return targetId
          ? (entities.find((item) => item.id === targetId) ?? null)
          : null;
      }
      return null;
    },
    [entities, entity],
  );

  const visibleRelationIds = useAsyncValue(async () => {
    const ids = new Set<string>();
    if (!role) return ids;

    const candidatesByTarget = new Map<string, Map<string, EntityRecord>>();
    for (const field of fields) {
      const target = resolveFilterRelationTarget(field);
      if (!target) continue;
      const used = usedValueIdsByField.get(field.id);
      if (!used || used.size === 0) continue;

      let bucket = candidatesByTarget.get(target.id);
      if (!bucket) {
        bucket = new Map();
        candidatesByTarget.set(target.id, bucket);
      }
      for (const id of used) {
        if (bucket.has(id)) continue;
        const record = target.records.find((item) => item.id === id);
        if (record) bucket.set(id, record);
      }
    }

    for (const [targetId, bucket] of candidatesByTarget) {
      const target = entities.find((item) => item.id === targetId);
      if (!target) continue;
      const visible = await retainVisibleEntityRecords(target, [
        ...bucket.values(),
      ]);
      for (const record of visible) ids.add(record.id);
    }
    return ids;
  }, [
    entities,
    fields,
    resolveFilterRelationTarget,
    role,
    usedValueIdsByField,
  ]);
  const allowedRelationIds =
    visibleRelationIds.status === "ready" ? visibleRelationIds.value : null;

  const isSidebar = layout === "sidebar";
  const showCreatedAtFilter = isEntityCreatedAtFilterEnabled(entity);
  const createdAtFilter = filters[ENTITY_CREATED_AT_FILTER_ID];
  const createdAtFrom =
    createdAtFilter?.kind === "datetime" ? createdAtFilter.from : "";
  const createdAtTo =
    createdAtFilter?.kind === "datetime" ? createdAtFilter.to : "";
  const hasActive =
    search.trim().length > 0 ||
    Boolean(periodFilter?.from || periodFilter?.to) ||
    isEntityFilterActive(createdAtFilter) ||
    fields.some((field) => isEntityFilterActive(filters[field.id]));

  function setFilter(fieldId: string, value: EntityFieldFilter | null) {
    const next = { ...filters };
    if (value == null || !isEntityFilterActive(value)) {
      delete next[fieldId];
    } else {
      next[fieldId] = value;
    }
    onFiltersChange(next);
  }

  function clearAll() {
    onSearchChange("");
    onFiltersChange({});
    periodFilter?.onChange("", "");
  }

  return (
    <div
      className={cn(
        "grid items-center gap-2",
        isSidebar
          ? "grid-cols-1"
          : compact
            ? "grid-cols-1 sm:grid-cols-2"
            : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6",
      )}
    >
      <div
        className={cn(
          "relative h-8",
          isSidebar || compact ? "col-span-full" : "col-span-2",
        )}
      >
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          id={searchId}
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder="Поиск"
          aria-label="Поиск по всем полям"
          className={cn(
            filterSearchClass,
            "absolute inset-0 pl-8",
            search && filterClearPadClass,
          )}
        />
        {search ? (
          <FilterClearButton label="Поиск" onClear={() => onSearchChange("")} />
        ) : null}
      </div>

      {periodFilter ? <DateRangeFilterControl {...periodFilter} /> : null}

      {showCreatedAtFilter ? (
        <DateRangeFilterControl
          id={`entity-filter-${ENTITY_CREATED_AT_FILTER_ID}`}
          label={getEntityCreatedAtLabel(entity)}
          from={createdAtFrom}
          to={createdAtTo}
          onChange={(from, to) =>
            setFilter(ENTITY_CREATED_AT_FILTER_ID, {
              kind: "datetime",
              from,
              to,
            })
          }
        />
      ) : null}

      {fields.map((field) => {
        const label = getEntityFieldDisplayName(field);
        const fieldId = `entity-filter-${field.id}`;
        // Lookups reuse the target field's control (list / relation / …).
        const browseSource = resolveBrowseFilterSource(entity, field, entities);
        const browseField = browseSource?.field ?? null;

        if (browseField?.type === "boolean") {
          const current = filters[field.id];
          const value =
            current?.kind === "boolean" && current.value
              ? current.value
              : ENTITY_FILTER_ALL_OPTION;
          const display =
            value === ENTITY_FILTER_ALL_OPTION
              ? "все"
              : value === "true"
                ? "Да"
                : "Нет";
          return (
            <ClearableFilter
              key={field.id}
              label={label}
              active={value !== ENTITY_FILTER_ALL_OPTION}
              onClear={() => setFilter(field.id, null)}
            >
              <Select
                value={value}
                onValueChange={(next) => {
                  if (next == null || next === ENTITY_FILTER_ALL_OPTION) {
                    setFilter(field.id, null);
                    return;
                  }
                  setFilter(field.id, {
                    kind: "boolean",
                    value: String(next),
                  });
                }}
              >
                <SelectTrigger
                  id={fieldId}
                  size="sm"
                  className={filterControlClass}
                  aria-label={`Фильтр: ${label}`}
                >
                  <SelectValue>
                    <FilterValueLabel label={label} value={display} />
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ENTITY_FILTER_ALL_OPTION}>Все</SelectItem>
                  <SelectItem value="true">Да</SelectItem>
                  <SelectItem value="false">Нет</SelectItem>
                </SelectContent>
              </Select>
            </ClearableFilter>
          );
        }

        if (browseField?.type === "list") {
          const optionIds = getEntityFilterListOptionIds(filters[field.id]);
          const usedIds =
            usedValueIdsByField.get(field.id) ?? new Set<string>();
          const listOptions = retainBrowseFilterOptionIds(
            excludePaymentRegistryPaidStatusOptions(
              entity,
              browseField,
              resolveEntityListFieldOptions(browseField, entities),
            ),
            usedIds,
            optionIds,
          );
          const listPresentation = resolveEntityListFieldPresentation(
            browseField,
            entities,
          );
          const active = optionIds.length > 0;
          const summary =
            optionIds.length === 0
              ? "все"
              : optionIds.length === 1
                ? (listOptions.find((item) => item.id === optionIds[0])?.name ??
                  "1")
                : `${optionIds.length}`;
          return (
            <ClearableFilter
              key={field.id}
              label={label}
              active={active}
              onClear={() => setFilter(field.id, null)}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-xs text-muted-foreground">
                  {label}:
                </span>
                <ListSelect
                  multiple
                  options={listOptions}
                  value={serializeEntityListValueIds(optionIds)}
                  showColors={listPresentation.listUseColors}
                  emptyLabel={summary === "все" ? "все" : "Выберите"}
                  aria-label={`Фильтр: ${label}`}
                  size="sm"
                  className={cn(filterControlClass, "min-w-0 flex-1")}
                  onChange={(next) => {
                    const ids = parseEntityListValueIds(next);
                    setFilter(
                      field.id,
                      ids.length > 0 ? { kind: "list", optionIds: ids } : null,
                    );
                  }}
                />
              </div>
            </ClearableFilter>
          );
        }

        {
          const relationTarget = resolveFilterRelationTarget(field);
          if (relationTarget) {
            const optionIds = getEntityFilterListOptionIds(filters[field.id]);
            const usedIds =
              usedValueIdsByField.get(field.id) ?? new Set<string>();
            const keep = new Set(optionIds);
            const scopedTarget = {
              ...relationTarget,
              records: relationTarget.records.filter((record) => {
                if (keep.has(record.id)) return true;
                if (!usedIds.has(record.id)) return false;
                if (allowedRelationIds && !allowedRelationIds.has(record.id)) {
                  return false;
                }
                return true;
              }),
            };
            const recordOptions = retainBrowseFilterOptionIds(
              getRelationRecordOptions(scopedTarget),
              usedIds,
              optionIds,
            );
            const active = optionIds.length > 0;
            const summary =
              optionIds.length === 0
                ? "все"
                : optionIds.length === 1
                  ? (recordOptions.find((item) => item.id === optionIds[0])
                      ?.label ?? "1")
                  : `${optionIds.length}`;
            return (
              <ClearableFilter
                key={field.id}
                label={label}
                active={active}
                onClear={() => setFilter(field.id, null)}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {label}:
                  </span>
                  <RelationSelect
                    multiple
                    options={recordOptions}
                    value={serializeEntityRelationIds(optionIds)}
                    placeholder={summary === "все" ? "все" : "Выберите"}
                    aria-label={`Фильтр: ${label}`}
                    className={cn(filterControlClass, "min-w-0 flex-1")}
                    onChange={(next) => {
                      const ids = parseEntityRelationIds(next);
                      setFilter(
                        field.id,
                        ids.length > 0
                          ? { kind: "list", optionIds: ids }
                          : null,
                      );
                    }}
                  />
                </div>
              </ClearableFilter>
            );
          }
        }

        if (browseField?.type === "datetime") {
          const current = filters[field.id];
          const from = current?.kind === "datetime" ? current.from : "";
          const to = current?.kind === "datetime" ? current.to : "";
          return (
            <div
              key={field.id}
              className={cn("min-w-0", isSidebar && "col-span-full")}
            >
              <DateRangeFilterControl
                id={fieldId}
                label={label}
                from={from}
                to={to}
                onChange={(nextFrom, nextTo) => {
                  setFilter(field.id, {
                    kind: "datetime",
                    from: nextFrom,
                    to: nextTo,
                  });
                }}
              />
            </div>
          );
        }

        if (browseField?.type === "period") {
          const current = filters[field.id];
          const from = current?.kind === "period" ? current.from : "";
          const to = current?.kind === "period" ? current.to : "";
          return (
            <div
              key={field.id}
              className={cn("min-w-0", isSidebar && "col-span-full")}
            >
              <DateRangeFilterControl
                id={fieldId}
                label={label}
                from={from}
                to={to}
                onChange={(nextFrom, nextTo) => {
                  setFilter(field.id, {
                    kind: "period",
                    from: nextFrom,
                    to: nextTo,
                  });
                }}
              />
            </div>
          );
        }

        if (
          browseField &&
          isEntityNumericFieldType(browseField.type) &&
          !(
            browseField.type === "formula" &&
            browseField.formula?.resultType === "text"
          )
        ) {
          const current = filters[field.id];
          const from = current?.kind === "number" ? current.from : "";
          const to = current?.kind === "number" ? current.to : "";
          const active = Boolean(from.trim() || to.trim());
          return (
            <ClearableFilter
              key={field.id}
              label={label}
              active={active}
              onClear={() => setFilter(field.id, null)}
              className={isSidebar ? "col-span-full" : "col-span-2"}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-xs text-muted-foreground">
                  {label}:
                </span>
                <Input
                  id={`${fieldId}-from`}
                  type="text"
                  inputMode="decimal"
                  value={from}
                  placeholder="От"
                  aria-label={`${label}: от`}
                  className={cn(filterControlClass, "flex-1")}
                  onChange={(event) => {
                    setFilter(field.id, {
                      kind: "number",
                      from: normalizeEntityDecimalInput(event.target.value),
                      to,
                    });
                  }}
                />
                <span
                  className="shrink-0 text-xs text-muted-foreground"
                  aria-hidden
                >
                  —
                </span>
                <Input
                  id={`${fieldId}-to`}
                  type="text"
                  inputMode="decimal"
                  value={to}
                  placeholder="До"
                  aria-label={`${label}: до`}
                  className={cn(
                    filterControlClass,
                    "flex-1",
                    active && filterClearPadClass,
                  )}
                  onChange={(event) => {
                    setFilter(field.id, {
                      kind: "number",
                      from,
                      to: normalizeEntityDecimalInput(event.target.value),
                    });
                  }}
                />
              </div>
            </ClearableFilter>
          );
        }

        const textFilter = filters[field.id];
        const query = textFilter?.kind === "text" ? textFilter.query : "";
        return (
          <ClearableFilter
            key={field.id}
            label={label}
            active={query.length > 0}
            onClear={() => setFilter(field.id, null)}
          >
            <Input
              id={fieldId}
              value={query}
              placeholder={label}
              aria-label={`Фильтр: ${label}`}
              className={cn(filterControlClass, query && filterClearPadClass)}
              onChange={(event) => {
                setFilter(field.id, {
                  kind: "text",
                  query: event.target.value,
                });
              }}
            />
          </ClearableFilter>
        );
      })}

      {hasActive ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 justify-self-start px-2 text-muted-foreground"
          onClick={clearAll}
        >
          <X />
          Сбросить
        </Button>
      ) : null}
    </div>
  );
}

const EMPTY_FILTERS: EntityFiltersState = {};

function isFilterBagRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStoredStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

/** Validate a stored field filter; drop unknown / corrupt shapes. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function parseEntityFieldFilter(
  value: unknown,
): EntityFieldFilter | null {
  if (!isFilterBagRecord(value) || typeof value.kind !== "string") return null;

  if (value.kind === "text") {
    return typeof value.query === "string"
      ? { kind: "text", query: value.query }
      : null;
  }
  if (value.kind === "boolean") {
    return typeof value.value === "string"
      ? { kind: "boolean", value: value.value }
      : null;
  }
  if (value.kind === "list") {
    const optionIds = parseStoredStringList(value.optionIds);
    return optionIds ? { kind: "list", optionIds } : null;
  }
  if (
    value.kind === "number" ||
    value.kind === "datetime" ||
    value.kind === "period"
  ) {
    if (typeof value.from !== "string" || typeof value.to !== "string") {
      return null;
    }
    return { kind: value.kind, from: value.from, to: value.to };
  }
  return null;
}

// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function parseEntityFiltersState(
  value: unknown,
): EntityFiltersState | null {
  if (!isFilterBagRecord(value)) return null;
  const next: EntityFiltersState = {};
  for (const [fieldId, raw] of Object.entries(value)) {
    const id = fieldId.trim();
    if (!id) continue;
    const filter = parseEntityFieldFilter(raw);
    if (filter) next[id] = filter;
  }
  return next;
}

// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function parseEntityBrowseSearch(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Storage keys for entity browse pages (shared across table / kanban / …). */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function entityBrowseFilterStorageKeys(entityId: string) {
  const id = entityId.trim();
  return {
    search: `entity-browse-search:${id}`,
    filters: `entity-browse-filters:${id}`,
  };
}

/** Storage keys for a linked-entity table on a parent record tab. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function entityTabBrowseFilterStorageKeys(input: {
  linkedEntityId: string;
  tabId: string;
  parentRecordId: string;
}) {
  const scope = `${input.linkedEntityId.trim()}:tab:${input.tabId.trim()}:parent:${input.parentRecordId.trim()}`;
  return {
    search: `entity-browse-search:${scope}`,
    filters: `entity-browse-filters:${scope}`,
  };
}

/** Persist browse search + filters until the user clears them. */
// eslint-disable-next-line react-refresh/only-export-components -- shared browse helpers
export function usePersistedEntityBrowseFilters(storageKey: {
  search: string;
  filters: string;
}) {
  const [search, setSearch] = useLocalStorageState(
    storageKey.search,
    parseEntityBrowseSearch,
    "",
  );
  const [filters, setFilters] = useLocalStorageState(
    storageKey.filters,
    parseEntityFiltersState,
    EMPTY_FILTERS,
  );
  return { search, setSearch, filters, setFilters } as const;
}
