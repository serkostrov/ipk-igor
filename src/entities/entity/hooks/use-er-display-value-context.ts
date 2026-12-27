import { useMemo } from "react";
import { useEntityConfig } from "./use-entity";
import { useErViewer } from "./use-er-viewer";
import { erQueryHash } from "../model/er-keys";
import type { ErLabels } from "../model/er-types";
import type { EntityValueContext } from "../model/field-value";
import {
  createServerValueContext,
  type ErRecordSource,
} from "../model/server-value-context";

/** Build a memoized server-backed `EntityValueContext` from RPC response sources. */
export function useErDisplayValueContext(
  sources: readonly ErRecordSource[] | null,
  labels?: ErLabels | null,
): EntityValueContext {
  const { entities } = useEntityConfig();
  const viewer = useErViewer().data ?? null;
  const key = erQueryHash({
    sources:
      sources?.map((s) =>
        s.kind === "page" ? [s.kind, s.entityId, s.data] : [s.kind, s.data],
      ) ?? null,
    labels: labels ?? null,
  });

  return useMemo(
    () =>
      createServerValueContext({
        entities,
        viewer,
        sources: sources ?? [],
        labels: labels ?? null,
        formulaSource: "server",
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` canonically serializes `sources` and `labels`
    [key, entities, viewer],
  );
}
