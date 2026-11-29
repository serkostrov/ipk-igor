import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";

function parseOpen(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** The same disclosure control as the deal's financial indicators. */
export function CalendarSection({
  title,
  storageKey,
  defaultOpen = false,
  className,
  children,
}: {
  title: string;
  storageKey: string;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const contentId = useId();
  const [open, setOpen] = useLocalStorageState(
    storageKey,
    parseOpen,
    defaultOpen,
  );

  return (
    <div className={cn("flex shrink-0 flex-col gap-2", className)}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="self-start text-muted-foreground"
        aria-expanded={open}
        aria-controls={contentId}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown
          className={cn("transition-transform", open && "rotate-180")}
        />
        {open ? `Скрыть ${title.toLocaleLowerCase("ru")}` : title}
      </Button>
      <div id={contentId} hidden={!open}>
        {open ? children : null}
      </div>
    </div>
  );
}
