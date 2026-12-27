import { getCurrentUserRecordId } from "@/entities/entity";
import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { isMissingDdsFunction } from "../../dds-registry/api/registry-api";
import {
  EMPTY_DDS_REPORT,
  EMPTY_DDS_REPORT_CATALOGS,
  type DdsReportCatalogs,
  type DdsReportData,
  type DdsReportFilter,
} from "../model/types";

export type DdsReportViewer = { userId: string | null };

/** One period as the server sums it. */
export type DdsReportPeriodInput = { from: string; to: string };

/** The viewer of the report: the signed-in user. */
export function ddsReportViewer(): DdsReportViewer {
  return { userId: getCurrentUserRecordId() };
}

/**
 * Reference data of the report: wallets, legal entities, articles with
 * their tree and the activities in catalog order.
 */
export async function fetchDdsReportCatalogs(
  viewer: DdsReportViewer,
): Promise<DdsReportCatalogs> {
  if (!isSupabaseConfigured || !supabase) return EMPTY_DDS_REPORT_CATALOGS;
  const { data, error } = await supabase.rpc("dds_report_catalogs", {
    p_viewer: { userId: viewer.userId },
  });
  if (error) {
    if (isMissingDdsFunction(error)) return EMPTY_DDS_REPORT_CATALOGS;
    throw error;
  }
  const res = (data ?? null) as Partial<DdsReportCatalogs> | null;
  return {
    wallets: res?.wallets ?? [],
    legalEntities: res?.legalEntities ?? [],
    activities: (res?.activities ?? []).map((activity) => ({
      ...activity,
      isTechnical: activity.isTechnical === true,
    })),
    articles: (res?.articles ?? []).map((article) => ({
      ...article,
      parentId: article.parentId ?? null,
      activityId: article.activityId ?? null,
      movements: article.movements ?? [],
      sort:
        typeof article.sort === "number" && Number.isFinite(article.sort)
          ? article.sort
          : null,
      isTransfer: article.isTransfer === true,
    })),
  };
}

/** The report of neighbouring periods, oldest first. */
export async function fetchDdsReport(
  viewer: DdsReportViewer,
  filter: Pick<DdsReportFilter, "walletIds" | "legalIds">,
  periods: readonly DdsReportPeriodInput[],
): Promise<DdsReportData> {
  if (!isSupabaseConfigured || !supabase || periods.length === 0) {
    return EMPTY_DDS_REPORT;
  }
  const { data, error } = await supabase.rpc("dds_report", {
    p_viewer: { userId: viewer.userId },
    p_filter: {
      walletIds: filter.walletIds,
      legalIds: filter.legalIds,
    },
    p_periods: periods.map((period) => ({
      from: period.from,
      to: period.to,
    })),
  });
  if (error) {
    if (isMissingDdsFunction(error)) return EMPTY_DDS_REPORT;
    throw error;
  }
  const res = (data ?? null) as Partial<DdsReportData> | null;
  return {
    periodCount: res?.periodCount ?? 0,
    wallets: res?.wallets ?? [],
    articles: res?.articles ?? [],
    transfers: res?.transfers ?? [],
    metrics: {
      income: res?.metrics?.income ?? [],
      expense: res?.metrics?.expense ?? [],
      incomeIds: res?.metrics?.incomeIds ?? [],
      expenseIds: res?.metrics?.expenseIds ?? [],
    },
    vat: res?.vat ?? EMPTY_DDS_REPORT.vat,
    refundIds: res?.refundIds ?? [],
  };
}
