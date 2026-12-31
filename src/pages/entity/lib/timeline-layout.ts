import { canViewRecordForDataScope, getCurrentRole } from "@/entities/access";
import { getSessionUser } from "@/entities/session";
import {
  fromDayNumber,
  todayIsoDate,
  toDayNumber,
} from "@/shared/lib/business-days";
import { formatDateDisplay } from "@/shared/lib/format-date";
import {
  createTimelineOptionGroup,
  type TimelineItem,
  type TimelineGroupKind,
  type TimelineGroup,
  ENTITY_KANBAN_EMPTY_COLUMN_ID,
  getEntityKanbanColumns,
  getEntityRecordById,
  getEntityRecords,
  getEntityRelationTargetId,
  getEntityTimelineDates,
  getRecordFieldIds,
  getRecordFieldNumber,
  getTimelineRowTargetEntity,
  parseEntityTableParentId,
  resolveEntityTableParentField,
  resolveRelationRecordLabel,
  type Entity,
  type EntityField,
  type EntityKanbanColumn,
  type EntityRecord,
  type EntityTimelineSetup,
  type EntityValueContext,
} from "@/entities/entity";

export type TimelineScale = "day" | "week" | "month" | "year";

/**
 * Fixed width of one date column (day / week / month / year cell).
 * Wide enough for sums like «1 225 000 ₽»; row height stays compact.
 */
export const TIMELINE_COLUMN_WIDTH = 100;

export function parseTimelineScale(value: unknown): TimelineScale | null {
  return value === "day" ||
    value === "week" ||
    value === "month" ||
    value === "year"
    ? value
    : null;
}

export type {
  TimelineItem,
  TimelineGroupKind,
  TimelineGroup,
} from "@/entities/entity";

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
];

/** Records of the «Строки» entity (the group field's target) the layout reads. */
type RowReader = {
  /** One row record by id; `null` when it is not available. */
  get(id: string): Promise<EntityRecord | null>;
  /** Every row record available to the viewer. */
  all(): Promise<readonly EntityRecord[]>;
  /** Whether a parent row (not met in the items) may be shown. */
  canShow(record: EntityRecord): Promise<boolean>;
  /** Seed columns of a group level («показывать все варианты»). */
  options(field: EntityField): Promise<readonly EntityKanbanColumn[]>;
};

/** Row records from the record store (the entity timeline view). */
function storeRowReader(ctx: EntityValueContext, target: Entity): RowReader {
  return {
    get: async (id) => (await getEntityRecordById(target, id)) ?? null,
    all: () => getEntityRecords(target),
    canShow: (record) =>
      canViewRecordForDataScope(getCurrentRole(), target, record, {
        entities: ctx.entities,
        authUserId: getSessionUser()?.id ?? null,
        currentUserRecordId: ctx.currentUserRecordId,
        valueContext: ctx,
      }),
    options: async (field) => getEntityKanbanColumns(field, ctx.entities),
  };
}

/**
 * Row records read on the server by the caller: the visible records of the
 * row entity, so every listed record may be shown. Relation options come
 * from these records only (other entities are not loaded).
 */
function listRowReader(
  ctx: EntityValueContext,
  target: Entity,
  records: readonly EntityRecord[],
): RowReader {
  const byId = new Map(records.map((record) => [record.id, record]));
  return {
    get: async (id) => byId.get(id) ?? null,
    all: async () => records,
    canShow: async (record) => byId.has(record.id),
    options: async (field) => {
      if (field.type === "list") {
        return getEntityKanbanColumns(field, ctx.entities);
      }
      if (field.type !== "relation") return [];
      if (getEntityRelationTargetId(field) !== target.id) return [];
      return records.map((record) => ({
        id: record.id,
        label:
          resolveRelationRecordLabel(target, record.id, ctx.entities, ctx) ??
          "Без названия",
      }));
    },
  };
}

async function relatedRowRecord(
  record: EntityRecord,
  readRowIds: (record: EntityRecord) => string[],
  rows: RowReader,
): Promise<EntityRecord | null> {
  const id = readRowIds(record)[0];
  if (!id) return null;
  return rows.get(id);
}

type NestLevel = {
  kind: TimelineGroupKind;
  field: EntityField;
  /** Entity that owns the field (current or related row target). */
  owner: Entity;
  /** Read value from related row record instead of the operation. */
  fromRelated: boolean;
};

