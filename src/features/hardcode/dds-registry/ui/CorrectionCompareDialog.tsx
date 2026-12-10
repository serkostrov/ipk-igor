/**
 * «Как было / как стало»: a correction against the record it stands in for.
 * Both come from the server as register rows — the dialog reads no records
 * in the browser. The lines that differ stand out.
 */

import { getCurrentUserRecordId } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { getErrorMessage } from "@/shared/lib/error-message";
import { cn } from "@/shared/lib/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Loader } from "@/shared/ui/loader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { fetchDdsCorrection } from "../api/registry-api";
import { ddsCorrectionChanges } from "../model/correction";
import type { DdsRegistryColumns } from "../model/types";

const HEAD_CLASS = "h-8 px-2 text-xs";
const CELL_CLASS = "px-2 py-1.5 text-xs";

export function CorrectionCompareDialog({
  recordId,
  sourceId = null,
  columns,
  onClose,
}: {
  /** The correction's record id. */
  recordId: string;
  /**
   * An earlier link of the correction's chain to compare it with; null — the
   * record it stands in for.
   */
  sourceId?: string | null;
  columns: DdsRegistryColumns;
  onClose: () => void;
}) {
  const query = useAsyncValue(
    () =>
      fetchDdsCorrection(
        { userId: getCurrentUserRecordId() },
        recordId,
        sourceId ?? null,
      ),
    [recordId, sourceId],
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Как было — как стало</DialogTitle>
          <DialogDescription>
            Показаны исходник и действующая версия — изменённые поля выделены.
          </DialogDescription>
        </DialogHeader>
        {query.status === "loading" ? (
          <Loader block label="Загрузка…" />
        ) : query.status === "error" ? (
          <p className="text-sm text-destructive">
            {getErrorMessage(query.error, "Не удалось загрузить исправление")}
          </p>
        ) : query.value ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className={cn(HEAD_CLASS, "w-[32%]")}>
                  Поле
                </TableHead>
                <TableHead className={HEAD_CLASS}>Как было</TableHead>
                <TableHead className={HEAD_CLASS}>Как стало</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ddsCorrectionChanges(
                query.value.sourceRow,
                query.value.correctionRow,
                columns,
              ).map((line) => (
                <TableRow
                  key={line.label}
                  className={cn(!line.changed && "text-muted-foreground")}
                >
                  <TableCell className={cn(CELL_CLASS, "whitespace-nowrap")}>
                    {line.label}
                  </TableCell>
                  <TableCell
                    className={cn(
                      CELL_CLASS,
                      "whitespace-pre-wrap",
                      line.changed && "bg-muted/60 font-medium",
                    )}
                  >
                    {line.before ?? "—"}
                  </TableCell>
                  <TableCell
                    className={cn(
                      CELL_CLASS,
                      "whitespace-pre-wrap",
                      line.changed && "bg-muted/60 font-medium",
                    )}
                  >
                    {line.after ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
