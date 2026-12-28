import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { getCurrentUserRecordId, useErUid } from "@/entities/entity";
import { opiuKeys } from "../../finance-dashboards/api/dds-query";
import { useDdsChanges } from "../../finance-dashboards/lib/use-dds-changes";
import { fetchOpiuSlices, type OpiuSlices } from "../api/opiu-slices-api";

/**
 * The OPIU source arrays of the viewer. They depend only on the viewer —
 * the period and legal filters are applied on the client — and a change of
 * a bound record or of the DDS config re-reads them.
 */
export function useOpiuSlices(enabled = true): UseQueryResult<OpiuSlices> {
  const uid = useErUid();
  useDdsChanges(enabled, "opiu");
  return useQuery({
    queryKey: opiuKeys.slices(uid),
    queryFn: () => fetchOpiuSlices({ userId: getCurrentUserRecordId() }),
    enabled: enabled && uid != null,
  });
}
