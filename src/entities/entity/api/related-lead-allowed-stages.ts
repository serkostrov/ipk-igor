import { supabase } from "@/shared/api/supabase";

/**
 * Стадии связанного лида короткой воронки.
 * `null` — ограничение не применяется, список стадий берётся как обычно.
 */
export async function relatedLeadAllowedStageIds(
  tkpRecordId: string,
): Promise<string[] | null> {
  const id = tkpRecordId.trim();
  if (!supabase || !id) return null;
  const { data, error } = await supabase.rpc(
    "related_leads_allowed_stage_ids",
    { p_tkp_record_id: id },
  );
  if (error || data == null) return null;
  if (!Array.isArray(data)) return null;
  return data.filter(
    (item): item is string => typeof item === "string" && item.trim() !== "",
  );
}
