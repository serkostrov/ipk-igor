import { useState } from "react";
import { SmilePlus } from "lucide-react";
import { toast } from "sonner";
import { getSystemUserNameByAuthId, useEntityConfig } from "@/entities/entity";
import {
  groupMessengerReactions,
  MESSENGER_REACTION_EMOJIS,
  toggleMessengerReaction,
  type MessengerReaction,
} from "@/entities/messenger";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

export function MessengerReactionPicker({
  messageId,
  align = "end",
}: {
  messageId: string;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function react(emoji: string) {
    if (busy) return;
    setBusy(true);
    try {
      await toggleMessengerReaction(messageId, emoji);
      setOpen(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось поставить реакцию",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="secondary"
            className="size-7 rounded-full border border-border/70 bg-background shadow-sm"
            aria-label="Реакция"
          />
        }
      >
        <SmilePlus className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side="top"
        sideOffset={6}
        className="w-auto gap-0 p-1.5"
      >
        <div className="grid grid-cols-5 gap-0.5">
          {MESSENGER_REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              disabled={busy}
              onClick={() => void react(emoji)}
              className="flex size-8 items-center justify-center rounded-md text-base transition-colors hover:bg-muted disabled:opacity-50"
              aria-label={`Реакция ${emoji}`}
            >
              {emoji}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function MessengerReactionChips({
  reactions,
  myUserId,
  messageId,
  align = "start",
}: {
  reactions: readonly MessengerReaction[];
  myUserId: string | null;
  messageId: string;
  align?: "start" | "end";
}) {
  const { entities } = useEntityConfig();
  const groups = groupMessengerReactions(reactions, myUserId);
  if (groups.length === 0) return null;

  return (
    <div
      className={cn(
        "mt-1 flex flex-wrap gap-1",
        align === "end" ? "justify-end" : "justify-start",
      )}
    >
      {groups.map((group) => {
        const names = group.userIds
          .map(
            (userId) =>
              getSystemUserNameByAuthId(entities, userId) ?? userId.slice(0, 6),
          )
          .join(", ");
        return (
          <button
            key={group.emoji}
            type="button"
            title={names}
            onClick={() => {
              void toggleMessengerReaction(messageId, group.emoji).catch(
                (error: unknown) =>
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Не удалось изменить реакцию",
                  ),
              );
            }}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-1.5 text-[11px] transition-colors",
              group.reactedByMe
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border bg-background/80 text-muted-foreground hover:bg-background",
            )}
          >
            <span className="text-sm leading-none">{group.emoji}</span>
            <span className="tabular-nums">{group.count}</span>
          </button>
        );
      })}
    </div>
  );
}
