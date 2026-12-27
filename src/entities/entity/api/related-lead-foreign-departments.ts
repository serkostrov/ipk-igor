import { supabase } from "@/shared/api/supabase";

/** Отделы другого юрлица на разборе ТКП основного лида. */
export async function relatedLeadForeignDepartmentIds(
  tkpRecordId: string,
): Promise<Set<string>> {
  const id = tkpRecordId.trim();
  if (!supabase || !id) return new Set();
  const { data, error } = await supabase.rpc(
    "related_leads_foreign_department_ids",
    { p_tkp_record_id: id },
  );
  if (error || !Array.isArray(data)) return new Set();
  return new Set(
    data.filter((item): item is string => typeof item === "string" && item !== ""),
  );
}

/** Смежные лиды сдали расчёт отделов: трудозатраты и фикс уже можно брать на основной разбор. */
export async function relatedLeadForeignCalculationsReady(
  tkpRecordId: string,
): Promise<boolean> {
  const id = tkpRecordId.trim();
  if (!supabase || !id) return true;
  const { data, error } = await supabase.rpc(
    "related_leads_tkp_foreign_calculated",
    { p_tkp_record_id: id },
  );
  if (error) return false;
  return data === true;
}
