import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getCurrentUserRecordId } from "@/entities/entity";
import { fetchOpiuSlices } from "../api/opiu-slices-api";
import { buildProfitLossReport } from "../model/calculation";
import { buildProfitLossYearMonths } from "../model/months";
import type { ProfitLossReport } from "../model/types";

export function useOpiuReport(year: number): {
  report: ProfitLossReport;
  hasActsEntity: boolean;
  hasDdsEntity: boolean;
  hasArticlesEntity: boolean;
} {
  const value = useAsyncValue(async () => {
    const months = buildProfitLossYearMonths(year);
    const slices = await fetchOpiuSlices({ userId: getCurrentUserRecordId() });
    const report = buildProfitLossReport({
      months,
      acts: slices.acts,
      entries: slices.entries,
      categories: slices.categories,
    });
    return {
      report,
      hasActsEntity: slices.hasActs,
      hasDdsEntity: slices.hasOperations,
      hasArticlesEntity: slices.hasArticles,
    };
  }, [year]);
  if (value.status === "error") throw value.error;
  return value.status === "ready"
    ? value.value
    : {
        report: buildProfitLossReport({
          months: [],
          acts: [],
          entries: [],
          categories: [],
        }),
        hasActsEntity: false,
        hasDdsEntity: false,
        hasArticlesEntity: false,
      };
}