type AncestorConstraint = {
  field: EntityField;
  owner: Entity;
  valueId: string;
};

/**
 * Report order matches DDS-style tables:
 * Группировать по → Разделять на → Строки.
 */
function buildLevels(
  ctx: EntityValueContext,
  entity: Entity,
  setup: EntityTimelineSetup,
): NestLevel[] {
  const groupField = setup.groupField;
  if (!groupField) return [];

  const target = getTimelineRowTargetEntity(entity, groupField, ctx.entities);
  const levels: NestLevel[] = [];

  if (target && setup.clusterFieldId) {
    const field = target.fields.find(
      (item) => item.id === setup.clusterFieldId,
    );
    if (field) {
      levels.push({
        kind: "cluster",
        field,
        owner: target,
        fromRelated: true,
      });
    }
  }
  if (target && setup.splitFieldId) {
    const field = target.fields.find((item) => item.id === setup.splitFieldId);
    if (field) {
      levels.push({
        kind: "split",
        field,
        owner: target,
        fromRelated: true,
      });
    }
  }
  levels.push({
    kind: "row",
    field: groupField,
    owner: entity,
    fromRelated: false,
  });
  return levels;
}

function relatedMatchesAncestors(
  ctx: EntityValueContext,
  related: EntityRecord,
  target: Entity,
  ancestors: AncestorConstraint[],
) {
  for (const ancestor of ancestors) {
    if (!ancestor.field) continue;
    const ids = getRecordFieldIds(ctx, target, related, ancestor.field);
    const buckets =
      ids.length === 0
        ? ["__none__"]
        : [...new Set(ids.map((id) => id || "__none__"))];
    const wanted = ancestor.valueId || "__none__";
    if (!buckets.includes(wanted)) return false;
  }
  return true;
}

/** All option / relation ids for a nest level (multi-list → several buckets). */
async function levelValueIds(
  ctx: EntityValueContext,
  item: TimelineItem,
  level: NestLevel,
  readRowIds: (record: EntityRecord) => string[],
  target: Entity | null,
  rows: RowReader | null,
): Promise<string[]> {
  if (!level.fromRelated) {
    return readRowIds(item.record);
  }
  if (!target || !rows) return [];
  const related = await relatedRowRecord(item.record, readRowIds, rows);
  if (!related) return [];
  return getRecordFieldIds(ctx, target, related, level.field);
}

function compareTimelineRowGroups(
  a: Pick<TimelineGroup, "optionId" | "label">,
  b: Pick<TimelineGroup, "optionId" | "label">,
  rowSortById: ReadonlyMap<string, number> | null,
): number {
  if (a.optionId === "__none__") return b.optionId === "__none__" ? 0 : 1;
  if (b.optionId === "__none__") return -1;
  if (!rowSortById) return 0;
  const sa = rowSortById.get(a.optionId);
  const sb = rowSortById.get(b.optionId);
  if (sa != null && sb != null) {
    if (sa !== sb) return sa - sb;
  } else if (sa != null) {
    return -1;
  } else if (sb != null) {
    return 1;
  }
  return a.label.localeCompare(b.label, "ru");
}

