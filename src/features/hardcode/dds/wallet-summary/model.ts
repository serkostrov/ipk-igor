import {
  buildEntityCashFlowRows,
  getEntityRelationTargetId,
  getRecordFieldNumber,
  isEntityNumericFieldType,
  type Entity,
  type EntityAggregateRow,
  type EntityCashFlowPeriod,
  type EntityField,
  type EntityPageAggregateCashFlow,
  type EntityPageAggregatePanel,
  type EntityRecord,
  type EntityValueContext,
} from "@/entities/entity";
import { isDdsOperationsEntity } from "../match";
import {
  matchWalletPart,
  WALLET_PART_LABELS,
  WALLET_PARTS,
  type WalletPart,
} from "../wallet-parts";

const WALLET_FIELD_NAMES = ["Кошелёк", "Кошелек"] as const;
const WALLET_PART_FIELD_NAMES = ["Часть кошелька"] as const;
const WALLETS_ENTITY_NAMES = ["Кошельки", "Кошелёк", "Кошелек"] as const;
/**
 * Fallback names for the settlement-account balance on «Кошельки».
 * In production this field is often literally «Расчётный счёт».
 */
const STARTING_BALANCE_FIELD_NAMES = [
  "Расчетный счет",
  "Расчётный счёт",
  "Начальный остаток",
  "Остаток на начало",
  "Начальный баланс",
] as const;
const DATE_FIELD_NAMES = ["Дата"] as const;
const DIRECTION_FIELD_NAMES = ["Движение", "Вид движения"] as const;
const AMOUNT_FIELD_NAMES = ["С НДС", "Сумма с НДС", "Сумма"] as const;
const INCOME_OPTION_NAMES = ["Приход", "Доход", "Поступление"] as const;
const EXPENSE_OPTION_NAMES = ["Расход", "Выбытие"] as const;

function normalizeName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

function fieldNameMatches(
  field: Pick<EntityField, "name">,
  labels: readonly string[],
): boolean {
  const name = normalizeName(field.name);
  return labels.some((label) => normalizeName(label) === name);
}

function findWalletFieldId(
  entity: Entity,
  entities: readonly Entity[],
): string | null {
  const byName = entity.fields.find((field) => {
    if (field.type !== "relation") return false;
    return fieldNameMatches(field, WALLET_FIELD_NAMES);
  });
  if (byName) return byName.id;

  const walletEntityIds = new Set(
    entities
      .filter((item) => {
        const names = [item.name, item.namePlural].map(normalizeName);
        return WALLETS_ENTITY_NAMES.some((label) =>
          names.includes(normalizeName(label)),
        );
      })
      .map((item) => item.id),
  );
  if (walletEntityIds.size === 0) return null;

  const byRelation = entity.fields.find(
    (field) =>
      field.type === "relation" &&
      field.relationEntityId != null &&
      walletEntityIds.has(field.relationEntityId),
  );
  return byRelation?.id ?? null;
}

function findWalletPartFieldId(entity: Entity): string | null {
  const exact = entity.fields.find((item) =>
    fieldNameMatches(item, WALLET_PART_FIELD_NAMES),
  );
  if (exact) return exact.id;

  // Soft match: «часть» + «кошел» (covers wording / typo variants).
  const soft = entity.fields.find((item) => {
    const name = normalizeName(item.name).replaceAll("ё", "е");
    return name.includes("часть") && name.includes("кошел");
  });
  return soft?.id ?? null;
}

function findWalletsEntity(
  opsEntity: Entity,
  entities: readonly Entity[],
  walletFieldId: string,
): Entity | null {
  const field = opsEntity.fields.find((item) => item.id === walletFieldId);
  const targetId = field ? getEntityRelationTargetId(field) : null;
  if (targetId) {
    return entities.find((item) => item.id === targetId) ?? null;
  }
  return (
    entities.find((item) => {
      const names = [item.name, item.namePlural].map(normalizeName);
      return WALLETS_ENTITY_NAMES.some((label) =>
        names.includes(normalizeName(label)),
      );
    }) ?? null
  );
}

