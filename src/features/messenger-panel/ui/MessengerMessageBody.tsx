import { canEntity, useCurrentRole } from "@/entities/access";
import { splitMessengerText } from "@/entities/messenger";
import { cn } from "@/shared/lib/cn";
import { AppLocationLink, RecordLink } from "@/shared/ui/app-location-link";

export function MessengerMessageBody({
  text,
  className,
  onPrimary = false,
  onOpenRecord,
}: {
  text: string;
  className?: string;
  /** The message sits on a primary-colored bubble: links inherit its text color. */
  onPrimary?: boolean;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const parts = splitMessengerText(text);
  const linkClassName = onPrimary
    ? "underline underline-offset-2"
    : "text-primary underline-offset-2 hover:underline";

  return (
    <span className={cn("whitespace-pre-wrap break-words", className)}>
      {parts.map((part, index) => {
        if (part.type === "text") {
          return <span key={index}>{part.value}</span>;
        }
        const location = part.location;
        if (
          location?.type === "record" &&
          onOpenRecord &&
          canEntity(role, location.entityId, "read")
        ) {
          return (
            <RecordLink
              key={index}
              entityId={location.entityId}
              recordId={location.recordId}
              onNavigate={() =>
                onOpenRecord(location.entityId, location.recordId)
              }
              className={linkClassName}
            >
              {part.value}
            </RecordLink>
          );
        }
        if (location) {
          return (
            <AppLocationLink
              key={index}
              location={location}
              className={linkClassName}
            >
              {part.value}
            </AppLocationLink>
          );
        }
        if (part.href.startsWith("http")) {
          return (
            <a
              key={index}
              href={part.href}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClassName}
            >
              {part.value}
            </a>
          );
        }
        return <span key={index}>{part.value}</span>;
      })}
    </span>
  );
}
