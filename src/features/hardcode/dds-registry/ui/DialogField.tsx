import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";
import { Label } from "@/shared/ui/label";

/** A labelled control of the linking dialogs. */
export function DialogField({
  label,
  htmlFor,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}
