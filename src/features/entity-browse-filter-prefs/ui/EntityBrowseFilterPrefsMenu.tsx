import { ListFilter, RotateCcw } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { cn } from "@/shared/lib/cn";
import { getEntityFieldDisplayName, type EntityField } from "@/entities/entity";

type EntityBrowseFilterPrefsMenuProps = {
  fields: readonly EntityField[];
  hiddenFilterFieldIds: ReadonlySet<string>;
  onSetHidden: (fieldId: string, hidden: boolean) => void;
  onReset: () => void;
  visibilityDisabled?: boolean;
  loading?: boolean;
  className?: string;
};

export function EntityBrowseFilterPrefsMenu({
  fields,
  hiddenFilterFieldIds,
  onSetHidden,
  onReset,
  visibilityDisabled = false,
  loading = false,
  className,
}: EntityBrowseFilterPrefsMenuProps) {
  const hiddenCount = fields.reduce(
    (count, field) => (hiddenFilterFieldIds.has(field.id) ? count + 1 : count),
    0,
  );
  const visibleCount = fields.length - hiddenCount;
  const canHideMore = visibleCount > 0;
  const canReset = hiddenCount > 0 && !visibilityDisabled;
  const idle = loading || fields.length === 0;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="icon"
            className={cn("relative shrink-0", className)}
            aria-label="Фильтры"
            title="Фильтры на странице"
            disabled={idle}
          />
        }
      >
        <ListFilter className="size-4" />
        {hiddenCount > 0 ? (
          <span
            className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground"
            aria-hidden
          >
            {hiddenCount > 9 ? "9+" : hiddenCount}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="bottom"
        className="min-w-60 max-w-80"
        searchable={fields.length > 8}
        searchPlaceholder="Найти фильтр…"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center justify-between gap-2 font-normal normal-case tracking-normal text-muted-foreground">
            <span>Фильтры</span>
            {canReset ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[11px] text-foreground/80 transition-colors hover:bg-accent hover:text-accent-foreground"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onReset();
                }}
              >
                <RotateCcw className="size-3" aria-hidden />
                Сбросить
              </button>
            ) : null}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {fields.map((field) => {
            const checked = !hiddenFilterFieldIds.has(field.id);
            const lockHide = checked && !canHideMore;
            return (
              <DropdownMenuCheckboxItem
                key={field.id}
                checked={checked}
                disabled={visibilityDisabled || lockHide}
                onCheckedChange={(next) => {
                  if (visibilityDisabled) return;
                  const show = next === true;
                  if (!show && !canHideMore) return;
                  onSetHidden(field.id, !show);
                }}
              >
                <span className="min-w-0 truncate">
                  {getEntityFieldDisplayName(field)}
                </span>
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
