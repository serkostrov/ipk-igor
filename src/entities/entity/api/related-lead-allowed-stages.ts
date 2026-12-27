/**
 * Related-lead stage limits are not deployed on this stand.
 * `null` — no restriction, the usual stage list is used.
 */
export async function relatedLeadAllowedStageIds(
  tkpRecordId: string,
): Promise<string[] | null> {
  void tkpRecordId;
  return null;
}
