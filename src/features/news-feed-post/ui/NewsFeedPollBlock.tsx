import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  ensureEntityRecords,
  findLegalEntitiesEntity,
  getSystemUsersEntity,
  useEntityConfig,
} from "@/entities/entity";
import {
  describeFeedPollAudience,
  resolveFeedAuthorName,
  saveNewsFeedPollEndsAt,
  submitNewsFeedPollVote,
  type FeedPoll,
} from "@/entities/news-feed";
import {
  formatDatetimeDisplay,
  getLocalTimestampParts,
  joinDatetime,
  splitDatetime,
} from "@/shared/lib/format-date";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Label } from "@/shared/ui/label";
import { TimePicker } from "@/shared/ui/time-picker";
import { cn } from "@/shared/lib/cn";

function endsAtToDraft(endsAt: string | null): string {
  if (!endsAt?.trim()) return "";
  const parts = getLocalTimestampParts(endsAt);
  if (parts) return joinDatetime(parts.date, parts.time);
  return splitDatetime(endsAt.replace(" ", "T")).date
    ? endsAt.replace(" ", "T").slice(0, 16)
    : "";
}

export function NewsFeedPollBlock({
  postId,
  poll,
  showAudience = false,
  canManage = false,
}: {
  postId: string;
  poll: FeedPoll;
  /** Author / admin: show who may vote. */
  showAudience?: boolean;
  /** Author / admin: named voters + ends_at editor. */
  canManage?: boolean;
}) {
  const { entities } = useEntityConfig();
  const [selected, setSelected] = useState<string[]>(poll.myOptionIds);
  const [selectedPollId, setSelectedPollId] = useState(poll.id);
  const [busy, setBusy] = useState(false);
  const [endsDraft, setEndsDraft] = useState(() => endsAtToDraft(poll.endsAt));
  const [endsSource, setEndsSource] = useState(poll.endsAt);
  const [endsBusy, setEndsBusy] = useState(false);
  const canVote = poll.canVote && !poll.hasVoted && !poll.ended;
  const revealVoters = canManage && poll.canRevealVoters;

  if (poll.id !== selectedPollId) {
    setSelectedPollId(poll.id);
    setSelected(poll.myOptionIds);
  }
  if (poll.endsAt !== endsSource) {
    setEndsSource(poll.endsAt);
    setEndsDraft(endsAtToDraft(poll.endsAt));
  }

  useEffect(() => {
    if (!revealVoters) return;
    const users = getSystemUsersEntity(entities);
    if (!users) return;
    void ensureEntityRecords(users.id);
  }, [revealVoters, entities]);

  const audience = useMemo(() => {
    if (!showAudience) return null;
    const legal = findLegalEntitiesEntity(entities);
    return describeFeedPollAudience({
      entities,
      mode: poll.audienceMode,
      targets: poll.audienceTargets,
      eligibleCount: poll.eligibleCount,
      legalEntitiesEntityId: legal?.id ?? null,
    });
  }, [showAudience, entities, poll]);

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
      await submitNewsFeedPollVote(postId, poll.id, selected);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось проголосовать",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEndsAt() {
    const { date, time } = splitDatetime(endsDraft);
    const nextIso =
      date.trim().length > 0
        ? new Date(joinDatetime(date, time || "00:00")).toISOString()
        : null;
    const currentIso = poll.endsAt ? new Date(poll.endsAt).toISOString() : null;
    if (nextIso === currentIso) {
      toast.message("Срок опроса не изменился");
      return;
    }
    setEndsBusy(true);
    try {
      await saveNewsFeedPollEndsAt(postId, poll.id, nextIso);
      toast.success("Срок опроса обновлён");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось изменить срок опроса",
      );
    } finally {
      setEndsBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
      <div>
        <p className="text-sm font-medium text-foreground">{poll.question}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {poll.ended
            ? "Опрос завершён"
            : !poll.canVote && !poll.hasVoted
              ? "Вы не входите в аудиторию опроса"
              : poll.allowMultiple
                ? "Можно выбрать несколько вариантов"
                : "Выберите один вариант"}
          {endsLabel && !canManage ? ` · до ${endsLabel}` : null}
        </p>
      </div>

      {audience ? (
        <div className="rounded-lg border border-border/70 bg-background/70 px-3 py-2 text-xs text-muted-foreground">
          <p>
            <span className="font-medium text-foreground/80">
              {audience.modeLabel}
            </span>
            {" · "}
            {audience.countLabel}
          </p>
          {audience.targetLabels.length > 0 ? (
            <p className="mt-1 line-clamp-2">
              {audience.targetLabels.join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}

      <ul className="space-y-2">
        {poll.options.map((option) => {
          const percent =
            poll.showResults && poll.totalVotes > 0
              ? Math.round((option.voteCount / poll.totalVotes) * 100)
              : 0;
          const isSelected = canVote
            ? selected.includes(option.id)
            : option.selected;
          const voterNames =
            revealVoters && option.voterUserIds.length > 0
              ? option.voterUserIds.map((userId) =>
                  resolveFeedAuthorName(entities, userId),
                )
              : [];

          return (
            <li key={option.id} className="space-y-1.5">
              <button
                type="button"
                disabled={!canVote || busy}
                onClick={() => toggleOption(option.id)}
                className={cn(
                  "relative w-full overflow-hidden rounded-lg border px-3 py-2.5 text-left text-sm transition-colors",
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
                <span className="relative flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center border border-border",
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
                    <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                      {option.voteCount} · {percent}%
                    </span>
                  ) : null}
                </span>
              </button>
              {revealVoters ? (
                <p className="px-1 text-[11px] leading-snug text-muted-foreground">
                  {voterNames.length > 0
                    ? voterNames.join(", ")
                    : "Пока никто не голосовал"}
                </p>
              ) : null}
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
        <p className="text-xs text-muted-foreground">
          Всего голосов: {poll.totalVotes}
        </p>
      ) : null}

      {canManage ? (
        <div className="space-y-2 border-t border-border/70 pt-3">
          <Label className="text-xs text-muted-foreground">
            Срок опроса
            {poll.ended ? " · завершён — можно продлить" : null}
          </Label>
          {(() => {
            const { date, time } = splitDatetime(endsDraft);
            return (
              <div className="flex flex-wrap items-end gap-2">
                <div className="grid min-w-0 flex-1 grid-cols-[1.25fr_1fr] gap-2">
                  <DatePicker
                    value={date}
                    disabled={endsBusy}
                    onChange={(next) => setEndsDraft(joinDatetime(next, time))}
                    aria-label="Дата окончания опроса"
                  />
                  <TimePicker
                    value={time}
                    disabled={endsBusy}
                    onChange={(next) => setEndsDraft(joinDatetime(date, next))}
                    aria-label="Время окончания опроса"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={endsBusy}
                  onClick={() => void handleSaveEndsAt()}
                >
                  Сохранить срок
                </Button>
              </div>
            );
          })()}
          <p className="text-[11px] text-muted-foreground">
            Пустая дата — опрос без срока. После окончания можно задать новое
            время и снова открыть голосование.
          </p>
        </div>
      ) : null}
    </div>
  );
}
