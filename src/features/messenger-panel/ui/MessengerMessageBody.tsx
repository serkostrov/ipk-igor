import { useMemo } from "react";
import { canEntity, useCurrentRole } from "@/entities/access";
import { listMentionableUsers, useEntityConfig } from "@/entities/entity";
import { splitMessengerText } from "@/entities/messenger";
import { cn } from "@/shared/lib/cn";
import { AppLocationLink, RecordLink } from "@/shared/ui/app-location-link";

export function MessengerMessageBody({
  text,
  className,
  onOpenRecord,
}: {
  text: string;
  className?: string;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const mentionNames = useMemo(
    () => listMentionableUsers(entities).map((user) => user.name),
    [entities],
  );
  const parts = splitMessengerText(text, mentionNames);
  const linkClassName = "text-primary underline-offset-2 hover:underline";

  return (
    <span className={cn("whitespace-pre-wrap break-words", className)}>
      {parts.map((part, index) => {
        if (part.type === "text") {
          return <span key={index}>{part.value}</span>;
        }
        if (part.type === "mention") {
          return (
            <strong key={index} className="font-semibold">
              {part.value}
            </strong>
          );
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
