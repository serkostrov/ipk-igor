/** Related-lead rules are not deployed on this stand. */
export async function relatedLeadForeignDepartmentIds(
  tkpRecordId: string,
): Promise<Set<string>> {
  void tkpRecordId;
  return new Set();
}

/** Without related leads, foreign department calculations never block TKP. */
export async function relatedLeadForeignCalculationsReady(
  tkpRecordId: string,
): Promise<boolean> {
  void tkpRecordId;
  return true;
}
