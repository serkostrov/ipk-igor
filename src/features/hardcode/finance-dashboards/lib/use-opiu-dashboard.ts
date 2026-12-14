import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getCurrentUserRecordId } from "@/entities/entity";
import {
  EMPTY_OPIU_SLICES,
  fetchOpiuSlices,
  type OpiuLegalOption,
} from "../../opiu/api/opiu-slices-api";
import {
  buildProfitLossReport,
  getProfitLossRow,
  profitLossPercentValue,
  sumProfitLossValues,
} from "../../opiu/model/calculation";
import { buildProfitLossPeriodMonths } from "../../opiu/model/months";
import {
  EXPENSE_BLOCKS,
  buildOpiuMonthlyChartData,
  buildOpiuProfitComparisonData,
  type OpiuMonthlyChartData,
  type OpiuProfitComparisonPoint,
} from "../model/opiu-dashboard-data";
import type { ProfitLossReport } from "../../opiu/model/types";

export type OpiuExpenseBlock = {
  key: string;
  title: string;
  color: string;
  amount: number;
  revenuePercent: number;
  totalExpensePercent: number;
  details: Array<{
    key: string;
    label: string;
    amount: number;
    revenuePercent: number;
  }>;
};

export function useOpiuDashboard(input: {
  dateFrom: string;
  dateTo: string;
  selectedLegalIds: readonly string[];
  enabled: boolean;
}): {
  report: ProfitLossReport;
  monthly: OpiuMonthlyChartData[];
  profitComparison: OpiuProfitComparisonPoint[];
  expenseBlocks: OpiuExpenseBlock[];
  legalEntities: OpiuLegalOption[];
  hasActsEntity: boolean;
  hasDdsEntity: boolean;
  hasArticlesEntity: boolean;
} {
  const query = useAsyncValue(async () => {
    if (!input.enabled) return EMPTY_OPIU_SLICES;
    return fetchOpiuSlices({ userId: getCurrentUserRecordId() });
  }, [input.enabled]);
  if (query.status === "error") throw query.error;
  const slices = query.status === "ready" ? query.value : EMPTY_OPIU_SLICES;

  const computed = useMemo(() => {
    if (query.status !== "ready" || !input.enabled) {
      return {
        report: buildProfitLossReport({
          months: [],
          acts: [],
          entries: [],
          categories: [],
        }),
        monthly: [] as OpiuMonthlyChartData[],
        profitComparison: [] as OpiuProfitComparisonPoint[],
        expenseBlocks: [] as OpiuExpenseBlock[],
      };
    }

    const months = buildProfitLossPeriodMonths(input.dateFrom, input.dateTo);
    const legalSet =
      input.selectedLegalIds.length > 0
        ? new Set(input.selectedLegalIds)
        : null;
    const acts = legalSet
      ? slices.acts.filter(
          (item) =>
            item.legal_entity_id != null && legalSet.has(item.legal_entity_id),
        )
      : slices.acts;
    const entries = legalSet
      ? slices.entries.filter(
          (item) =>
            item.legal_entity_id != null && legalSet.has(item.legal_entity_id),
        )
      : slices.entries;

    const report = buildProfitLossReport({
      months,
      acts,
      entries,
      categories: slices.categories,
    });

    const rowTotal = (key: string) => {
      const row = getProfitLossRow(report, key);
      return row ? (row.total ?? sumProfitLossValues(row.values)) : 0;
    };

    const expenseBlocks: OpiuExpenseBlock[] = EXPENSE_BLOCKS.map((block) => {
      const amount = rowTotal(block.key);
      return {
        key: block.key,
        title: block.title,
        color: block.color,
        amount,
        revenuePercent: profitLossPercentValue(amount, report.revenueTotal),
        totalExpensePercent: profitLossPercentValue(
          amount,
          report.totalExpenses,
        ),
        details: block.detailKeys
          .map((key) => {
            const row = getProfitLossRow(report, key);
            const value = row
              ? (row.total ?? sumProfitLossValues(row.values))
              : 0;
            return {
              key,
              label: row?.label ?? key,
              amount: value,
              revenuePercent: profitLossPercentValue(
                value,
                report.revenueTotal,
              ),
            };
          })
          .filter((item) => item.amount !== 0)
          .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
      };
    }).filter((block) => block.amount !== 0);

    return {
      report,
      monthly: buildOpiuMonthlyChartData(report, months),
      profitComparison: buildOpiuProfitComparisonData(report, months),
      expenseBlocks,
    };
  }, [
    query.status,
    slices,
    input.enabled,
    input.dateFrom,
    input.dateTo,
    input.selectedLegalIds,
  ]);

  return {
    ...computed,
    legalEntities: slices.legalEntities,
    hasActsEntity: slices.hasActs,
    hasDdsEntity: slices.hasOperations,
    hasArticlesEntity: slices.hasArticles,
  };
}
