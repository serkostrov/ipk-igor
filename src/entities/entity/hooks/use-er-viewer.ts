import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { erViewerContext } from "../api/er-api";
import { erKeys } from "../model/er-keys";
import type { ErViewerContext } from "../model/er-types";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";

export function useErViewer(): UseQueryResult<ErViewerContext> {
  const uid = useErUid();
  return useQuery({
    queryKey: uid ? erKeys.viewer(uid) : ER_DISABLED_KEY,
    queryFn: erViewerContext,
    staleTime: 300_000,
    enabled: uid != null,
  });
}
