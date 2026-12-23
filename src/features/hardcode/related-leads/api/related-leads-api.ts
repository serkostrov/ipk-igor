import { supabase } from "@/shared/api/supabase";

export type RelatedLeadSyncRow = {
  parentLeadId: string;
  legalEntityId: string;
  childLeadId: string | null;
  created: boolean;
  status: string;
  error: string | null;
};

function asRow(value: unknown): RelatedLeadSyncRow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  return {
    parentLeadId: typeof row.parentLeadId === "string" ? row.parentLeadId : "",
    legalEntityId:
      typeof row.legalEntityId === "string" ? row.legalEntityId : "",
    childLeadId:
      typeof row.childLeadId === "string" && row.childLeadId
        ? row.childLeadId
        : null,
    created: row.created === true,
    status: typeof row.status === "string" ? row.status : "",
    error: typeof row.error === "string" && row.error ? row.error : null,
  };
}

function parseRows(value: unknown): RelatedLeadSyncRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(asRow)
    .filter((row): row is RelatedLeadSyncRow => row != null);
}

export async function syncRelatedLeadsForTkp(
  tkpRecordId: string,
): Promise<RelatedLeadSyncRow[]> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("related_leads_sync", {
    p_tkp_record_id: tkpRecordId,
  });
  if (error) throw error;
  return parseRows(data);
}

export async function syncRelatedLeadsForLead(
  leadId: string,
): Promise<RelatedLeadSyncRow[]> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("related_leads_sync_lead", {
    p_lead_id: leadId,
  });
  if (error) throw error;
  return parseRows(data);
}

export async function listRelatedLeads(
  parentLeadId: string,
): Promise<RelatedLeadSyncRow[]> {
  if (!supabase) throw new Error("Нет подключения к Supabase");
  const { data, error } = await supabase.rpc("related_leads_list", {
    p_parent_lead_id: parentLeadId,
  });
  if (error) throw error;
  return parseRows(data);
}
