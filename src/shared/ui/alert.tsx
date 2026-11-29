import type { ReactNode } from "react";
import { AlertCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/shared/lib/cn";

export type AlertVariant = "destructive" | "warning" | "info";

const VARIANT_CLASS: Record<AlertVariant, string> = {
  destructive: "border-destructive/40 bg-destructive/10 text-destructive",
  warning:
    "border-yellow-500/50 bg-yellow-50 text-yellow-900 dark:bg-yellow-900/30 dark:text-yellow-100",
  info: "border-border bg-muted/40 text-foreground",
};

/**
 * Shared callout for warnings / errors. Backs both the settings "broken
 * references" banner (variant + title + a details list as children) and the
 * simple page-level "data unavailable" error (title + one line). Keeps the
 * previously-duplicated inline markup in one kit primitive.
 */
export function Alert({
  variant = "destructive",
  title,
  icon: Icon = AlertCircle,
  className,
  children,
}: {
  variant?: AlertVariant;
  title?: ReactNode;
  /** Pass `null` to hide the leading icon. */
  icon?: LucideIcon | null;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-2 rounded-md border p-3 text-sm",
        VARIANT_CLASS[variant],
        className,
      )}
    >
      {Icon ? <Icon className="mt-0.5 size-4 shrink-0" /> : null}
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium">{title}</div> : null}
        {children ? (
          <div className={cn("text-sm opacity-90", title && "mt-0.5")}>
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}
