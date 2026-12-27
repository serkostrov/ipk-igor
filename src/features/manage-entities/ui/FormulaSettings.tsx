import { useRef, useState } from "react";
import { SquareFunction } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Textarea } from "@/shared/ui/textarea";
import {
  compileFormulaText,
  formatEntityFormulaPreview,
  FORMULA_FUNCTION_GROUPS,
  FORMULA_FUNCTIONS,
  getEntityFormulaOperands,
  getEntityPreviewValueContext,
  type Entity,
  type EntityFormulaResultType,
  type EntityNumberDecimals,
} from "@/entities/entity";
import { useEntitySampleContext } from "./use-entity-sample";
import { SettingLabel } from "@/shared/ui/setting-controls";
import { cn } from "@/shared/lib/cn";

type FormulaSettingsProps = {
  /** Entity of the field (operands and preview record). */
  entity: Entity | null;
  fieldId: string | null;
  text: string;
  decimals: EntityNumberDecimals;
  resultType: EntityFormulaResultType;
  unitSuffix: string | null;
  onTextChange: (text: string) => void;
};

function FormulaFunctionsMenu({
  onInsert,
}: {
  onInsert: (snippet: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
          />
        }
      >
        <SquareFunction className="size-3.5" />
        Функции
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="w-72 max-w-[calc(100vw-2rem)] gap-0 overflow-hidden p-1"
      >
        <div className="max-h-64 overflow-y-auto">
          {FORMULA_FUNCTION_GROUPS.map((group, groupIndex) => {
            const items = group.names
              .map((name) =>
                FORMULA_FUNCTIONS.find((item) => item.name === name),
              )
              .filter((item): item is (typeof FORMULA_FUNCTIONS)[number] =>
                Boolean(item),
              );
            if (items.length === 0) return null;
            return (
              <div
                key={group.label}
                className={cn(
                  groupIndex > 0 && "mt-1 border-t border-border/60 pt-1",
                )}
              >
                <p className="px-2.5 py-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                  {group.label}
                </p>
                {items.map((item) => (
                  <button
                    key={item.name}
                    type="button"
                    className="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-muted/60"
                    onClick={() => {
                      onInsert(`${item.alias}(`);
                      setOpen(false);
                    }}
                  >
                    <span className="font-mono text-xs font-medium text-foreground">
                      {item.signature.replace(item.name, item.alias)}
                    </span>
                    <span className="text-[11px] leading-snug text-muted-foreground">
                      {item.description}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <p className="border-t border-border/70 px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground">
          Операторы: + − * / ( ), сравнения, И, ИЛИ, НЕ.
        </p>
      </PopoverContent>
    </Popover>
  );
}

/** Formula text with `[Поле]` names, insert helpers and a live preview. */
export function FormulaSettings({
  entity,
  fieldId,
  text,
  decimals,
  resultType,
  unitSuffix,
  onTextChange,
}: FormulaSettingsProps) {
  // Образец с сервера: значения, контекст и явные состояния (BF-09).
  const { sample, valueContext, isEmpty, isError, refetch } =
    useEntitySampleContext(entity);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  /** Remount select after insert so the same field can be picked again. */
  const [fieldPickKey, setFieldPickKey] = useState(0);
  const operands = entity ? getEntityFormulaOperands(entity, fieldId) : [];
  const compiled = text.trim() ? compileFormulaText(text, operands) : null;
  const preview =
    compiled?.ok && entity && sample
      ? formatEntityFormulaPreview(
          getEntityPreviewValueContext(valueContext),
          entity,
          sample,
          {
            expression: compiled.expression,
            decimals,
            ...(resultType === "date" || resultType === "text"
              ? { resultType }
              : {}),
          },
          resultType === "number" ? unitSuffix : null,
        )
      : null;

  function insert(snippet: string) {
    const node = textareaRef.current;
    const start = node?.selectionStart ?? text.length;
    const end = node?.selectionEnd ?? text.length;
    onTextChange(text.slice(0, start) + snippet + text.slice(end));
    requestAnimationFrame(() => {
      if (!node) return;
      const caret = start + snippet.length;
      node.focus();
      node.setSelectionRange(caret, caret);
    });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <SettingLabel
          htmlFor="entity-field-formula"
          title="Формула"
          description={
            resultType === "date"
              ? "Поля в [скобках]. [Дата] + N — конец из N раб. дней (N=1 → тот же день); РАБДЕНЬ — exclusive; КАЛДНИ — календарь"
              : resultType === "text"
                ? "Поля в [скобках]. СРОК считает календарные дни и часы; строки пишутся в кавычках"
                : "Поля в [скобках], аргументы через «;»"
          }
        />
        <FormulaFunctionsMenu onInsert={insert} />
      </div>
      <Textarea
        ref={textareaRef}
        id="entity-field-formula"
        value={text}
        placeholder={
          resultType === "date"
            ? "[Дата постановки] + [Длительность]"
            : resultType === "text"
              ? 'ЕСЛИ([Конец]; СРОК([Начало]; [Конец]); "Не опубликовано")'
              : "[Факт] / [План] * 100"
        }
        spellCheck={false}
        aria-invalid={compiled?.ok === false || undefined}
        className="min-h-16 resize-none bg-background font-mono text-[13px] md:text-[13px]"
        onChange={(event) => onTextChange(event.target.value)}
      />
      {compiled?.ok === false ? (
        <p className="text-[11px] leading-snug text-destructive">
          {compiled.error}
        </p>
      ) : compiled && isError ? (
        <p className="text-[11px] leading-snug text-muted-foreground">
          Не удалось загрузить пример для предпросмотра.{" "}
          <button
            type="button"
            className="font-medium text-foreground underline underline-offset-2"
            onClick={refetch}
          >
            Повторить
          </button>
        </p>
      ) : compiled && isEmpty ? (
        <p className="text-[11px] leading-snug text-muted-foreground">
          Нет записей для примера — предпросмотр появится после создания первой
          записи.
        </p>
      ) : preview != null ? (
        <p className="text-[11px] leading-snug text-muted-foreground">
          На первой записи:{" "}
          <span
            className={cn(
              "font-medium text-foreground",
              resultType === "number" && "tabular-nums",
            )}
          >
            {preview}
          </span>
        </p>
      ) : null}
      {operands.length > 0 ? (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <SettingLabel
            htmlFor="entity-field-formula-operand"
            title="Поле"
            description="Выберите, чтобы вставить [имя] в формулу"
          />
          <Select
            key={fieldPickKey}
            onValueChange={(next) => {
              if (next == null) return;
              const operand = operands.find((item) => item.id === String(next));
              if (!operand) return;
              insert(`[${operand.name}]`);
              setFieldPickKey((value) => value + 1);
            }}
          >
            <SelectTrigger
              id="entity-field-formula-operand"
              className="w-full bg-background"
            >
              <SelectValue placeholder="Вставить поле…">
                Вставить поле…
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {operands.map((operand) => (
                <SelectItem key={operand.id} value={operand.id}>
                  {operand.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
