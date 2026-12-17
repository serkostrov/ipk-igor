import type { Role } from "@/entities/access"; // type-only: runtime-цикла нет

// ────────────── запись ──────────────
export type ErCellValue = string | number | boolean | null;

/** One record as the server materialises it for a screen. */
export type ErRecordView = {
  id: string;
  entityId: string;
  /** Only what is persisted in `entity_records.field_values`. */
  values: Record<string, string>;
  /** Computed cells: formula / lookup / rollup / numberSum / timeHours / relatedTimeHours (+ `daysCount` → its `days` number, for sorting). */
  cells: Record<string, ErCellValue>;
  /** Record ids for computed fields that resolve to relations (lookup → ids). */
  cellIds: Record<string, string[]>;
  /** fieldId → reason: the kernel cannot compute this cell (never silently empty). */
  cellErrors: Record<string, string>;
  schemaVersion: number;
  createdAt: string | null; // ISO
  updatedAt: string | null; // ISO
  createdBy: string | null;
  authUserId: string | null;
};

/** Label stub of a referenced record: enough `values` to resolve the label on the client. */
export type ErLabel = {
  entityId: string;
  label: string;
  values: Record<string, string>;
};
export type ErLabels = Record<string, ErLabel>;

export type ErTotals = { visible: number; filtered: number; hidden: number };

export type ErFieldAccess = { view: boolean; edit: boolean };
export type ErEntityPermissions = {
  read: boolean;
  create: boolean;
  update: boolean;
  delete: boolean;
  /** Role-level matrix of this entity (fields `"*"` → every known field is true). */
  fields: Record<string, ErFieldAccess>;
};

// ────────────── страница ──────────────
export type ErFilterOp =
  | "eq"
  | "neq"
  | "in"
  | "notIn"
  | "isEmpty"
  | "isNotEmpty"
  | "contains"
  | "notContains"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "overlaps";
/**
 * `overlaps` — только для полей типа `period`: `period.end >= from AND period.start <= to`.
 * `in` / `notIn` для id-полей (list, relation, belonging, relationGroups и lookup перечисленных типов)
 * сравнивают ids с тем же разбором, что `getRecordFieldIds` (field-value.ts).
 */
export type ErFilter = {
  /** fieldId, or `"createdAt"` for the system column. */
  field: string;
  op: ErFilterOp;
  value?: string | number | boolean | null;
  values?: Array<string | number | null>;
  from?: string | number | null;
  to?: string | number | null;
};
export type ErSort = {
  field: string /* fieldId | "createdAt" */;
  dir: "asc" | "desc";
};
export type ErAggregate =
  | { key: string; op: "count"; field: "*" }
  | { key: string; op: "sum" | "min" | "max" | "avg"; field: string };

export type ErPageQuery = {
  search?: string | null;
  filters?: ErFilter[];
  /** `null`/absent → `createdAt desc` (T2: default sort). Second key is always `id desc`. */
  sort?: ErSort | null;
  offset?: number; // default 0
  limit?: number; // default 50, max 1000
  aggregates?: ErAggregate[];
  /** Field ids → distinct ids met over the VISIBLE set (before search and filters). Filter bar of the table (B-05). */
  facets?: string[];
  /** Record ids the screen must not show although the viewer may see them (DDS-hidden operations, B-05). */
  excludeRecordIds?: string[];
  /** «Показать скрытые»: rows whose list option is hidden stay visible. */
  showHidden?: boolean;
  /** Hidden list options by list fieldId — taken from the entity definition on the client. */
  hiddenOptionIds?: Record<string, string[]>;
};

export type ErPageResult = {
  items: ErRecordView[];
  /** visible = after visibility; filtered = after search+filters; hidden = rows hidden by options. */
  total: ErTotals;
  /** Labels of every record id referenced by `items` (relations, lookups, createdBy…). */
  labels: ErLabels;
  /** By `ErAggregate.key`, over the whole filtered set (not only this page). */
  aggregates: Record<string, number | null>;
  /** By requested facet fieldId (absent if the facet was not requested): distinct non-empty ids over the visible set. */
  facets: Record<string, string[]>;
  permissions: ErEntityPermissions;
};