/**
 * Balance fields on the wallets catalog, keyed by wallet part.
 * Names match part labels (Расчетный счет / Депозит / …).
 */
function findWalletPartBalanceFields(
  walletsEntity: Entity,
): Map<WalletPart, EntityField> {
  const byPart = new Map<WalletPart, EntityField>();
  for (const part of WALLET_PARTS) {
    const labels =
      part === "main"
        ? [WALLET_PART_LABELS[part], ...STARTING_BALANCE_FIELD_NAMES]
        : [WALLET_PART_LABELS[part]];
    const field = walletsEntity.fields.find(
      (item) =>
        isEntityNumericFieldType(item.type) && fieldNameMatches(item, labels),
    );
    if (field) byPart.set(part, field);
  }
  return byPart;
}

function readWalletFieldNumber(
  ctx: EntityValueContext,
  walletsEntity: Entity,
  walletId: string,
  field: EntityField,
): number {
  const record = ctx.getRecord(walletsEntity.id, walletId);
  if (!record) return 0;
  return getRecordFieldNumber(ctx, walletsEntity, record, field) ?? 0;
}

/**
 * Seeds cash-flow opening from legal-entity wallet catalog balances
 * (Расчетный счет / Депозит / Овердрафт / Факторинг), then adds ops before
 * `period.from` (already in `cashFlow.opening` when set).
 */
function applyWalletStartingBalances(
  ctx: EntityValueContext,
  opsEntity: Entity,
  setup: DdsWalletSummarySetup,
  rows: readonly EntityAggregateRow[],
): EntityAggregateRow[] {
  const walletsEntity = findWalletsEntity(
    opsEntity,
    ctx.entities,
    setup.walletFieldId,
  );
  if (!walletsEntity) return [...rows];

  const partFields = findWalletPartBalanceFields(walletsEntity);
  if (partFields.size === 0) return [...rows];

  return rows.map((row) => {
    if (!row.cashFlow) return row;

    const walletGroup =
      row.groups.find((group) => group.fieldId === setup.walletFieldId) ??
      row.groups[0];
    const walletId = walletGroup?.valueId ?? "";
    if (!walletId) return row;

    let seed = 0;
    const partGroup = setup.walletPartFieldId
      ? row.groups.find((group) => group.fieldId === setup.walletPartFieldId)
      : undefined;

    if (partGroup) {
      const part =
        matchWalletPart(partGroup.valueId) ?? matchWalletPart(partGroup.label);
      const field = part ? partFields.get(part) : undefined;
      seed = field
        ? readWalletFieldNumber(ctx, walletsEntity, walletId, field)
        : 0;
    } else {
      // Wallet total: settlement + deposit balances (credit limits excluded).
      for (const part of ["main", "deposit"] as const) {
        const field = partFields.get(part);
        if (!field) continue;
        seed += readWalletFieldNumber(ctx, walletsEntity, walletId, field);
      }
      if (seed === 0 && !partFields.has("main") && !partFields.has("deposit")) {
        const fallback = partFields.values().next().value;
        if (fallback) {
          seed = readWalletFieldNumber(ctx, walletsEntity, walletId, fallback);
        }
      }
    }

    const opsOpening = row.cashFlow.opening;
    const opening = seed + (opsOpening ?? 0);
    return {
      ...row,
      cashFlow: {
        ...row.cashFlow,
        opening,
        closing: opening + row.cashFlow.income - row.cashFlow.expense,
      },
    };
  });
}

function findListOptionIds(
  field: EntityField,
  labels: readonly string[],
): string[] {
  const wanted = new Set(labels.map(normalizeName));
  return field.listOptions
    .filter((option) => wanted.has(normalizeName(option.name)))
    .map((option) => option.id);
}

/**
 * Prefer pageLayout cashFlow; otherwise infer from typical DDS field names.
 */
