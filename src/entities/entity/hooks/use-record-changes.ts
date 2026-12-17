import { useEffect, useRef } from "react";
import { subscribeRecordChanges } from "../api/record-changes-manager";
import type { ErChangeEvent, ErChangeScope } from "../model/er-types";

/**
 * Subscribe while the component is mounted; unsubscribe on unmount.
 * The last unsubscriber removes the channel, the next mount re-creates it.
 */
export function useRecordChanges(
  scopes: readonly ErChangeScope[],
  onChange?: (event: ErChangeEvent) => void,
): void {
  // Scopes are plain JSON; the encoded string is the effect identity.
  const encoded = JSON.stringify(scopes);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const list = JSON.parse(encoded) as ErChangeScope[];
    if (list.length === 0) return;
    const unsubscribers = list.map((scope) =>
      subscribeRecordChanges(scope, (event) => onChangeRef.current?.(event)),
    );
    return () => {
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [encoded]);
}
