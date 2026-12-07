import { useMemo } from "react";
import {
  getEntityListOption,
  resolveEntityListFieldOptions,
  useEntityConfig,
  useEntityValueContext,
  type Entity,
  type EntityAggregateRow,
  type EntityRecord,
} from "@/entities/entity";
import { fromDayNumber } from "@/shared/lib/business-days";
import { matchWalletPart, type WalletPart } from "../wallet-parts";
import {
  buildDdsWalletPartSummaryRows,
  buildDdsWalletSummaryRows,
  resolveDdsWalletSummarySetup,
  type DdsWalletCashFlow,
  type DdsWalletSummarySetup,
} from "./model";

function resolvePartFromGroup(
  entity: Entity,
  entities: readonly Entity[],
  walletPartFieldId: string | null,
  valueId: string,
  label: string,
): WalletPart | null {
  const direct = matchWalletPart(valueId) ?? matchWalletPart(label);
  if (direct) return direct;
  if (!walletPartFieldId || !valueId) return null;
  const field = entity.fields.find((item) => item.id === walletPartFieldId);
  if (!field) return null;
  const option = getEntityListOption(
    resolveEntityListFieldOptions(field, entities),
    valueId,
  );
  return option ? matchWalletPart(option.name) : null;
}

export type DdsWalletTimelineColumn = {
  key: string;
  start: number;
  days: number;
};

export type DdsWalletTimelineRow = {
  key: string;
  walletValueId: string;
  label: string;
  byColumn: Record<string, DdsWalletCashFlow | null>;
};

function columnPeriod(column: DdsWalletTimelineColumn) {
  const from = fromDayNumber(column.start);
  const to = fromDayNumber(column.start + Math.max(column.days, 1) - 1);
  return { from, to };
}

type UseDdsWalletTimelineCashFlowOptions = {
  /** When false, skips wallet-part aggregation (footer totals). Default true. */
  includeParts?: boolean;
};

/**
 * Shared wallet × column cash-flow for DDS timeline header and period footer.
 */
export function useDdsWalletTimelineCashFlow(
  entity: Entity,
  historyRecords: readonly EntityRecord[],
  columns: readonly DdsWalletTimelineColumn[],
  options: UseDdsWalletTimelineCashFlowOptions = {},
): {
  setup: DdsWalletSummarySetup | null;
  walletRows: DdsWalletTimelineRow[];
  totalsByColumn: Record<string, DdsWalletCashFlow>;
  walletPartByColumn: Map<
    string,
    Map<WalletPart, Record<string, DdsWalletCashFlow | null>>
  >;
} {
  const includeParts = options.includeParts !== false;
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();

  const setup = useMemo(
    () => resolveDdsWalletSummarySetup(entity, entities),
    [entity, entities],
  );

  const walletRows = useMemo((): DdsWalletTimelineRow[] => {
    if (!setup || columns.length === 0) return [];

    const orderRows = buildDdsWalletSummaryRows(
      valueContext,
      entity,
      historyRecords,
      setup,
      { from: "", to: "" },
    );
    if (orderRows.length === 0) return [];

    const perColumn = new Map<string, EntityAggregateRow[]>();
    for (const column of columns) {
      perColumn.set(
        column.key,
        buildDdsWalletSummaryRows(
          valueContext,
          entity,
          historyRecords,
          setup,
          columnPeriod(column),
        ),
      );
    }

    return orderRows.map((row) => {
      const byColumn: DdsWalletTimelineRow["byColumn"] = {};
      for (const column of columns) {
        const match = perColumn
          .get(column.key)
          ?.find((item) => item.key === row.key);
        byColumn[column.key] = match?.cashFlow
          ? {
              opening: match.cashFlow.opening,
              income: match.cashFlow.income,
              expense: match.cashFlow.expense,
              closing: match.cashFlow.closing,
            }
          : null;
      }
      return {
        key: row.key,
        walletValueId: row.groups[0]?.valueId ?? "",
        label: row.groups[0]?.label ?? "—",
        byColumn,
      };
    });
  }, [columns, entity, historyRecords, setup, valueContext]);

  const totalsByColumn = useMemo(() => {
    const totals: Record<string, DdsWalletCashFlow> = {};
    for (const column of columns) {
      totals[column.key] = {
        opening: null,
        income: 0,
        expense: 0,
        closing: 0,
      };
    }
    for (const row of walletRows) {
      for (const column of columns) {
        const cf = row.byColumn[column.key];
        const acc = totals[column.key]!;
        if (!cf) continue;
        if (cf.opening != null) {
          acc.opening = (acc.opening ?? 0) + cf.opening;
        }
        acc.income += cf.income;
        acc.expense += cf.expense;
        acc.closing += cf.closing;
      }
    }
    return totals;
  }, [columns, walletRows]);

  const walletPartByColumn = useMemo(() => {
    const index = new Map<
      string,
      Map<WalletPart, Record<string, DdsWalletCashFlow | null>>
    >();
    if (!includeParts || !setup?.walletPartFieldId || columns.length === 0) {
      return index;
    }

    function emptyByColumn(): Record<string, DdsWalletCashFlow | null> {
      const byColumn: Record<string, DdsWalletCashFlow | null> = {};
      for (const column of columns) byColumn[column.key] = null;
      return byColumn;
    }

    function ensure(
      walletValueId: string,
      part: WalletPart,
    ): Record<string, DdsWalletCashFlow | null> {
      let byPart = index.get(walletValueId);
      if (!byPart) {
        byPart = new Map();
        index.set(walletValueId, byPart);
      }
      let byColumn = byPart.get(part);
      if (!byColumn) {
        byColumn = emptyByColumn();
        byPart.set(part, byColumn);
      }
      return byColumn;
    }

    for (const column of columns) {
      const rows = buildDdsWalletPartSummaryRows(
        valueContext,
        entity,
        historyRecords,
        setup,
        columnPeriod(column),
      );
      for (const row of rows) {
        const walletValueId = row.groups[0]?.valueId ?? "";
        const part = resolvePartFromGroup(
          entity,
          valueContext.entities,
          setup.walletPartFieldId,
          row.groups[1]?.valueId ?? "",
          row.groups[1]?.label ?? "",
        );
        if (!part || !row.cashFlow) continue;

        const byColumn = ensure(walletValueId, part);
        const next: DdsWalletCashFlow = {
          opening: row.cashFlow.opening,
          income: row.cashFlow.income,
          expense: row.cashFlow.expense,
          closing: row.cashFlow.closing,
        };
        const existing = byColumn[column.key];
        if (existing) {
          byColumn[column.key] = {
            opening:
              existing.opening == null && next.opening == null
                ? null
                : (existing.opening ?? 0) + (next.opening ?? 0),
            income: existing.income + next.income,
            expense: existing.expense + next.expense,
            closing: existing.closing + next.closing,
          };
        } else {
          byColumn[column.key] = next;
        }
      }
    }

    return index;
  }, [columns, entity, historyRecords, includeParts, setup, valueContext]);

  return { setup, walletRows, totalsByColumn, walletPartByColumn };
}
