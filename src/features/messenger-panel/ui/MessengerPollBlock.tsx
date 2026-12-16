import { useMemo, useState } from "react";
import { toast } from "sonner";
import {
  submitMessengerPollVote,
  type MessengerPoll,
} from "@/entities/messenger";
import { formatDatetimeDisplay } from "@/shared/lib/format-date";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";

export function MessengerPollBlock({ poll }: { poll: MessengerPoll }) {
  const [selected, setSelected] = useState<string[]>(poll.myOptionIds);
  const [selectedPollId, setSelectedPollId] = useState(poll.id);
  const [busy, setBusy] = useState(false);

  const canVote = poll.canVote && !poll.hasVoted && !poll.ended;

  if (poll.id !== selectedPollId) {
    setSelectedPollId(poll.id);
    setSelected(poll.myOptionIds);
  }

  const endsLabel = useMemo(() => {
    if (!poll.endsAt) return null;
    return formatDatetimeDisplay(poll.endsAt) || null;
  }, [poll.endsAt]);

  function toggleOption(optionId: string) {
    if (!canVote) return;
    if (poll.allowMultiple) {
      setSelected((current) =>
        current.includes(optionId)
          ? current.filter((id) => id !== optionId)
          : [...current, optionId],
      );
      return;
    }
    setSelected([optionId]);
  }

  async function handleVote() {
    if (selected.length === 0) {
      toast.error("Выберите вариант ответа");
      return;
    }
    setBusy(true);
    try {
      await submitMessengerPollVote(poll.id, selected);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось проголосовать",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={cn(
        "space-y-2.5 rounded-xl border border-border/80 bg-background/50 p-3",
      )}
    >
      <div>
        <p className="text-sm font-medium text-foreground">{poll.question}</p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {poll.ended
            ? "Опрос завершён"
            : poll.allowMultiple
              ? "Можно выбрать несколько вариантов"
              : "Выберите один вариант"}
          {endsLabel ? ` · до ${endsLabel}` : null}
        </p>
      </div>

      <ul className="space-y-1.5">
        {poll.options.map((option) => {
          const percent =
            poll.showResults && poll.totalVotes > 0
              ? Math.round((option.voteCount / poll.totalVotes) * 100)
              : 0;
          const isSelected = canVote
            ? selected.includes(option.id)
            : option.selected;

          return (
            <li key={option.id}>
              <button
                type="button"
                disabled={!canVote || busy}
                onClick={() => toggleOption(option.id)}
                className={cn(
                  "relative w-full overflow-hidden rounded-lg border px-2.5 py-2 text-left text-sm transition-colors",
                  isSelected
                    ? "border-primary/40 bg-primary/5"
                    : "border-border hover:bg-muted/50",
                  !canVote && "cursor-default",
                )}
              >
                {poll.showResults ? (
                  <span
                    className="absolute inset-y-0 left-0 bg-primary/10"
                    style={{ width: `${percent}%` }}
                  />
                ) : null}
                <span className="relative flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        "flex size-3.5 shrink-0 items-center justify-center border border-border",
                        poll.allowMultiple ? "rounded-[3px]" : "rounded-full",
                        isSelected &&
                          "border-primary bg-primary text-primary-foreground",
                      )}
                    >
                      {isSelected ? (
                        <span className="size-1.5 rounded-full bg-current" />
                      ) : null}
                    </span>
                    <span className="truncate">{option.label}</span>
                  </span>
                  {poll.showResults ? (
                    <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground">
                      {option.voteCount} · {percent}%
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {canVote ? (
        <Button
          type="button"
          size="sm"
          disabled={busy || selected.length === 0}
          onClick={() => void handleVote()}
        >
          Голосовать
        </Button>
      ) : poll.showResults ? (
        <p className="text-[11px] text-muted-foreground">
          Всего голосов: {poll.totalVotes}
        </p>
      ) : null}
    </div>
  );
}