export function resolveDdsCashFlowConfig(
  entity: Entity,
): EntityPageAggregateCashFlow | null {
  const panel = entity.pageLayout?.panels.find(
    (item): item is EntityPageAggregatePanel => item.type === "aggregate",
  );
  if (panel?.cashFlow) return panel.cashFlow;

  const dateField = entity.fields.find(
    (field) =>
      field.type === "datetime" && fieldNameMatches(field, DATE_FIELD_NAMES),
  );
  const directionField = entity.fields.find(
    (field) =>
      field.type === "list" && fieldNameMatches(field, DIRECTION_FIELD_NAMES),
  );
  const amountField = entity.fields.find(
    (field) =>
      isEntityNumericFieldType(field.type) &&
      fieldNameMatches(field, AMOUNT_FIELD_NAMES),
  );
  if (!dateField || !directionField || !amountField) return null;

  const incomeOptionIds = findListOptionIds(
    directionField,
    INCOME_OPTION_NAMES,
  );
  const expenseOptionIds = findListOptionIds(
    directionField,
    EXPENSE_OPTION_NAMES,
  );
  if (incomeOptionIds.length === 0 || expenseOptionIds.length === 0) {
    return null;
  }

  return {
    dateFieldId: dateField.id,
    directionFieldId: directionField.id,
    amountFieldId: amountField.id,
    incomeOptionIds,
    expenseOptionIds,
  };
}

export type DdsWalletSummarySetup = {
  panel: EntityPageAggregatePanel;
  cashFlow: EntityPageAggregateCashFlow;
  walletFieldId: string;
  /** List field «Часть кошелька»; null when the entity has no such field. */
  walletPartFieldId: string | null;
};

/**
 * Resolves cash-flow config + wallet group field for the DDS hardcode summary.
 * Returns null when the entity is not DDS ops or required config is missing.
 */
export function resolveDdsWalletSummarySetup(
  entity: Entity,
  entities: readonly Entity[],
): DdsWalletSummarySetup | null {
  if (!isDdsOperationsEntity(entity)) return null;

  const cashFlow = resolveDdsCashFlowConfig(entity);
  if (!cashFlow) return null;

  const walletFieldId = findWalletFieldId(entity, entities);
  if (!walletFieldId) return null;

  const walletPartFieldId = findWalletPartFieldId(entity);

  const panel: EntityPageAggregatePanel = {
    id: "hardcode-dds-wallet-summary",
    type: "aggregate",
    title: null,
    groupFieldIds: [walletFieldId],
    valueFieldIds: [],
    showRecordCount: false,
    cashFlow,
  };

  return { panel, cashFlow, walletFieldId, walletPartFieldId };
}

export function buildDdsWalletSummaryRows(
  ctx: EntityValueContext,
  entity: Entity,
  historyRecords: readonly EntityRecord[],
  setup: DdsWalletSummarySetup,
  period: EntityCashFlowPeriod,
  panel: EntityPageAggregatePanel = setup.panel,
): EntityAggregateRow[] {
  const rows = buildEntityCashFlowRows(
    ctx,
    entity,
    historyRecords,
    panel,
    period,
  );
  return applyWalletStartingBalances(ctx, entity, setup, rows);
}

/**
 * Cash-flow rows grouped by wallet × «Часть кошелька».
 * Empty when the entity has no wallet-part list field.
 */
export function buildDdsWalletPartSummaryRows(
  ctx: EntityValueContext,
  entity: Entity,
  historyRecords: readonly EntityRecord[],
  setup: DdsWalletSummarySetup,
  period: EntityCashFlowPeriod,
): EntityAggregateRow[] {
  if (!setup.walletPartFieldId) return [];

  const panel: EntityPageAggregatePanel = {
    ...setup.panel,
    id: "hardcode-dds-wallet-part-summary",
    groupFieldIds: [setup.walletFieldId, setup.walletPartFieldId],
  };

  const rows = buildEntityCashFlowRows(
    ctx,
    entity,
    historyRecords,
    panel,
    period,
  );
  return applyWalletStartingBalances(ctx, entity, setup, rows);
}

/**
 * True when the page-layout aggregate is the DDS wallet cash-flow summary
 * (grouped by the wallet relation, or another relation to the same catalog).
 */
