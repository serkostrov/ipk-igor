import { extractIsoDate, todayIsoDate } from "@/shared/lib/business-days";
import {
  formatRecordFieldValue,
  getRecordFieldIds,
  getRecordFieldNumber,
  parseEntityListValueIds,
  parseEntityRelationIds,
  type Entity,
  type EntityField,
  type EntityListOption,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { isPaymentRegistryEntity, isPaymentRequestEntity } from "./match";

export const PAYMENT_REGISTRY_COLUMNS = [
  {
    id: "overdue",
    title: "Просроченные платежи",
  },
  {
    id: "due-current-15",
    title: "Оплатить до 15 числа текущего месяца",
  },
  {
    id: "due-current-30",
    title: "Оплатить до 30 числа текущего месяца",
  },
  {
    id: "due-next-15",
    title: "Оплатить до 15 числа следующего месяца",
  },
  {
    id: "waiting",
    title: "Ожидает оплаты",
  },
] as const;

export type PaymentRegistryColumnId =
  (typeof PAYMENT_REGISTRY_COLUMNS)[number]["id"];

export type PaymentRegistryReserveRow = {
  legalId: string;
  legalName: string;
  amount: number;
};

export type PaymentRegistryReserve = {
  rows: PaymentRegistryReserveRow[];
  total: number;
};

const UNASSIGNED_LEGAL_ID = "__none__";
const UNASSIGNED_LEGAL_NAME = "Без юрлица";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

function findFieldByNames(
  entity: Entity,
  names: readonly string[],
  types?: readonly EntityField["type"][],
): EntityField | null {
  const wanted = new Set(names.map((name) => normalizeName(name)));
  return (
    entity.fields.find((field) => {
      if (!wanted.has(normalizeName(field.name))) return false;
      if (types && !types.includes(field.type)) return false;
      return true;
    }) ?? null
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

function addMonths(
  year: number,
  month: number,
  delta: number,
): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/**
 * Column of a registry row.
 * «Ожидает оплаты» always stays in the waiting column.
 * A row on distribution with a desired date before today is overdue.
 * Other distribution rows follow the desired payment date:
 * dates through the 15th of the current month, the rest of the
 * current month (including the 31st), the first half of the next month,
 * and everything later or without a date.
 */
export function paymentRegistryColumnId(
  desiredDate: string | null | undefined,
  today: string = todayIsoDate(),
  statusName?: string | null,
): PaymentRegistryColumnId {
  if (normalizeName(statusName ?? "") === "ожидает оплаты") return "waiting";
  const desired = extractIsoDate(desiredDate);
  const current = extractIsoDate(today);
  if (!desired || !current) return "waiting";
  if (
    normalizeName(statusName ?? "") === "на распределении" &&
    desired < current
  ) {
    return "overdue";
  }

  const [year, month] = current.split("-").map(Number);
  if (!year || !month) return "waiting";

  const current15 = isoDate(year, month, 15);
  const currentEnd = isoDate(year, month, lastDayOfMonth(year, month));
  const next = addMonths(year, month, 1);
  const next15 = isoDate(next.year, next.month, 15);

  if (desired <= current15) return "due-current-15";
  if (desired <= currentEnd) return "due-current-30";
  if (desired <= next15) return "due-next-15";
  return "waiting";
}

export function findPaymentRegistryStatusField(
  entity: Entity,
): EntityField | null {
  return findFieldByNames(entity, ["Статус", "Стадия"], ["list"]);
}

export function paymentRegistryStatusName(
  entity: Entity,
  record: EntityRecord,
): string {
  const field = findPaymentRegistryStatusField(entity);
  if (!field) return "";
  const optionId = parseEntityListValueIds(record.values[field.id])[0] ?? "";
  if (!optionId) return "";
  return (
    (field.listOptions ?? []).find((option) => option.id === optionId)?.name ??
    ""
  );
}

export function isPaymentRegistryPaidRecord(
  entity: Entity,
  record: EntityRecord,
): boolean {
  return (
    normalizeName(paymentRegistryStatusName(entity, record)) === "оплачено"
  );
}

export function isPaymentRegistryPaidStatusOption(
  option: Pick<EntityListOption, "name">,
): boolean {
  return normalizeName(option.name) === "оплачено";
}

/** Paid is an internal mark: the row leaves the registry, the option stays for sync. */
export function excludePaymentRegistryPaidStatusOptions(
  entity: Entity,
  field: Pick<EntityField, "id">,
  options: readonly EntityListOption[],
): EntityListOption[] {
  if (!isPaymentRegistryEntity(entity)) return [...options];
  const statusField = findPaymentRegistryStatusField(entity);
  if (!statusField || statusField.id !== field.id) return [...options];
  return options.filter((option) => !isPaymentRegistryPaidStatusOption(option));
}

export function isPaymentRegistryWaitingRecord(
  entity: Entity,
  record: EntityRecord,
): boolean {
  return (
    normalizeName(paymentRegistryStatusName(entity, record)) ===
    "ожидает оплаты"
  );
}

export function isPaymentRegistryDistributionRecord(
  entity: Entity,
  record: EntityRecord,
): boolean {
  return (
    normalizeName(paymentRegistryStatusName(entity, record)) ===
    "на распределении"
  );
}

function readFieldDate(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
  field: EntityField,
): string | null {
  const displayed = formatRecordFieldValue(ctx, entity, record, field);
  return (
    extractIsoDate(displayed) ?? extractIsoDate(record.values[field.id] ?? "")
  );
}

function requestDesiredDate(
  ctx: EntityValueContext,
  paymentEntity: Entity,
  payment: EntityRecord,
): string | null {
  const link = findFieldByNames(
    paymentEntity,
    ["Заявка на оплату", "Заявки на оплату"],
    ["relation"],
  );
  if (!link) return null;
  const requestId = parseEntityRelationIds(payment.values[link.id])[0] ?? "";
  if (!requestId) return null;
  const requestRef = ctx.recordById.get(requestId);
  if (!requestRef || !isPaymentRequestEntity(requestRef.entity)) return null;
  const desired = findFieldByNames(
    requestRef.entity,
    ["Желаемая дата платежа", "Дата платежа"],
    ["datetime"],
  );
  if (!desired) return null;
  return readFieldDate(ctx, requestRef.entity, requestRef.record, desired);
}

/** Desired payment date of a registry row, from the copied lookup or the request. */
export function paymentRegistryDesiredDate(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
): string | null {
  const field = findFieldByNames(
    entity,
    ["Желаемая дата платежа"],
    ["lookup", "datetime"],
  );
  if (field) {
    const fromRegistry = readFieldDate(ctx, entity, record, field);
    if (fromRegistry) return fromRegistry;
  }
  return requestDesiredDate(ctx, entity, record);
}

function registryAmount(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
): number {
  const gross = findFieldByNames(
    entity,
    ["Сумма с НДС"],
    ["formula", "number"],
  );
  const net = findFieldByNames(
    entity,
    ["Сумма платежа (без НДС)", "Сумма без НДС"],
    ["number", "formula"],
  );
  const grossValue = gross
    ? getRecordFieldNumber(ctx, entity, record, gross)
    : null;
  if (grossValue != null) return grossValue;
  const netValue = net ? getRecordFieldNumber(ctx, entity, record, net) : null;
  return netValue ?? 0;
}

function legalRef(
  ctx: EntityValueContext,
  entity: Entity,
  record: EntityRecord,
): { id: string; name: string } {
  const field = findFieldByNames(entity, ["Юрлицо", "Юридическое лицо"]);
  if (!field) {
    return { id: UNASSIGNED_LEGAL_ID, name: UNASSIGNED_LEGAL_NAME };
  }
  const id = getRecordFieldIds(ctx, entity, record, field)[0]?.trim() ?? "";
  const name = formatRecordFieldValue(ctx, entity, record, field).trim();
  if (!id) {
    return { id: UNASSIGNED_LEGAL_ID, name: UNASSIGNED_LEGAL_NAME };
  }
  return {
    id,
    name: name && name !== "—" ? name : UNASSIGNED_LEGAL_NAME,
  };
}

/**
 * Money reserved for payments waiting to be paid.
 * Amounts follow the DDS remainder basis: «Сумма с НДС».
 */
export function buildPaymentRegistryReserve(
  ctx: EntityValueContext,
  entity: Entity,
  records: readonly EntityRecord[],
): PaymentRegistryReserve {
  const grouped = new Map<string, PaymentRegistryReserveRow>();
  let total = 0;
  for (const record of records) {
    if (!isPaymentRegistryWaitingRecord(entity, record)) continue;
    const amount = registryAmount(ctx, entity, record);
    const legal = legalRef(ctx, entity, record);
    const current = grouped.get(legal.id);
    if (current) {
      current.amount += amount;
    } else {
      grouped.set(legal.id, {
        legalId: legal.id,
        legalName: legal.name,
        amount,
      });
    }
    total += amount;
  }
  const rows = [...grouped.values()].sort((left, right) =>
    left.legalName.localeCompare(right.legalName, "ru"),
  );
  return { rows, total };
}

/** Current wallet remainder minus money already reserved for waiting payments. */
export function paymentRegistryUnallocatedRemainder(
  remainder: number,
  reserve: number,
): number {
  return remainder - reserve;
}

function normalizeLegalName(value: string): string {
  return normalizeName(value)
    .replaceAll('"', "")
    .replaceAll("«", "")
    .replaceAll("»", "");
}

/** Reserve of a legal entity, matched by id and then by display name. */
export function paymentRegistryReserveAmount(
  reserve: PaymentRegistryReserve,
  legalId: string,
  legalName: string,
): number {
  const id = legalId.trim();
  if (id) {
    const byId = reserve.rows.find((row) => row.legalId === id);
    if (byId) return byId.amount;
  }
  const wanted = normalizeLegalName(legalName);
  if (!wanted) return 0;
  return (
    reserve.rows.find((row) => normalizeLegalName(row.legalName) === wanted)
      ?.amount ?? 0
  );
}

export function paymentRegistryColumnAmount(
  ctx: EntityValueContext,
  entity: Entity,
  records: readonly EntityRecord[],
): number {
  return records.reduce(
    (sum, record) => sum + registryAmount(ctx, entity, record),
    0,
  );
}
