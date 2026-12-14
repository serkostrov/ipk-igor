import { useMemo } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getCurrentUserRecordId } from "@/entities/entity";
import {
  EMPTY_OPIU_SLICES,
  fetchOpiuSlices,
  type OpiuLegalOption,
} from "../api/opiu-slices-api";
import { buildProfitLossReport } from "../model/calculation";
import { buildProfitLossYearMonths } from "../model/months";
import type { ProfitLossReport } from "../model/types";

export function useOpiuReport(
  year: number,
  selectedLegalIds: readonly string[] = [],
): {
  report: ProfitLossReport;
  legalEntities: OpiuLegalOption[];
  hasActsEntity: boolean;
  hasDdsEntity: boolean;
  hasArticlesEntity: boolean;
} {
  const query = useAsyncValue(
    () => fetchOpiuSlices({ userId: getCurrentUserRecordId() }),
    [],
  );
  if (query.status === "error") throw query.error;
  const slices = query.status === "ready" ? query.value : EMPTY_OPIU_SLICES;

  const report = useMemo(() => {
    if (query.status !== "ready") {
      return buildProfitLossReport({
        months: [],
        acts: [],
        entries: [],
        categories: [],
      });
    }
    const legalSet =
      selectedLegalIds.length > 0 ? new Set(selectedLegalIds) : null;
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
    return buildProfitLossReport({
      months: buildProfitLossYearMonths(year),
      acts,
      entries,
      categories: slices.categories,
    });
  }, [query.status, slices, year, selectedLegalIds]);

  return {
    report,
    legalEntities: slices.legalEntities,
    hasActsEntity: slices.hasActs,
    hasDdsEntity: slices.hasOperations,
    hasArticlesEntity: slices.hasArticles,
  };
}
