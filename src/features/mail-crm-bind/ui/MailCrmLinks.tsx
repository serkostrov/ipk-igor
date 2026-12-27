import { useMemo, useState } from "react";
import { toast } from "sonner";
import { canEntity, useCurrentRole } from "@/entities/access";
import {
  ENTITY_NAME_FIELD_NAME,
  useEntityConfig,
  useErRecordsPage,
} from "@/entities/entity";
import {
  linkMailRecord,
  unlinkMailRecord,
  type MailCrmLink,
} from "@/entities/mail";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";

export function MailCrmLinks({
  threadId,
  links,
  onChanged,
  onOpenRecord,
}: {
  threadId: string;
  links: MailCrmLink[];
  onChanged: () => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const role = useCurrentRole();
  const { entities } = useEntityConfig();
  const readable = entities.filter((entity) =>
    canEntity(role, entity.id, "read"),
  );
  const [entityId, setEntityId] = useState("");
  const [query, setQuery] = useState("");
  const selected = entityId || readable[0]?.id || "";

  // Поиск по подстроке имени — серверная страница записей (B-04): строки не
  // попадают в стор.
  const page = useErRecordsPage(
    selected || null,
    useMemo(
      () =>
        query.trim().length >= 2 ? { search: query.trim(), limit: 8 } : null,
      [query],
    ),
  );
  const nameFieldId = useMemo(
    () =>
      readable
        .find((item) => item.id === selected)
        ?.fields.find((item) => item.name === ENTITY_NAME_FIELD_NAME)?.id ??
      null,
    [readable, selected],
  );
  const hits = useMemo(() => {
    if (!page.data || !nameFieldId) return [];
    return page.data.items.map((item) => ({
      id: item.id,
      label: item.values[nameFieldId]?.trim() || item.id,
    }));
  }, [page.data, nameFieldId]);

  return (
    <section className="border-t border-border px-4 py-3">
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        Записи CRM
      </h3>
      {links.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Совпадений по адресу пока нет
        </p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1">
          {links.map((link) => {
            const entity = entities.find((item) => item.id === link.entityId);
            return (
              <li
                key={link.id}
                className="flex items-center justify-between gap-2"
              >
                <button
                  type="button"
                  className="min-w-0 truncate text-left text-sm underline-offset-2 hover:underline"
                  onClick={() => onOpenRecord?.(link.entityId, link.recordId)}
                >
                  {entity?.name ? `${entity.name}: ` : ""}
                  {link.label || link.recordId}
                </button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void unlinkMailRecord(link.id)
                      .then(onChanged)
                      .catch((error: unknown) => {
                        toast.error(
                          error instanceof Error
                            ? error.message
                            : "Не удалось убрать привязку",
                        );
                      });
                  }}
                >
                  Убрать
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <form
        className="mt-3 flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void page.refetch();
        }}
      >
        <select
          className="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
          value={selected}
          onChange={(event) => {
            setEntityId(event.target.value);
            setQuery("");
          }}
        >
          {readable.map((entity) => (
            <option key={entity.id} value={entity.id}>
              {entity.name}
            </option>
          ))}
        </select>
        <div className="flex gap-2">
          <Input
            value={query}
            placeholder="Название записи"
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={page.isFetching}>
            Найти
          </Button>
        </div>
      </form>
      {hits.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button
                type="button"
                className="text-sm underline-offset-2 hover:underline"
                onClick={() => {
                  void linkMailRecord({
                    threadId,
                    entityId: selected,
                    recordId: hit.id,
                    label: hit.label,
                  })
                    .then(() => {
                      setQuery("");
                      onChanged();
                    })
                    .catch((error: unknown) => {
                      toast.error(
                        error instanceof Error
                          ? error.message
                          : "Не удалось привязать запись",
                      );
                    });
                }}
              >
                Привязать «{hit.label}»
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
