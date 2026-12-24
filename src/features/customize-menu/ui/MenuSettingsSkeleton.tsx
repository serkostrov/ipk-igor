export function MenuSettingsSkeleton() {
  return (
    <div
      className="flex flex-col gap-4"
      aria-busy="true"
      aria-label="Загрузка меню"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight">
          Навигационное меню
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Структура бокового меню: группы и пункты. Чтобы изменить порядок,
          нажмите на пункт или группу и выберите место у нужной строки.
        </p>
      </div>

      <div className="rounded-xl border border-border bg-card p-3">
        <div className="flex flex-col gap-2">
          {Array.from({ length: 20 }, (_, index) => (
            <div
              key={index}
              className="h-10 w-full animate-pulse rounded-md border border-dashed border-border bg-muted/40"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
