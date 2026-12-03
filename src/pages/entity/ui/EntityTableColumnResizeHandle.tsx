import type { PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/shared/lib/cn";

/**
 * Right-edge drag handle for Excel-like column resize.
 * Kept fully inside the header cell so sticky neighbors cannot cover it.
 */
export function EntityTableColumnResizeHandle({
  active,
  resizing = false,
  onResizeStart,
}: {
  active: boolean;
  resizing?: boolean;
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  if (!active) return null;

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Изменить ширину колонки"
      tabIndex={-1}
      className={cn(
        // Hit target stays inside the cell (no translate into the next column).
        "absolute inset-y-0 right-0 z-20 flex w-3 cursor-col-resize touch-none items-stretch justify-end",
      )}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onResizeStart(event);
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <span
        aria-hidden
        className={cn(
          "my-1.5 mr-0.5 w-0.5 shrink-0 rounded-full transition-colors",
          resizing
            ? "bg-primary"
            : "bg-primary/55 group-hover/col:bg-primary/80",
        )}
      />
    </div>
  );
}
