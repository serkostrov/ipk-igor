import { useEffect, useMemo, useState } from "react";
import { CheckCheck } from "lucide-react";
import { getSystemUserNameByAuthId, useEntityConfig } from "@/entities/entity";
import { fetchMessageReads } from "@/entities/messenger";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { getPersonInitials } from "@/shared/lib/person";
import { pluralRu } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/cn";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

type ReadRow = {
  userId: string;
  readAt: string;
};

export function MessengerReadReceipts({
  messageId,
  className,
}: {
  messageId: string;
  className?: string;
}) {
  const { entities } = useEntityConfig();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ReadRow[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchMessageReads(messageId)
      .then((next) => {
        if (cancelled) return;
        const sorted = [...next].sort((a, b) =>
          b.readAt.localeCompare(a.readAt),
        );
        setRows(sorted);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setRows([]);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [messageId, open]);

  const viewers = useMemo(
    () =>
      rows.map((row) => {
        const name =
          getSystemUserNameByAuthId(entities, row.userId) ??
          row.userId.slice(0, 8);
        return { ...row, name };
      }),
    [rows, entities],
  );

  if (!loaded || viewers.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={
          viewers.length > 1
            ? `Просмотрели ${viewers.length}`
            : "Просмотрено"
        }
        title={
          viewers.length > 1
            ? `Просмотрели ${viewers.length}`
            : "Просмотрено"
        }
        render={
          <button
            type="button"
            className={cn(
              "inline-flex shrink-0 items-center rounded-sm text-primary transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              className,
            )}
          />
        }
      >
        <CheckCheck className="size-3.5 stroke-[2.25]" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={6}
        className="w-72 gap-2 p-2"
      >
        <div className="px-1.5 pt-0.5">
          <p className="text-xs font-medium text-foreground">Просмотрели</p>
          <p className="text-[11px] text-muted-foreground">
            {viewers.length}{" "}
            {pluralRu(viewers.length, "человек", "человека", "человек")}
          </p>
        </div>
        <ul className="max-h-56 space-y-0.5 overflow-y-auto">
          {viewers.map((viewer) => (
            <li
              key={viewer.userId}
              className="flex items-center gap-2.5 rounded-md px-1.5 py-1.5"
            >
              <span
                className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground"
                aria-hidden
              >
                {getPersonInitials(viewer.name)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{viewer.name}</p>
                <p className="truncate text-[11px] text-muted-foreground">
                  {formatTimestampDisplay(viewer.readAt)}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
