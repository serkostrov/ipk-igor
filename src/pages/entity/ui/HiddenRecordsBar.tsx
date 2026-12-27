import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/shared/ui/button";
import type { EntityRecordScope } from "./use-entity-record-scope";

type HiddenRecordsBarProps = {
  /** Скоуп (клиентский пайплайн — канбан/таймлайн). */
  scope?: EntityRecordScope;
  /** Серверная страница таблицы (B-05): счётчик и переключатель напрямую. */
  count?: number;
  showHidden?: boolean;
  onToggle?: (value: boolean) => void;
};

/** Toggle for records in «Скрывать по умолчанию» list options. */
export function HiddenRecordsBar({
  scope,
  count = 0,
  showHidden = false,
  onToggle,
}: HiddenRecordsBarProps) {
  const hiddenCount = scope ? scope.hiddenCount : count;
  const isShown = scope ? scope.showHidden : showHidden;
  const toggle = scope
    ? () => scope.setShowHidden(!scope.showHidden)
    : () => onToggle?.(!showHidden);
  if (hiddenCount === 0 && !isShown) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-mr-2 h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
      aria-pressed={isShown}
      onClick={toggle}
    >
      {isShown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
      {isShown ? "Убрать скрытые" : "Показать скрытые"}
      <span className="tabular-nums text-muted-foreground/70">
        · {hiddenCount}
      </span>
    </Button>
  );
}
