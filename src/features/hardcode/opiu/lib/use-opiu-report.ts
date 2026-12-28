import { useMemo } from "react";
import {
  EMPTY_OPIU_SLICES,
  type OpiuLegalOption,
} from "../api/opiu-slices-api";
import { buildProfitLossReport } from "../model/calculation";
import { buildProfitLossYearMonths } from "../model/months";
import type { ProfitLossReport } from "../model/types";
import { useOpiuSlices } from "./use-opiu-slices";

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
  const query = useOpiuSlices();
  if (query.isError) throw query.error;
  const ready = query.data;
  const slices = ready ?? EMPTY_OPIU_SLICES;

  const report = useMemo(() => {
    if (!ready) {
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
  }, [ready, slices, year, selectedLegalIds]);

  return {
    report,
    legalEntities: slices.legalEntities,
    hasActsEntity: slices.hasActs,
    hasDdsEntity: slices.hasOperations,
    hasArticlesEntity: slices.hasArticles,
  };
}
