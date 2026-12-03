import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { useCalendarSection } from "../lib/use-calendar-section";

type SectionState = ReturnType<typeof useCalendarSection>;

export function CalendarSectionToggle({
  title,
  section,
}: {
  title: string;
  section: SectionState;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="self-start text-muted-foreground"
      aria-expanded={section.open}
      aria-controls={section.contentId}
      onClick={section.toggle}
    >
      <ChevronDown
        aria-hidden
        className={cn("transition-transform", section.open && "rotate-180")}
      />
      {title}
    </Button>
  );
}

export function CalendarSectionContent({
  section,
  children,
}: {
  section: SectionState;
  children: ReactNode;
}) {
  return (
    <div id={section.contentId} hidden={!section.open} className="shrink-0">
      {section.open ? children : null}
    </div>
  );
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
  const section = useCalendarSection(storageKey, defaultOpen);

  return (
    <div className={cn("flex shrink-0 flex-col gap-2", className)}>
      <CalendarSectionToggle
        section={section}
        title={section.open ? `Скрыть ${title.toLocaleLowerCase("ru")}` : title}
      />
      <CalendarSectionContent section={section}>
        {children}
      </CalendarSectionContent>
    </div>
  );
}