async function nestItems(
  ctx: EntityValueContext,
  setup: EntityTimelineSetup,
  items: TimelineItem[],
  levels: NestLevel[],
  depth: number,
  path: string,
  target: Entity | null,
  rows: RowReader | null,
  readRowIds: (record: EntityRecord) => string[],
  ancestors: AncestorConstraint[],
  rowSortById: ReadonlyMap<string, number> | null,
): Promise<TimelineGroup[]> {
  const [level, ...rest] = levels;
  if (!level) {
    return [];
  }

  const groups = new Map<string, TimelineGroup>();

  if (setup.config.showAllGroupOptions) {
    const columns = rows
      ? await rows.options(level.field)
      : getEntityKanbanColumns(level.field, ctx.entities);
    for (const column of columns) {
      if (column.id === ENTITY_KANBAN_EMPTY_COLUMN_ID) continue;
      // Leaf «Строки»: only seed articles that match parent split/cluster.
      if (!level.fromRelated && target && rows && ancestors.length > 0) {
        const related = await rows.get(column.id);
        if (
          !related ||
          !relatedMatchesAncestors(ctx, related, target, ancestors)
        ) {
          continue;
        }
      }
      const optionId = column.id || "__none__";
      groups.set(optionId, {
        key: `${path}${level.kind}:${optionId}`,
        label: column.label,
        color: column.color ?? null,
        kind: level.kind,
        optionId,
        items: [],
        children: [],
        depth,
      });
    }
  }

  for (const item of items) {
    const ids = await levelValueIds(ctx, item, level, readRowIds, target, rows);
    const buckets =
      ids.length === 0
        ? ["__none__"]
        : [...new Set(ids.map((id) => id || "__none__"))];
    for (const bucket of buckets) {
      let group = groups.get(bucket);
      if (!group) {
        group = createTimelineOptionGroup(
          ctx,
          level.owner,
          level.field,
          level.kind,
          bucket,
          path,
          depth,
        );
        groups.set(bucket, group);
      }
      group.items.push(item);
    }
  }

  const ordered = [...groups.values()].sort((a, b) =>
    level.kind === "row"
      ? compareTimelineRowGroups(a, b, rowSortById)
      : a.optionId === "__none__"
        ? 1
        : b.optionId === "__none__"
          ? -1
          : 0,
  );

  if (rest.length === 0) {
    return level.kind === "row"
      ? nestTimelineRowGroupsByTableParent(
          ctx,
          ordered,
          target,
          rows,
          depth,
          path,
          ancestors,
          rowSortById,
        )
      : ordered;
  }

  return Promise.all(
    ordered.map(async (group) => {
      const nextAncestors = level.fromRelated
        ? [
            ...ancestors,
            {
              field: level.field,
              owner: level.owner,
              valueId: group.optionId === "__none__" ? "" : group.optionId,
            },
          ]
        : ancestors;
      return {
        ...group,
        children: await nestItems(
          ctx,
          setup,
          group.items,
          rest,
          depth + 1,
          `${group.key}/`,
          target,
          rows,
          readRowIds,
          nextAncestors,
          rowSortById,
        ),
      };
    }),
  );
}

/**
 * Nest «Строки» by the related entity's table parent field (belonging /
 * self-relation), matching the entity table hierarchy with expand/collapse.
 */
async function nestTimelineRowGroupsByTableParent(
  ctx: EntityValueContext,
  groups: TimelineGroup[],
  target: Entity | null,
  rows: RowReader | null,
  depth: number,
  path: string,
  ancestors: AncestorConstraint[],
  rowSortById: ReadonlyMap<string, number> | null,
): Promise<TimelineGroup[]> {
  if (!target || !rows) return groups;
  const parentField = resolveEntityTableParentField(target);
  if (!parentField) return groups;

  const noneGroups = groups.filter((group) => group.optionId === "__none__");
  const withIds = groups.filter((group) => group.optionId !== "__none__");
  if (withIds.length === 0) return groups;

  const byId = new Map(
    withIds.map((group) => [
      group.optionId,
      { ...group, children: [] as TimelineGroup[] },
    ]),
  );
  const parentIdOf = new Map<string, string>();
  for (const record of await rows.all()) {
    parentIdOf.set(
      record.id,
      parseEntityTableParentId(record.values[parentField.id]),
    );
  }

  let added = true;
  while (added) {
    added = false;
    for (const id of [...byId.keys()]) {
      const parentId = parentIdOf.get(id) ?? "";
      if (!parentId || byId.has(parentId)) continue;
      const record = await rows.get(parentId);
      if (!record || !(await rows.canShow(record))) continue;
      if (
        ancestors.length > 0 &&
        !relatedMatchesAncestors(ctx, record, target, ancestors)
      ) {
        continue;
      }
      byId.set(parentId, {
        key: `${path}row:${parentId}`,
        label:
          resolveRelationRecordLabel(target, parentId, ctx.entities, ctx) ??
          "Без названия",
        color: null,
        kind: "row",
        optionId: parentId,
        items: [],
        children: [],
        depth,
      });
      added = true;
    }
  }

  const order = [
    ...withIds.map((group) => group.optionId),
    ...[...byId.keys()].filter(
      (id) => !withIds.some((group) => group.optionId === id),
    ),
  ];
  if (rowSortById) {
    order.sort((a, b) =>
      compareTimelineRowGroups(byId.get(a)!, byId.get(b)!, rowSortById),
    );
  }
  const idSet = new Set(byId.keys());

  function mergeItems(items: TimelineItem[]) {
    const seen = new Set<string>();
    const merged: TimelineItem[] = [];
    for (const item of items) {
      if (seen.has(item.record.id)) continue;
      seen.add(item.record.id);
      merged.push(item);
    }
    return merged;
  }

  function childrenOf(parentId: string) {
    return order.filter((id) => (parentIdOf.get(id) ?? "") === parentId);
  }

  function buildNode(id: string, nodeDepth: number): TimelineGroup {
    const base = byId.get(id)!;
    const childIds = childrenOf(id);
    if (childIds.length === 0) {
      return { ...base, children: [], depth: nodeDepth };
    }
    const children = childIds.map((childId) =>
      buildNode(childId, nodeDepth + 1),
    );
    return {
      ...base,
      depth: nodeDepth,
      children,
      items: mergeItems([
        ...base.items,
        ...children.flatMap((child) => child.items),
      ]),
    };
  }

  const roots = order.filter((id) => {
    const parentId = parentIdOf.get(id) ?? "";
    return !parentId || !idSet.has(parentId);
  });

  return [...roots.map((id) => buildNode(id, depth)), ...noneGroups];
}