// ────────────── карточка ──────────────
export type ErRecordGetResult = {
  status: "ok" | "not_found" | "forbidden";
  record: ErRecordView | null;
  /** Records referenced by the card's relation/belonging fields — full stored values, no cells. */
  related: ErRecordView[];
  labels: ErLabels;
  permissions: {
    canUpdate: boolean;
    canDelete: boolean;
    fields: Record<string, ErFieldAccess>;
  };
};

// ────────────── по идентификаторам ──────────────
export type ErByIdsOptions = {
  /** `null`/absent → only label fields. Otherwise these stored fields as well. */
  fieldIds?: string[] | null;
};
export type ErRecordsByIdsResult = {
  records: ErRecordView[];
  labels: ErLabels;
  /** Ids that no longer exist. Never proof of deletion for UI logic (D4). Visibility is not applied
   *  to byIds/labels on purpose (parity with the browser, where labels resolved for any stored record). */
  missingIds: string[];
};

// ────────────── дети по полю-связи ──────────────
export type ErLinkedQuery = Pick<
  ErPageQuery,
  "search" | "filters" | "sort" | "offset" | "limit" | "aggregates"
>;
export type ErLinkedResult = ErPageResult;

// ────────────── пикер ──────────────
/** Same shape as the client `EntityRelationFilter` (types.ts) — passed through 1:1. */
export type ErRelationFilter = {
  matches: Array<{ targetFieldId: string; sourceFieldId: string }>;
  conditions: unknown[]; // EntityCondition[]
};
export type ErOptionsQuery = {
  search?: string | null;
  limit?: number; // default 20, max 100
  offset?: number;
  /** Always send the ids already selected in the form (D4). */
  selectedIds?: string[];
  excludeIds?: string[];
  /** `relationFilter` + the form the picker sits in (nested parent / matches source). */
  relationFilter?: ErRelationFilter | null;
  form?: { values: Record<string, string>; recordId: string | null } | null;
};
export type ErOption = { id: string; entityId: string; label: string };
export type ErOptionsResult = {
  items: ErOption[];
  /** Visible rows matching search (without paging). */
  total: number;
  /** Labels of accessible selected ids — even outside the search page. */
  selected: ErOption[];
  /** Selected ids the viewer cannot see or that no longer exist. */
  missingSelectedIds: string[];
};

// ────────────── зритель ──────────────
export type ErViewerContext = {
  authUserId: string | null;
  /** The viewer's «Пользователь» record: full stored values, empty cells. */
  profile: ErRecordView | null;
  roleId: string | null;
  isAdmin: boolean;
  role: Role | null;
  /** collectViewerDepartmentIds(): own departments + headed departments + departments of headed commercial groups. */
  departmentIds: string[];
  legalEntityIds: string[];
  today: string; // YYYY-MM-DD, Europe/Moscow
  /** System entities discovered by name (departments.ts, legal-entities.ts, hardcode-tkp-gip.ts). */
  systemEntityIds: {
    users: string;
    departments: string | null;
    legalEntities: string | null;
    tkpAnalysis: string | null;
    deptCalculations: string | null;
    commercialGroups: string[];
  };
};

// ────────────── подписки (менеджер — §9; эти типы живут в er-types.ts) ──────────────
export type ErChangeScope =
  | { kind: "records"; entityId: string } // канал "er:rec:<entityId>", filter entity_id=eq.<entityId>
  | { kind: "records"; entityId: "*" } // все записи — только по явной необходимости
  | { kind: "table"; table: string; filter?: string }; // прочая таблица публикации; filter — синтаксис PostgREST
export type ErChangeEvent = {
  scope: ErChangeScope;
  event: "INSERT" | "UPDATE" | "DELETE";
  recordId: string | null;
  entityId: string | null;
};
