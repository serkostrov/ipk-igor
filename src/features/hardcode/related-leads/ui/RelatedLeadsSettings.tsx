import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  fetchEntityRecordsForEntity,
  findDepartmentsEntity,
  findLegalEntitiesEntity,
  getEntityRecordTitle,
  getEntityValueContext,
  getSystemUsersEntity,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { notifyError } from "@/shared/lib/notify";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  fetchRelatedLeadsSettingsForEdit,
  saveRelatedLeadsSettings,
  type RelatedLeadsSettings,
} from "../model/settings";

const NONE = "__none__";

function entityByNames(
  entities: readonly Entity[],
  names: readonly string[],
): Entity | null {
  const wanted = names.map((name) => name.trim().toLocaleLowerCase("ru"));
  return (
    entities.find((entity) => {
      const labels = [entity.name, entity.namePlural].map((item) =>
        item.trim().toLocaleLowerCase("ru"),
      );
      return labels.some((label) => wanted.includes(label));
    }) ?? null
  );
}

function RecordSelect({
  records,
  entity,
  value,
  onChange,
}: {
  records: readonly EntityRecord[];
  entity: Entity | null;
  value: string;
  onChange: (id: string) => void;
}) {
  const titleOf = (record: EntityRecord) => {
    if (!entity) return record.id;
    return (
      getEntityRecordTitle(
        getEntityValueContext([entity], null),
        entity,
        record,
        "",
      ).trim() || record.id
    );
  };
  const selected = records.find((record) => record.id === value);
  return (
    <Select
      value={value || NONE}
      onValueChange={(next) => onChange(!next || next === NONE ? "" : next)}
    >
      <SelectTrigger className="h-9 w-full min-w-40 text-sm">
        <SelectValue placeholder="Не выбрано">
          {selected ? titleOf(selected) : "Не выбрано"}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Не выбрано</SelectItem>
        {records.map((record) => (
          <SelectItem key={record.id} value={record.id}>
            {titleOf(record)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function RelatedLeadsSettings() {
  const { entities } = useEntityConfig();
  const departmentsEntity = findDepartmentsEntity(entities);
  const legalEntity = findLegalEntitiesEntity(entities);
  const funnelEntity = entityByNames(entities, ["Воронка", "Воронки"]);
  const counterpartyEntity = entityByNames(entities, [
    "Контрагент",
    "Контрагенты",
  ]);
  const usersEntity = getSystemUsersEntity(entities);
  const leadEntity = entityByNames(entities, ["Лид", "Лиды"]);

  const [settings, setSettings] = useState<RelatedLeadsSettings | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [section, setSection] = useState<
    "general" | "departments" | "legals" | "fields"
  >("general");
  const [departments, setDepartments] = useState<EntityRecord[]>([]);
  const [legals, setLegals] = useState<EntityRecord[]>([]);
  const [funnels, setFunnels] = useState<EntityRecord[]>([]);
  const [counterparties, setCounterparties] = useState<EntityRecord[]>([]);
  const [users, setUsers] = useState<EntityRecord[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await fetchRelatedLeadsSettingsForEdit();
        if (cancelled) return;
        setSettings(loaded.settings);
        setUpdatedAt(loaded.updatedAt);
      } catch (error) {
        notifyError("Не удалось загрузить настройки связанных лидов", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [deptRows, legalRows, funnelRows, cpRows, userRows] =
          await Promise.all([
            departmentsEntity
              ? fetchEntityRecordsForEntity(departmentsEntity.id)
              : Promise.resolve([]),
            legalEntity
              ? fetchEntityRecordsForEntity(legalEntity.id)
              : Promise.resolve([]),
            funnelEntity
              ? fetchEntityRecordsForEntity(funnelEntity.id)
              : Promise.resolve([]),
            counterpartyEntity
              ? fetchEntityRecordsForEntity(counterpartyEntity.id)
              : Promise.resolve([]),
            usersEntity
              ? fetchEntityRecordsForEntity(usersEntity.id)
              : Promise.resolve([]),
          ]);
        if (cancelled) return;
        setDepartments(deptRows);
        setLegals(legalRows);
        setFunnels(funnelRows);
        setCounterparties(cpRows);
        setUsers(userRows);
      } catch (error) {
        notifyError("Не удалось загрузить справочники", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    counterpartyEntity,
    departmentsEntity,
    funnelEntity,
    legalEntity,
    usersEntity,
  ]);

  const departmentTitle = useMemo(() => {
    const map = new Map<string, string>();
    if (!departmentsEntity) return map;
    const ctx = getEntityValueContext([departmentsEntity], null);
    for (const record of departments) {
      map.set(
        record.id,
        getEntityRecordTitle(ctx, departmentsEntity, record, "").trim() ||
          record.id,
      );
    }
    return map;
  }, [departments, departmentsEntity]);

  if (!settings) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">Загрузка настроек…</p>
      </div>
    );
  }

  const toggleField = (fieldId: string, bucket: "sync" | "owned") => {
    setSettings((prev) => {
      if (!prev) return prev;
      const key = bucket === "sync" ? "syncFieldIds" : "ownedFieldIds";
      const other = bucket === "sync" ? "ownedFieldIds" : "syncFieldIds";
      const has = prev[key].includes(fieldId);
      return {
        ...prev,
        [key]: has
          ? prev[key].filter((id) => id !== fieldId)
          : [...prev[key], fieldId],
        [other]: prev[other].filter((id) => id !== fieldId),
      };
    });
  };

  const sections = [
    { id: "general", label: "Основное" },
    { id: "departments", label: "Отделы" },
    { id: "legals", label: "Юрлица" },
    { id: "fields", label: "Поля лида" },
  ] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            Связанные лиды
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Матрица отделов, юрлиц и воронок. Связанный лид создаётся, когда
            юрлицо отдела отличается от юрлица основного лида.
          </p>
        </div>
        <Button
          disabled={saving}
          onClick={() => {
            void (async () => {
              setSaving(true);
              try {
                const next = await saveRelatedLeadsSettings(
                  settings,
                  updatedAt,
                );
                setUpdatedAt(next);
                toast.success("Настройки сохранены");
              } catch (error) {
                notifyError("Не удалось сохранить настройки", error);
              } finally {
                setSaving(false);
              }
            })();
          }}
        >
          {saving ? "Сохранение…" : "Сохранить"}
        </Button>
      </div>

      <Tabs
        value={section}
        onValueChange={(value) => {
          if (
            value === "general" ||
            value === "departments" ||
            value === "legals" ||
            value === "fields"
          ) {
            setSection(value);
          }
        }}
        className="min-h-0 flex-1 gap-4 overflow-hidden"
      >
        <TabsList
          className="w-full max-w-full shrink-0 justify-start overflow-x-auto"
          aria-label="Разделы связанных лидов"
        >
          {sections.map((item) => (
            <TabsTrigger
              key={item.id}
              value={item.id}
              className="flex-none px-3"
            >
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pb-6">
          {section === "general" ? (
            <section className="grid gap-3 rounded-xl border border-border bg-card p-4 md:grid-cols-2">
              <div className="grid gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  Юрлицо ИПК
                </span>
                <RecordSelect
                  records={legals}
                  entity={legalEntity}
                  value={settings.ipkLegalEntityId}
                  onChange={(id) =>
                    setSettings((prev) =>
                      prev ? { ...prev, ipkLegalEntityId: id } : prev,
                    )
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  Воронка ИПК для чужого основного лида
                </span>
                <RecordSelect
                  records={funnels}
                  entity={funnelEntity}
                  value={settings.ipkForeignFunnelId}
                  onChange={(id) =>
                    setSettings((prev) =>
                      prev ? { ...prev, ipkForeignFunnelId: id } : prev,
                    )
                  }
                />
              </div>
            </section>
          ) : null}

          {section === "departments" ? (
            <section className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <div>
                <h3 className="text-sm font-semibold">Отделы</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  Юрлицо, воронка и главный инженер каждого отдела.
                </p>
              </div>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Отдел</TableHead>
                      <TableHead>Юрлицо</TableHead>
                      <TableHead>Воронка</TableHead>
                      <TableHead>Главный инженер</TableHead>
                      <TableHead>Краткое имя</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {settings.departments.map((row, index) => (
                      <TableRow key={row.departmentId}>
                        <TableCell>
                          {departmentTitle.get(row.departmentId) ??
                            row.shortName}
                        </TableCell>
                        <TableCell>
                          <RecordSelect
                            records={legals}
                            entity={legalEntity}
                            value={row.legalEntityId}
                            onChange={(id) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const departmentsNext =
                                  prev.departments.slice();
                                departmentsNext[index] = {
                                  ...row,
                                  legalEntityId: id,
                                };
                                return {
                                  ...prev,
                                  departments: departmentsNext,
                                };
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <RecordSelect
                            records={funnels}
                            entity={funnelEntity}
                            value={row.funnelId}
                            onChange={(id) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const departmentsNext =
                                  prev.departments.slice();
                                departmentsNext[index] = {
                                  ...row,
                                  funnelId: id,
                                };
                                return {
                                  ...prev,
                                  departments: departmentsNext,
                                };
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <RecordSelect
                            records={users}
                            entity={usersEntity}
                            value={row.chiefEngineerUserId}
                            onChange={(id) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const departmentsNext =
                                  prev.departments.slice();
                                departmentsNext[index] = {
                                  ...row,
                                  chiefEngineerUserId: id,
                                };
                                return {
                                  ...prev,
                                  departments: departmentsNext,
                                };
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            className="h-9"
                            value={row.shortName}
                            onChange={(event) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const departmentsNext =
                                  prev.departments.slice();
                                departmentsNext[index] = {
                                  ...row,
                                  shortName: event.target.value,
                                };
                                return {
                                  ...prev,
                                  departments: departmentsNext,
                                };
                              })
                            }
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          ) : null}

          {section === "legals" ? (
            <section className="grid gap-3 rounded-xl border border-border bg-card p-4">
              <div>
                <h3 className="text-sm font-semibold">Юрлица</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  Контрагент внутреннего заказчика и воронка по умолчанию.
                </p>
              </div>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Юрлицо</TableHead>
                      <TableHead>Контрагент внутреннего заказчика</TableHead>
                      <TableHead>Воронка по умолчанию</TableHead>
                      <TableHead>Краткое имя</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {settings.legalEntities.map((row, index) => (
                      <TableRow key={row.legalEntityId}>
                        <TableCell>
                          {row.shortName || row.legalEntityId}
                        </TableCell>
                        <TableCell>
                          <RecordSelect
                            records={counterparties}
                            entity={counterpartyEntity}
                            value={row.counterpartyId}
                            onChange={(id) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const next = prev.legalEntities.slice();
                                next[index] = { ...row, counterpartyId: id };
                                return { ...prev, legalEntities: next };
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <RecordSelect
                            records={funnels}
                            entity={funnelEntity}
                            value={row.defaultFunnelId}
                            onChange={(id) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const next = prev.legalEntities.slice();
                                next[index] = { ...row, defaultFunnelId: id };
                                return { ...prev, legalEntities: next };
                              })
                            }
                          />
                        </TableCell>
                        <TableCell>
                          <Input
                            className="h-9"
                            value={row.shortName}
                            onChange={(event) =>
                              setSettings((prev) => {
                                if (!prev) return prev;
                                const next = prev.legalEntities.slice();
                                next[index] = {
                                  ...row,
                                  shortName: event.target.value,
                                };
                                return { ...prev, legalEntities: next };
                              })
                            }
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>
          ) : null}

          {section === "fields" ? (
            leadEntity ? (
              <section className="grid gap-3 rounded-xl border border-border bg-card p-4">
                <div>
                  <h3 className="text-sm font-semibold">Поля лида</h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Поля связанного лида приходят из основного. Менеджер
                    совпадает с менеджером основного лида, ГИП — с главным
                    инженером. Задание приходит на принятие решения.
                  </p>
                </div>
                <div className="grid gap-1.5">
                  {leadEntity.fields.map((field) => {
                    const sync = settings.syncFieldIds.includes(field.id);
                    const owned = settings.ownedFieldIds.includes(field.id);
                    return (
                      <div
                        key={field.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm"
                      >
                        <span className="font-medium">{field.name}</span>
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            variant={sync ? "default" : "outline"}
                            onClick={() => toggleField(field.id, "sync")}
                          >
                            Синхронизировать
                          </Button>
                          <Button
                            size="sm"
                            variant={owned ? "default" : "outline"}
                            onClick={() => toggleField(field.id, "owned")}
                          >
                            Своё
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : (
              <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                Сущность «Лид» не найдена.
              </p>
            )
          ) : null}
        </div>
      </Tabs>
    </div>
  );
}