/** Items sorted by start; nested by split → cluster → rows. */
export async function buildTimelineGroups(
  ctx: EntityValueContext,
  entity: Entity,
  setup: EntityTimelineSetup,
  records: readonly EntityRecord[],
  rowIdsByRecord?: ReadonlyMap<string, string[]>,
  options?: {
    rowSortFieldId?: string | null;
    /**
     * Visible records of the row entity, read on the server by the caller.
     * Absent — rows are read from the record store (entity timeline view).
     */
    rowRecords?: readonly EntityRecord[];
  },
): Promise<TimelineGroup[]> {
  const items = records
    .map((record) => {
      const dates = getEntityTimelineDates(setup, record);
      return {
        record,
        start: dates ? toDayNumber(dates.start) : null,
        end: dates ? toDayNumber(dates.end) : null,
      };
    })
    .sort(
      (a, b) =>
        (a.start ?? Number.POSITIVE_INFINITY) -
        (b.start ?? Number.POSITIVE_INFINITY),
    );

  const groupField = setup.groupField;
  if (!groupField) {
    return [
      {
        key: "all",
        label: "",
        color: null,
        kind: "row" as const,
        optionId: "all",
        items,
        children: [],
        depth: 0,
      },
    ];
  }

  const target = getTimelineRowTargetEntity(entity, groupField, ctx.entities);
  const rows = target
    ? options?.rowRecords
      ? listRowReader(ctx, target, options.rowRecords)
      : storeRowReader(ctx, target)
    : null;
  let rowSortById: Map<string, number> | null = null;
  if (target && rows && options?.rowSortFieldId) {
    const sortField = target.fields.find(
      (field) => field.id === options.rowSortFieldId,
    );
    if (sortField) {
      rowSortById = new Map();
      for (const record of await rows.all()) {
        const value = getRecordFieldNumber(ctx, target, record, sortField);
        if (value != null && Number.isFinite(value)) {
          rowSortById.set(record.id, value);
        }
      }
    }
  }
  const levels = buildLevels(ctx, entity, setup);
  return nestItems(
    ctx,
    setup,
    items,
    levels,
    0,
    "",
    target,
    rows,
    (record) =>
      rowIdsByRecord?.get(record.id) ??
      getRecordFieldIds(ctx, entity, record, groupField),
    [],
    rowSortById,
  );
}

function walkGroupItems(
  groups: TimelineGroup[],
  visit: (item: TimelineItem) => void,
) {
  for (const group of groups) {
    if (group.children.length > 0) {
      walkGroupItems(group.children, visit);
    } else {
      for (const item of group.items) visit(item);
    }
  }
}

/** Extra days before/after data — enough to scroll, not endless. */
const TIMELINE_RANGE_PAD: Record<TimelineScale, number> = {
  day: 56, // 8 weeks each side
  week: 126, // ~18 weeks each side
  month: 366, // ~12 months each side
  year: 365 * 3, // ~3 years each side
};

/** Hard cap on total span so a wide data range stays usable. */
const TIMELINE_RANGE_MAX_SPAN: Record<TimelineScale, number> = {
  day: 450,
  week: 900,
  month: 1500,
  year: 365 * 20, // ~20 year columns
};

