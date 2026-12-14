import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import type {
  ProfitLossActSource,
  ProfitLossCashflowSource,
  ProfitLossCategorySource,
} from "../model/types";

export type OpiuViewer = { userId: string | null };

export type OpiuLegalOption = { id: string; name: string };

export type OpiuSlices = {
  acts: ProfitLossActSource[];
  entries: ProfitLossCashflowSource[];
  categories: ProfitLossCategorySource[];
  legalEntities: OpiuLegalOption[];
  hasActs: boolean;
  hasOperations: boolean;
  hasArticles: boolean;
};

export const EMPTY_OPIU_SLICES: OpiuSlices = {
  acts: [],
  entries: [],
  categories: [],
  legalEntities: [],
  hasActs: false,
  hasOperations: false,
  hasArticles: false,
};

/** Raw RPC payload (shapes already match the ProfitLoss* source types). */
type RpcSlices = {
  acts?: ProfitLossActSource[];
  entries?: ProfitLossCashflowSource[];
  categories?: ProfitLossCategorySource[];
  legalEntities?: OpiuLegalOption[];
  meta?: {
    hasActs?: boolean;
    hasOperations?: boolean;
    hasArticles?: boolean;
  };
};

/**
 * Fetch the normalized OPIU (P&L) source arrays from the backend RPC. The server
 * reads the shared `dds_settings` config (operations + articles blocks, plus the
 * OPIU-only acts block and rbpMonths slot) and resolves every record join; the
 * client only passes { userId } and feeds these arrays to the pure calculation
 * core (opiu/model/calculation.ts). Returns empty slices when Supabase is off.
 */
export async function fetchOpiuSlices(viewer: OpiuViewer): Promise<OpiuSlices> {
  if (!isSupabaseConfigured || !supabase) return EMPTY_OPIU_SLICES;
  const { data, error } = await supabase.rpc("opiu_report_slices", {
    p_viewer: { userId: viewer.userId },
  });
  if (error) throw error;
  const res = (data ?? null) as RpcSlices | null;
  return {
    acts: res?.acts ?? [],
    entries: res?.entries ?? [],
    categories: res?.categories ?? [],
    legalEntities: res?.legalEntities ?? [],
    hasActs: res?.meta?.hasActs ?? false,
    hasOperations: res?.meta?.hasOperations ?? false,
    hasArticles: res?.meta?.hasArticles ?? false,
  };
}
