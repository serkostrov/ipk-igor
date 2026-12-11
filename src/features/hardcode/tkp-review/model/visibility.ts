import {
  explicitTabEdit,
  explicitTabView,
  isAdminRole,
  isGeneralDirectorRole,
  type Role,
} from "@/entities/access";
import { TKP_PRICE_HARDCODE_TAB_ID } from "./price-tab";

/** Role-matrix id for the GIP cost block (not a stored schema tab). */
export const TKP_GIP_COST_TAB_ID = "hardcode-tkp-gip-cost";

export type TkpReviewCostVisibility = {
  /** Full «Расчёт ГИПа» block — only ГИП (and sysadmin for support). */
  showGipCalculation: boolean;
  /**
   * Scope linked «Расчёты отделов» to the viewer’s departments
   * (department-head role). Does not show the GIP summary itself.
   */
  showDepartmentRestrictedTotals: boolean;
  /** View «Цена ТКП» (metrics + history). */
  showCommercialPricing: boolean;
  /**
   * Author «Параметры цены» / new revisions — manager & sysadmin only,
   * and only while creating a price version (enforced in the panel).
   */
  canEditCommercialPricing: boolean;
};

function normalizeRoleName(value: string): string {
  return value.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
}

/** Role is a department head («руководитель отдела»). */
export function isTkpDepartmentHeadRole(
  role: Role | null | undefined,
): boolean {
  if (isAdminRole(role)) return false;
  const name = normalizeRoleName(role?.name ?? "");
  return (
    name.includes("руководитель отдела") ||
    name === "руководитель" ||
    (name.includes("руковод") && name.includes("отдел"))
  );
}

/** Role is lead GIP («ГИП») — not «главный инженер». */
export function isTkpLeadGipRole(role: Role | null | undefined): boolean {
  if (isAdminRole(role)) return false;
  const name = normalizeRoleName(role?.name ?? "");
  if (name.includes("главн") && name.includes("инженер")) return false;
  return (
    name === "гип" ||
    name.startsWith("гип ") ||
    name.endsWith(" гип") ||
    name.includes(" гип ")
  );
}

/** Role is chief engineer («главный инженер»). */
export function isTkpChiefEngineerRole(role: Role | null | undefined): boolean {
  if (isAdminRole(role)) return false;
  const name = normalizeRoleName(role?.name ?? "");
  return name.includes("главн") && name.includes("инженер");
}

/**
 * Role is commercial group head («руководитель коммерческой группы»).
 * Not a project department head — must not match isTkpDepartmentHeadRole.
 */
export function isTkpCommercialGroupHeadRole(
  role: Role | null | undefined,
): boolean {
  if (isAdminRole(role)) return false;
  const name = normalizeRoleName(role?.name ?? "");
  return (
    name.includes("руковод") &&
    name.includes("коммерч") &&
    name.includes("групп")
  );
}

/**
 * Approve/browse roles for «Расчёты отделов»: by default see every department
 * row and do not edit (unlike project department heads who fill in tasks).
 * An explicit Role Editor `update` on the dept-calc entity overrides this
 * (see `roleCanEditDeptCalculations` / `resolveDeptCalcTabEditGrant`).
 */
export function isTkpDeptCalculationsBrowseOnlyRole(
  role: Role | null | undefined,
): boolean {
  return (
    isTkpChiefEngineerRole(role) ||
    isGeneralDirectorRole(role) ||
    isTkpCommercialGroupHeadRole(role)
  );
}

/**
 * Lead GIP or chief engineer — both see «Расчёт ГИПа».
 * Editability of department rows differs (see isTkpLeadGipRole / chief).
 */
export function isTkpGipRole(role: Role | null | undefined): boolean {
  return isTkpLeadGipRole(role) || isTkpChiefEngineerRole(role);
}

function isTkpCommercialPricingEditorRole(
  role: Role | null | undefined,
): boolean {
  if (isAdminRole(role)) return true;
  const name = normalizeRoleName(role?.name ?? "");
  return (
    name.includes("менеджер") ||
    name.includes("коммерч") ||
    name.includes("продаж")
  );
}

/**
 * Port of ipk-new `review-cost-visibility` adapted to Role.name
 * (this CRM has no roleCode).
 */
export function resolveTkpReviewCostVisibility(
  role: Role | null | undefined,
  entityId?: string | null,
): TkpReviewCostVisibility {
  const base = resolveTkpReviewCostVisibilityByName(role);
  if (!entityId) return base;
  const price = explicitTabView(role, entityId, TKP_PRICE_HARDCODE_TAB_ID);
  const priceEdit = explicitTabEdit(role, entityId, TKP_PRICE_HARDCODE_TAB_ID);
  const gip = explicitTabView(role, entityId, TKP_GIP_COST_TAB_ID);
  return {
    showGipCalculation: gip ?? base.showGipCalculation,
    showDepartmentRestrictedTotals: base.showDepartmentRestrictedTotals,
    showCommercialPricing: price ?? base.showCommercialPricing,
    canEditCommercialPricing:
      priceEdit ??
      (price == null
        ? base.canEditCommercialPricing
        : price === true && base.canEditCommercialPricing),
  };
}

function resolveTkpReviewCostVisibilityByName(
  role: Role | null | undefined,
): TkpReviewCostVisibility {
  if (isAdminRole(role)) {
    return {
      showGipCalculation: true,
      showDepartmentRestrictedTotals: false,
      showCommercialPricing: true,
      canEditCommercialPricing: true,
    };
  }

  if (isTkpDepartmentHeadRole(role)) {
    return {
      showGipCalculation: false,
      showDepartmentRestrictedTotals: true,
      showCommercialPricing: false,
      canEditCommercialPricing: false,
    };
  }

  const canEditCommercialPricing = isTkpCommercialPricingEditorRole(role);

  // «Расчёт ГИПа» — только роль ГИП; «Цена ТКП» — остальным (кроме руков. отделов).
  if (isTkpGipRole(role)) {
    return {
      showGipCalculation: true,
      showDepartmentRestrictedTotals: false,
      showCommercialPricing: true,
      canEditCommercialPricing: false,
    };
  }

  if (canEditCommercialPricing) {
    return {
      showGipCalculation: false,
      showDepartmentRestrictedTotals: false,
      showCommercialPricing: true,
      canEditCommercialPricing: true,
    };
  }

  return {
    showGipCalculation: false,
    showDepartmentRestrictedTotals: false,
    showCommercialPricing: true,
    canEditCommercialPricing: false,
  };
}
