import * as XLSX from "xlsx";
import { canExportUsers, canField, type Role } from "@/entities/access";
import {
  createServerValueContext,
  erRecordsPage,
  erViewerContext,
  formatRecordFieldValue,
  getEntityFieldDisplayName,
  getEntityHiddenListOptionIds,
  toEntityRecord,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityRecordSort,
  type ErLabels,
  type ErPageQuery,
  type ErRecordView,
} from "@/entities/entity";
import { todayIsoDate } from "@/shared/lib/business-days";
import type { EntityFiltersState } from "../ui/EntityBrowseFilters";
import { filtersToEr } from "../ui/use-entity-table-page";

const EXPORT_PAGE_SIZE = 1000;

/** Excel reads a leading `=`/`+`/`-`/`@` as a formula — neutralize text cells. */
function safeText(value: string): string {
  return /^[=+\-@]/.test(value.trimStart()) ? `'${value}` : value;
}

function exportCellText(value: string): string {
  const text = value.trim();
  if (!text || text === "—") return "";
  return safeText(text);
}

/** Fields the role may see. File blobs are not spreadsheet values. */
export function usersExportFields(
  role: Role | null | undefined,
  entity: Entity,
): EntityField[] {
  return entity.fields.filter(
    (field) =>
      field.type !== "file" && canField(role, entity.id, field.id, "view"),
  );
}

function hiddenOptionQuery(
  entity: Entity,
  entities: readonly Entity[],
): Record<string, string[]> | undefined {
  const hidden = getEntityHiddenListOptionIds(entity, entities);
  const out: Record<string, string[]> = {};
  for (const [fieldId, ids] of hidden) {
    const list = [...ids];
    if (list.length > 0) out[fieldId] = list;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function fetchUsersExportPages(query: ErPageQuery, entityId: string) {
  const items: ErRecordView[] = [];
  const labels: ErLabels = {};
  let offset = 0;
  let shown = Number.POSITIVE_INFINITY;
  let permissions:
    | Awaited<ReturnType<typeof erRecordsPage>>["permissions"]
    | null = null;

  while (offset < shown) {
    const page = await erRecordsPage(entityId, {
      ...query,
      offset,
      limit: EXPORT_PAGE_SIZE,
    });
    permissions = page.permissions;
    if (!page.permissions.read) {
      throw new Error("Недостаточно прав для чтения пользователей");
    }
    items.push(...page.items);
    Object.assign(labels, page.labels);
    shown = Math.max(0, page.total.filtered - page.total.hidden);
    offset += EXPORT_PAGE_SIZE;
    if (page.items.length < EXPORT_PAGE_SIZE) break;
  }

  return { items, labels, permissions };
}

export function buildUsersWorkbook(input: {
  fields: readonly EntityField[];
  rows: readonly string[][];
}): XLSX.WorkBook {
  const header = input.fields.map((field) =>
    safeText(getEntityFieldDisplayName(field)),
  );
  const body = input.rows.map((row) => row.map((cell) => safeText(cell)));
  const sheet = XLSX.utils.aoa_to_sheet([header, ...body]);
  sheet["!cols"] = input.fields.map((field, index) => {
    let width = getEntityFieldDisplayName(field).length;
    for (const row of body) {
      width = Math.max(width, row[index]?.length ?? 0);
    }
    return { wch: Math.min(48, Math.max(12, width + 2)) };
  });
  sheet["!autofilter"] = {
    ref: XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: body.length, c: Math.max(0, input.fields.length - 1) },
    }),
  };
  sheet["!views"] = [{ state: "frozen", ySplit: 1 }];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Пользователи");
  return workbook;
}

export function usersExportFileName(date = todayIsoDate()): string {
  return `Пользователи-${date}.xlsx`;
}

/**
 * Download the Users list the role can see: current search, filters and sort,
 * every filled field the role may view.
 */
export async function downloadUsersExport(input: {
  role: Role | null | undefined;
  entity: Entity;
  entities: readonly Entity[];
  search: string;
  filters: EntityFiltersState;
  sort: EntityRecordSort | null;
  showHidden: boolean;
}): Promise<number> {
  const { role, entity } = input;
  if (!canExportUsers(role, entity.id)) {
    throw new Error("Недостаточно прав для выгрузки пользователей");
  }

  const fields = usersExportFields(role, entity);
  if (fields.length === 0) {
    throw new Error("Нет полей, доступных для выгрузки");
  }

  const filterFields = entity.fields.filter((field) => input.filters[field.id]);
  const erFilters = filtersToEr(input.filters, filterFields);
  const search = input.search.trim();
  const query: ErPageQuery = {
    search: search || null,
    filters: erFilters.length > 0 ? erFilters : undefined,
    sort: input.sort
      ? { field: input.sort.fieldId, dir: input.sort.direction }
      : null,
    showHidden: input.showHidden || undefined,
    hiddenOptionIds: hiddenOptionQuery(entity, input.entities),
  };

  const [{ items, labels, permissions }, viewer] = await Promise.all([
    fetchUsersExportPages(query, entity.id),
    erViewerContext(),
  ]);

  const visibleFields = fields.filter((field) => {
    const access = permissions?.fields[field.id];
    return access ? access.view : true;
  });
  if (visibleFields.length === 0) {
    throw new Error("Нет полей, доступных для выгрузки");
  }

  const records: EntityRecord[] = items.map(toEntityRecord);
  const ctx = createServerValueContext({
    entities: input.entities,
    viewer,
    sources: [
      {
        kind: "page",
        entityId: entity.id,
        data: {
          items,
          total: {
            visible: records.length,
            filtered: records.length,
            hidden: 0,
          },
          labels,
          aggregates: {},
          facets: {},
          permissions: permissions ?? {
            read: true,
            create: false,
            update: false,
            delete: false,
            fields: {},
          },
        },
      },
    ],
    labels,
    formulaSource: "server",
  });

  const rows = records.map((record) =>
    visibleFields.map((field) =>
      exportCellText(formatRecordFieldValue(ctx, entity, record, field)),
    ),
  );

  XLSX.writeFile(
    buildUsersWorkbook({ fields: visibleFields, rows }),
    usersExportFileName(),
  );
  return records.length;
}
