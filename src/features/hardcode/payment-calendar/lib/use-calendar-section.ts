import { useId } from "react";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";

function parseOpen(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function useCalendarSection(storageKey: string, defaultOpen = false) {
  const contentId = useId();
  const [open, setOpen] = useLocalStorageState(
    storageKey,
    parseOpen,
    defaultOpen,
  );
  return { contentId, open, toggle: () => setOpen(!open) };
}
