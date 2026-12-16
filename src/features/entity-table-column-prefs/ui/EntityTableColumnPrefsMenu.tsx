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
import {
  isEntityTableColumnRequired,
  isEntityTableColumnSchemaDefault,
} from "../lib/entity-table-column-options";

type ColumnOption = {
  id: string;
  label: string;
  required: boolean;
  schemaDefault: boolean;
};

type EntityTableColumnPrefsMenuProps = {
  columns: readonly (EntityTableDisplayColumn | ColumnOption)[];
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

function ColumnCheckboxList({
  columns,
  hiddenColumnIds,
  onSetHidden,
  visibilityDisabled,
  canHideMore,
}: {
  columns: readonly ColumnOption[];
  hiddenColumnIds: ReadonlySet<string>;
  onSetHidden: (columnId: string, hidden: boolean) => void;
  visibilityDisabled: boolean;
  canHideMore: boolean;
}) {
  return (
    <DropdownMenuGroup>
      {columns.map((column) => {
        const { required } = column;
        const checked = required || !hiddenColumnIds.has(column.id);
        const lockHide = checked && !canHideMore && !required;
        return (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={checked}
            disabled={visibilityDisabled || required || lockHide}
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
  );
}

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
  const options = columns.map((column): ColumnOption =>
    "fields" in column
      ? {
          id: column.id,
          label: column.label,
          required: isEntityTableColumnRequired(column),
          schemaDefault: isEntityTableColumnSchemaDefault(column),
        }
      : column,
  );
  const schemaColumns = options.filter((column) => column.schemaDefault);
  const extraColumns = options.filter((column) => !column.schemaDefault);
  /** Badge / reset: only schema columns the user hid (not default-hidden extras). */
  const hiddenSchemaCount = schemaColumns.reduce((count, column) => {
    if (column.required) return count;
    return hiddenColumnIds.has(column.id) ? count + 1 : count;
  }, 0);
  const shownExtraCount = extraColumns.reduce((count, column) => {
    return hiddenColumnIds.has(column.id) ? count : count + 1;
  }, 0);
  const badgeCount = hiddenSchemaCount + shownExtraCount;
  const visibleCount = options.reduce((count, column) => {
    if (column.required) return count + 1;
    return hiddenColumnIds.has(column.id) ? count : count + 1;
  }, 0);
  const canHideMore = visibleCount > 1;
  const hasVisibility = columns.length > 0;
  const hasResize = showResize && onResizeModeChange != null;
  const idle = loading || (!hasVisibility && !hasResize);
  const canReset = badgeCount > 0 && !visibilityDisabled;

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
        {badgeCount > 0 ? (
          <span
            className={cn(
              "absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full text-[9px] font-semibold",
              resizeMode
                ? "bg-primary-foreground text-primary"
                : "bg-primary text-primary-foreground",
            )}
            aria-hidden
          >
            {badgeCount > 9 ? "9+" : badgeCount}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        side="bottom"
        className="min-w-60 max-w-80"
        searchable={columns.length > 8}
        searchPlaceholder="Найти колонку…"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center justify-between gap-2 font-normal normal-case tracking-normal text-muted-foreground">
            <span>Колонки</span>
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

        {schemaColumns.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {extraColumns.length > 0 ? (
              <DropdownMenuGroup>
                <DropdownMenuLabel className="font-normal normal-case tracking-normal text-muted-foreground">
                  В таблице
                </DropdownMenuLabel>
              </DropdownMenuGroup>
            ) : null}
            <ColumnCheckboxList
              columns={schemaColumns}
              hiddenColumnIds={hiddenColumnIds}
              onSetHidden={onSetHidden}
              visibilityDisabled={visibilityDisabled}
              canHideMore={canHideMore}
            />
          </>
        ) : null}

        {extraColumns.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel className="font-normal normal-case tracking-normal text-muted-foreground">
                Другие поля
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <ColumnCheckboxList
              columns={extraColumns}
              hiddenColumnIds={hiddenColumnIds}
              onSetHidden={onSetHidden}
              visibilityDisabled={visibilityDisabled}
              canHideMore={canHideMore}
            />
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