export function isDdsWalletCashFlowPanel(
  panel: EntityPageAggregatePanel,
  setup: DdsWalletSummarySetup | null,
  opsEntity?: Entity,
): boolean {
  if (!setup || !panel.cashFlow) return false;
  if (panel.groupFieldIds.includes(setup.walletFieldId)) return true;
  if (!opsEntity) return false;

  const walletField = opsEntity.fields.find(
    (field) => field.id === setup.walletFieldId,
  );
  const walletTarget = walletField
    ? getEntityRelationTargetId(walletField)
    : null;
  if (!walletTarget) return false;

  const firstId = panel.groupFieldIds[0];
  if (!firstId) return false;
  const first = opsEntity.fields.find((field) => field.id === firstId);
  if (!first || first.type !== "relation") return false;
  return getEntityRelationTargetId(first) === walletTarget;
}

export type DdsWalletCashFlow = {
  opening: number | null;
  income: number;
  expense: number;
  closing: number;
};

export type DdsWalletPartBreakdownRow = {
  key: string;
  part: WalletPart | null;
  label: string;
  cashFlow: DdsWalletCashFlow;
};

function mergeCashFlow(
  left: DdsWalletCashFlow,
  right: DdsWalletCashFlow,
): DdsWalletCashFlow {
  return {
    opening:
      left.opening == null && right.opening == null
        ? null
        : (left.opening ?? 0) + (right.opening ?? 0),
    income: left.income + right.income,
    expense: left.expense + right.expense,
    closing: left.closing + right.closing,
  };
}

function cashFlowHasActivity(cf: DdsWalletCashFlow): boolean {
  return (
    (cf.opening != null && cf.opening !== 0) ||
    cf.income !== 0 ||
    cf.expense !== 0 ||
    cf.closing !== 0
  );
}

/**
 * Ordered wallet-part breakdown for one wallet from wallet×part cash-flow rows.
 * Known parts first (canonical labels), then unknown / empty values.
 */
export function buildDdsWalletPartBreakdown(
  partRows: readonly EntityAggregateRow[],
  walletValueId: string,
): DdsWalletPartBreakdownRow[] {
  const forWallet = partRows.filter(
    (row) => (row.groups[0]?.valueId ?? "") === walletValueId,
  );

  const byPart = new Map<WalletPart, DdsWalletPartBreakdownRow>();
  const extras = new Map<string, DdsWalletPartBreakdownRow>();

  for (const row of forWallet) {
    if (!row.cashFlow) continue;
    const valueId = row.groups[1]?.valueId ?? "";
    const rawLabel = row.groups[1]?.label?.trim() ?? "";
    const part = matchWalletPart(valueId) ?? matchWalletPart(rawLabel);
    const cashFlow: DdsWalletCashFlow = {
      opening: row.cashFlow.opening,
      income: row.cashFlow.income,
      expense: row.cashFlow.expense,
      closing: row.cashFlow.closing,
    };

    if (part) {
      const existing = byPart.get(part);
      byPart.set(part, {
        key: part,
        part,
        label: WALLET_PART_LABELS[part],
        cashFlow: existing
          ? mergeCashFlow(existing.cashFlow, cashFlow)
          : cashFlow,
      });
      continue;
    }

    const label =
      valueId.length === 0 || rawLabel.length === 0 ? "Не указано" : rawLabel;
    const key = `other:${valueId || label}`;
    const existing = extras.get(key);
    extras.set(key, {
      key,
      part: null,
      label,
      cashFlow: existing
        ? mergeCashFlow(existing.cashFlow, cashFlow)
        : cashFlow,
    });
  }

  const ordered: DdsWalletPartBreakdownRow[] = [];
  for (const part of WALLET_PARTS) {
    const row = byPart.get(part);
    if (row && cashFlowHasActivity(row.cashFlow)) ordered.push(row);
  }
  for (const row of extras.values()) {
    if (cashFlowHasActivity(row.cashFlow)) ordered.push(row);
  }
  return ordered;
}
