import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";

/**
 * Small pill toggle for multi-select options / tags (e.g. "done" statuses,
 * movement options, article kinds). Low-level kit primitive — unifies the
 * previously-duplicated inline chip markup.
 */
export function Chip({
  active = false,
  onClick,
  className,
  children,
}: {
  active?: boolean;
  onClick?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
        active
          ? "border-primary bg-primary/10 text-primary"
          : "border-border text-muted-foreground hover:bg-muted",
        className,
      )}
    >
      {children}
    </button>
  );
}
