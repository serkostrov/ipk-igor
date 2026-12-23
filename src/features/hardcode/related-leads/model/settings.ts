import { supabase } from "@/shared/api/supabase";

const DOCUMENT_KEY = "related_leads_settings";

export type RelatedLeadDepartmentRow = {
  departmentId: string;
  legalEntityId: string;
  funnelId: string;
  chiefEngineerUserId: string;
  shortName: string;
};

export type RelatedLeadLegalEntityRow = {
  legalEntityId: string;
  counterpartyId: string;
  defaultFunnelId: string;
  shortName: string;
};

export type RelatedLeadsSettings = {
  departments: RelatedLeadDepartmentRow[];
  legalEntities: RelatedLeadLegalEntityRow[];
  ipkLegalEntityId: string;
  ipkForeignFunnelId: string;
  syncFieldIds: string[];
  ownedFieldIds: string[];
};

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asDepartmentRow(value: unknown): RelatedLeadDepartmentRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const departmentId = asString(row.departmentId).trim();
  if (!departmentId) return null;
  return {
    departmentId,
    legalEntityId: asString(row.legalEntityId),
    funnelId: asString(row.funnelId),
    chiefEngineerUserId: asString(row.chiefEngineerUserId),
    shortName: asString(row.shortName),
  };
}

function asLegalRow(value: unknown): RelatedLeadLegalEntityRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const legalEntityId = asString(row.legalEntityId).trim();
  if (!legalEntityId) return null;
  return {
    legalEntityId,
    counterpartyId: asString(row.counterpartyId),
    defaultFunnelId: asString(row.defaultFunnelId),
    shortName: asString(row.shortName),
  };
}

export function blankRelatedLeadsSettings(): RelatedLeadsSettings {
  return {
    departments: [],
    legalEntities: [],
    ipkLegalEntityId: "",
    ipkForeignFunnelId: "",
    syncFieldIds: [],
    ownedFieldIds: [],
  };
}

export function normalizeRelatedLeadsSettings(
  value: unknown,
): RelatedLeadsSettings {
  if (!value || typeof value !== "object") return blankRelatedLeadsSettings();
  const raw = value as Record<string, unknown>;
  return {
    departments: Array.isArray(raw.departments)
      ? raw.departments
          .map(asDepartmentRow)
          .filter((row): row is RelatedLeadDepartmentRow => row != null)
      : [],
    legalEntities: Array.isArray(raw.legalEntities)
      ? raw.legalEntities
          .map(asLegalRow)
          .filter((row): row is RelatedLeadLegalEntityRow => row != null)
      : [],
    ipkLegalEntityId: asString(raw.ipkLegalEntityId),
    ipkForeignFunnelId: asString(raw.ipkForeignFunnelId),
    syncFieldIds: asStringArray(raw.syncFieldIds),
    ownedFieldIds: asStringArray(raw.ownedFieldIds),
  };
}

export async function fetchRelatedLeadsSettingsForEdit(): Promise<{
  settings: RelatedLeadsSettings;
  updatedAt: string | null;
}> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase
    .from("app_documents")
    .select("value, updated_at")
    .eq("key", DOCUMENT_KEY)
    .maybeSingle();
  if (error) throw error;
  if (!data) {
    return { settings: blankRelatedLeadsSettings(), updatedAt: null };
  }
  return {
    settings: normalizeRelatedLeadsSettings(data.value),
    updatedAt: data.updated_at ? String(data.updated_at) : null,
  };
}

export async function saveRelatedLeadsSettings(
  settings: RelatedLeadsSettings,
  updatedAt: string | null,
): Promise<string> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const normalized = normalizeRelatedLeadsSettings(settings);
  const nextUpdatedAt = new Date().toISOString();

  if (updatedAt) {
    const { data, error } = await supabase
      .from("app_documents")
      .update({ value: normalized, updated_at: nextUpdatedAt })
      .eq("key", DOCUMENT_KEY)
      .eq("updated_at", updatedAt)
      .select("updated_at")
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      throw new Error(
        "Откройте настройки заново. Документ изменился или у вас нет прав на запись.",
      );
    }
    return String(data.updated_at);
  }

  const { data, error } = await supabase
    .from("app_documents")
    .insert({
      key: DOCUMENT_KEY,
      value: normalized,
      updated_at: nextUpdatedAt,
    })
    .select("updated_at")
    .single();
  if (error) {
    if (error.code === "23505") {
      throw new Error(
        "Настройки уже были созданы другим пользователем. Откройте страницу заново.",
      );
    }
    throw error;
  }
  return String(data.updated_at);
}
