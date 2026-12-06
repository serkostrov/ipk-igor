import { Columns3, MoveHorizontal, RotateCcw } from "lucide-react";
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
import type { EntityTableDisplayColumn } from "@/entities/entity";
import { isEntityTableColumnRequired } from "../lib/entity-table-column-options";

type EntityTableColumnPrefsMenuProps = {
  columns: readonly EntityTableDisplayColumn[];
  hiddenColumnIds: ReadonlySet<string>;
  onSetHidden: (columnId: string, hidden: boolean) => void;
  onReset: () => void;
  /** Offer «Изменить ширину» inside the same menu. */
  showResize?: boolean;
  resizeMode?: boolean;
  onResizeModeChange?: (next: boolean) => void;
  /** Block show/hide persistence (resize stays available). */
  visibilityDisabled?: boolean;
  loading?: boolean;
  className?: string;
};

export function EntityTableColumnPrefsMenu({
  columns,
  hiddenColumnIds,
  onSetHidden,
  onReset,
  showResize = false,
  resizeMode = false,
  onResizeModeChange,
  visibilityDisabled = false,
  loading = false,
  className,
}: EntityTableColumnPrefsMenuProps) {
  const hiddenCount = columns.reduce((count, column) => {
    if (isEntityTableColumnRequired(column)) return count;
    return hiddenColumnIds.has(column.id) ? count + 1 : count;
  }, 0);
  const visibleCount = columns.length - hiddenCount;
  const canHideMore = visibleCount > 1;
  const hasVisibility = columns.length > 0;
  const hasResize = showResize && onResizeModeChange != null;
  const idle = loading || (!hasVisibility && !hasResize);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant={resizeMode ? "default" : "outline"}
            size="icon"
            className={cn("relative shrink-0", className)}
            aria-label="Колонки таблицы"
            title={
              resizeMode
                ? "Колонки — сейчас меняется ширина"
                : "Колонки таблицы"
            }
            aria-pressed={resizeMode}
            disabled={idle}
          />
        }
      >
        <Columns3 className="size-4" />
        {hiddenCount > 0 ? (
          <span
            className={cn(
              "absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full text-[9px] font-semibold",
              resizeMode
                ? "bg-primary-foreground text-primary"
                : "bg-primary text-primary-foreground",
            )}
            aria-hidden
          >
            {hiddenCount > 9 ? "9+" : hiddenCount}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="bottom"
        className="min-w-56"
        searchable={columns.length > 8}
        searchPlaceholder="Найти колонку…"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center justify-between gap-2 font-normal normal-case tracking-normal text-muted-foreground">
            <span>Колонки</span>
            {hiddenCount > 0 && !visibilityDisabled ? (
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

        {hasResize ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuCheckboxItem
                checked={resizeMode}
                onCheckedChange={(next) => {
                  onResizeModeChange?.(next === true);
                }}
              >
                <MoveHorizontal className="size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">Изменить ширину</span>
              </DropdownMenuCheckboxItem>
            </DropdownMenuGroup>
          </>
        ) : null}

        {hasVisibility ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {columns.map((column) => {
                const required = isEntityTableColumnRequired(column);
                const checked = required || !hiddenColumnIds.has(column.id);
                const lockHide = checked && !canHideMore && !required;
                return (
                  <DropdownMenuCheckboxItem
                    key={column.id}
                    checked={checked}
                    disabled={
                      visibilityDisabled || required || lockHide
                    }
                    onCheckedChange={(next) => {
                      if (visibilityDisabled || required) return;
                      const show = next === true;
                      if (!show && !canHideMore) return;
                      onSetHidden(column.id, !show);
                    }}
                  >
                    <span className="min-w-0 truncate">{column.label}</span>
                    {required ? (
                      <span className="ml-auto text-[10px] text-muted-foreground">
                        всегда
                      </span>
                    ) : null}
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
