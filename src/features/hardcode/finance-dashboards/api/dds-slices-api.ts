import { isSupabaseConfigured, supabase } from "@/shared/api/supabase";
import { matchWalletPartFromArticle } from "@/features/hardcode/dds/wallet-parts";
import type {
  DashboardCashflowEntry,
  DashboardCategory,
  DashboardLegalEntity,
  DashboardPlannedItem,
  DashboardProject,
  DashboardWallet,
} from "../model/types";

export type DdsViewer = { userId: string | null };

export type DdsSlices = {
  entries: DashboardCashflowEntry[];
  categories: DashboardCategory[];
  wallets: DashboardWallet[];
  legalEntities: DashboardLegalEntity[];
  projects: DashboardProject[];
  plannedReceipts: DashboardPlannedItem[];
  plannedOutflows: DashboardPlannedItem[];
  hasOperations: boolean;
  hasArticles: boolean;
  hasWallets: boolean;
};

const EMPTY: DdsSlices = {
  entries: [],
  categories: [],
  wallets: [],
  legalEntities: [],
  projects: [],
  plannedReceipts: [],
  plannedOutflows: [],
  hasOperations: false,
  hasArticles: false,
  hasWallets: false,
};

/** Raw RPC payload (shapes already match the Dashboard* types). */
type RpcSlices = {
  entries?: DashboardCashflowEntry[];
  categories?: DashboardCategory[];
  wallets?: DashboardWallet[];
  legalEntities?: DashboardLegalEntity[];
  projects?: DashboardProject[];
  plannedReceipts?: DashboardPlannedItem[];
  plannedOutflows?: DashboardPlannedItem[];
  meta?: {
    hasOperations?: boolean;
    hasArticles?: boolean;
    hasWallets?: boolean;
  };
};

/** Attach the project title from the projects list (mirrors the old adapter). */
function withProjectTitles<
  T extends { project_id: string | null; project_title: string | null },
>(rows: T[], projectsById: Map<string, string>): T[] {
  return rows.map((row) =>
    row.project_id
      ? { ...row, project_title: projectsById.get(row.project_id) ?? null }
      : row,
  );
}

/** Fill wallet_part from article names when the RPC still returns null. */
function withWalletParts(categories: DashboardCategory[]): DashboardCategory[] {
  return categories.map((category) => {
    if (category.wallet_part) return category;
    const inferred = matchWalletPartFromArticle(category.name);
    return inferred ? { ...category, wallet_part: inferred } : category;
  });
}

/**
 * Fetch the normalized DDS source arrays from the backend RPC. The server reads
 * the admin config from `dds_settings` and resolves every record join; the
 * client only passes { userId } and feeds these arrays to the pure calculation
 * core (dds-calculations.ts). Returns empty slices when Supabase is off.
 */
export async function fetchDdsSlices(viewer: DdsViewer): Promise<DdsSlices> {
  if (!isSupabaseConfigured || !supabase) return EMPTY;
  const { data, error } = await supabase.rpc("dds_dashboard_slices", {
    p_viewer: { userId: viewer.userId },
  });
  if (error) throw error;
  const res = (data ?? null) as RpcSlices | null;
  const projects = res?.projects ?? [];
  const projectsById = new Map(projects.map((p) => [p.id, p.name]));
  return {
    entries: withProjectTitles(res?.entries ?? [], projectsById),
    categories: withWalletParts(res?.categories ?? []),
    wallets: res?.wallets ?? [],
    legalEntities: res?.legalEntities ?? [],
    projects,
    plannedReceipts: withProjectTitles(
      res?.plannedReceipts ?? [],
      projectsById,
    ),
    plannedOutflows: withProjectTitles(
      res?.plannedOutflows ?? [],
      projectsById,
    ),
    hasOperations: res?.meta?.hasOperations ?? false,
    hasArticles: res?.meta?.hasArticles ?? false,
    hasWallets: res?.meta?.hasWallets ?? false,
  };
}
