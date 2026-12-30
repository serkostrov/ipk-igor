export function CompletedLeadBanner({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <aside className="mt-4 rounded-lg border border-border bg-muted/40 px-3.5 py-3 text-sm">
      Лид завершён. Данные этапов доступны только для просмотра.
    </aside>
  );
}
