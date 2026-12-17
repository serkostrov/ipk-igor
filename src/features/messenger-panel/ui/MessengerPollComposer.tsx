import { Plus, Trash2, X } from "lucide-react";
import { joinDatetime, splitDatetime } from "@/shared/lib/format-date";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { TimePicker } from "@/shared/ui/time-picker";
import {
  MESSENGER_POLL_MAX_OPTIONS,
  MESSENGER_POLL_MIN_OPTIONS,
  type MessengerPollDraft,
} from "../lib/messenger-poll-draft";

export function MessengerPollComposer({
  value,
  disabled,
  onChange,
  onClose,
}: {
  value: MessengerPollDraft;
  disabled?: boolean;
  onChange: (next: MessengerPollDraft) => void;
  onClose: () => void;
}) {
  const { date, time } = splitDatetime(value.endsAt);

  return (
    <div className="mb-2 space-y-3 rounded-xl border border-border bg-muted/20 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">Опрос</p>
          <p className="text-[11px] text-muted-foreground">
            Настройте вопрос и варианты перед отправкой
          </p>
        </div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="size-7 shrink-0"
          disabled={disabled}
          onClick={onClose}
          aria-label="Убрать опрос"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <Input
        value={value.question}
        disabled={disabled}
        onChange={(event) =>
          onChange({ ...value, question: event.target.value })
        }
        placeholder="Вопрос"
        aria-label="Вопрос опроса"
      />

      <div className="space-y-2">
        {value.options.map((option, index) => (
          <div key={index} className="flex items-center gap-1.5">
            <Input
              value={option}
              disabled={disabled}
              onChange={(event) =>
                onChange({
                  ...value,
                  options: value.options.map((item, i) =>
                    i === index ? event.target.value : item,
                  ),
                })
              }
              placeholder={`Вариант ${index + 1}`}
              aria-label={`Вариант ${index + 1}`}
            />
            {value.options.length > MESSENGER_POLL_MIN_OPTIONS ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8 shrink-0"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...value,
                    options: value.options.filter((_, i) => i !== index),
                  })
                }
                aria-label={`Удалить вариант ${index + 1}`}
              >
                <Trash2 className="size-3.5" />
              </Button>
            ) : null}
          </div>
        ))}
        {value.options.length < MESSENGER_POLL_MAX_OPTIONS ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() =>
              onChange({
                ...value,
                options: [...value.options, ""],
              })
            }
          >
            <Plus className="size-3.5" />
            Вариант
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={value.allowMultiple}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange({ ...value, allowMultiple: checked })
            }
          />
          Несколько вариантов
        </label>

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Label className="shrink-0 text-xs text-muted-foreground">До</Label>
          <div className="grid min-w-0 flex-1 grid-cols-[1.25fr_1fr] gap-2">
            <DatePicker
              value={date}
              disabled={disabled}
              onChange={(next) =>
                onChange({
                  ...value,
                  endsAt: joinDatetime(next, time),
                })
              }
              aria-label="Дата окончания опроса"
            />
            <TimePicker
              value={time}
              disabled={disabled}
              onChange={(next) =>
                onChange({
                  ...value,
                  endsAt: joinDatetime(date, next),
                })
              }
              aria-label="Время окончания опроса"
            />
          </div>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        Пустая дата — без срока. К опросу нельзя прикреплять файлы.
      </p>
    </div>
  );
}