function alignTimelineRangeStart(day: number, scale: TimelineScale) {
  if (scale === "month" || scale === "year") {
    const iso = fromDayNumber(day);
    const [year, month] = iso.split("-").map(Number);
    if (scale === "year") {
      return toDayNumber(`${year}-01-01`)!;
    }
    return toDayNumber(`${year}-${String(month).padStart(2, "0")}-01`)!;
  }
  let start = day;
  // 1970-01-01 was a Thursday: (day + 3) % 7 === 0 on Mondays.
  while ((start + 3) % 7 !== 0) start -= 1;
  return start;
}

/** Visible days: data + today, with finite padding around for scrolling. */
export function getTimelineRange(
  groups: TimelineGroup[],
  scale: TimelineScale = "day",
) {
  const today = toDayNumber(todayIsoDate())!;
  let min = today;
  let max = today;
  walkGroupItems(groups, (item) => {
    if (item.start != null) min = Math.min(min, item.start);
    if (item.end != null) max = Math.max(max, item.end);
  });

  const pad = TIMELINE_RANGE_PAD[scale];
  let start = alignTimelineRangeStart(min - pad, scale);
  let end = max + pad;

  const maxSpan = TIMELINE_RANGE_MAX_SPAN[scale];
  if (end - start > maxSpan) {
    const core = Math.max(max - min, 0);
    const room = Math.max(maxSpan - core, 0);
    const before = Math.floor(room / 2);
    start = alignTimelineRangeStart(min - before, scale);
    end = start + maxSpan;
  }

  return { start, end, today };
}

export type TimelineSegment = {
  key: string;
  label: string;
  start: number;
  days: number;
};

export function getTimelineMonths(range: { start: number; end: number }) {
  const segments: TimelineSegment[] = [];
  let day = range.start;
  while (day <= range.end) {
    const iso = fromDayNumber(day);
    const [year, month] = iso.split("-").map(Number);
    const next = toDayNumber(
      `${month === 12 ? year! + 1 : year}-${String(month === 12 ? 1 : month! + 1).padStart(2, "0")}-01`,
    )!;
    const end = Math.min(next - 1, range.end);
    segments.push({
      key: iso.slice(0, 7),
      label: `${MONTHS[month! - 1]} ${year}`,
      start: day,
      days: end - day + 1,
    });
    day = end + 1;
  }
  return segments;
}

export function getTimelineWeeks(range: { start: number; end: number }) {
  const segments: TimelineSegment[] = [];
  for (let day = range.start; day <= range.end; day += 7) {
    const iso = fromDayNumber(day);
    segments.push({
      key: iso,
      label: formatDateDisplay(iso),
      start: day,
      days: Math.min(7, range.end - day + 1),
    });
  }
  return segments;
}

export function getTimelineYears(range: { start: number; end: number }) {
  const segments: TimelineSegment[] = [];
  let day = range.start;
  while (day <= range.end) {
    const iso = fromDayNumber(day);
    const [year] = iso.split("-").map(Number);
    const next = toDayNumber(`${year! + 1}-01-01`)!;
    const end = Math.min(next - 1, range.end);
    segments.push({
      key: String(year),
      label: String(year),
      start: day,
      days: end - day + 1,
    });
    day = end + 1;
  }
  return segments;
}

/** Date columns for the selected scale (one cell per period). */
export function getTimelineColumns(
  scale: TimelineScale,
  range: { start: number; end: number },
): TimelineSegment[] {
  if (scale === "day") {
    const columns: TimelineSegment[] = [];
    for (let day = range.start; day <= range.end; day += 1) {
      const iso = fromDayNumber(day);
      columns.push({
        key: String(day),
        label: iso.slice(8, 10),
        start: day,
        days: 1,
      });
    }
    return columns;
  }
  if (scale === "week") return getTimelineWeeks(range);
  if (scale === "year") return getTimelineYears(range);
  return getTimelineMonths(range);
}

/** Whether the item's start date falls into the column period. */
export function timelineItemInColumn(
  item: Pick<TimelineItem, "start">,
  column: Pick<TimelineSegment, "start" | "days">,
) {
  if (item.start == null) return false;
  return item.start >= column.start && item.start < column.start + column.days;
}
