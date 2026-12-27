type PendingStart = {
  leadId: string;
  resolve: (started: boolean) => void;
};

let pending: PendingStart | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeTkpRecalcStartDialog(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTkpRecalcStartLeadId(): string | null {
  return pending?.leadId ?? null;
}

export function requestTkpRecalcStartDialog(leadId: string): Promise<boolean> {
  if (pending) pending.resolve(false);
  return new Promise((resolve) => {
    pending = { leadId, resolve };
    emit();
  });
}

export function closeTkpRecalcStartDialog(started: boolean) {
  const current = pending;
  pending = null;
  emit();
  current?.resolve(started);
}
