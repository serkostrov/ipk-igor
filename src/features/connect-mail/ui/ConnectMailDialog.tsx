import { useState } from "react";
import { toast } from "sonner";
import {
  MAIL_PRESETS,
  connectImapAccount,
  type MailPresetId,
} from "@/entities/mail";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

export function ConnectMailDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: () => void;
}) {
  const [preset, setPreset] = useState<MailPresetId>("yandex");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [imapHost, setImapHost] = useState(MAIL_PRESETS[0].imapHost);
  const [imapPort, setImapPort] = useState(String(MAIL_PRESETS[0].imapPort));
  const [smtpHost, setSmtpHost] = useState(MAIL_PRESETS[0].smtpHost);
  const [smtpPort, setSmtpPort] = useState(String(MAIL_PRESETS[0].smtpPort));
  const [busy, setBusy] = useState(false);
  const custom = preset === "other";

  function applyPreset(id: MailPresetId) {
    const next =
      MAIL_PRESETS.find((item) => item.id === id) ??
      MAIL_PRESETS[MAIL_PRESETS.length - 1]!;
    setPreset(id);
    setImapHost(next.imapHost);
    setImapPort(String(next.imapPort));
    setSmtpHost(next.smtpHost);
    setSmtpPort(String(next.smtpPort));
  }

  async function connectImap() {
    setBusy(true);
    try {
      await connectImapAccount({
        email,
        password,
        imapHost,
        imapPort: Number(imapPort),
        imapSecure: Number(imapPort) !== 143,
        smtpHost,
        smtpPort: Number(smtpPort),
        smtpSecure: Number(smtpPort) === 465,
      });
      toast.success("Почта подключена");
      setPassword("");
      onConnected();
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось подключить почту",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Подключить почту</DialogTitle>
          <DialogDescription>
            Ящик видите только вы. Для Яндекса, Mail.ru и Gmail нужен пароль
            приложения.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          {MAIL_PRESETS.map((item) => (
            <Button
              key={item.id}
              type="button"
              size="sm"
              variant={preset === item.id ? "default" : "outline"}
              onClick={() => applyPreset(item.id)}
            >
              {item.label}
            </Button>
          ))}
        </div>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void connectImap();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-email">Адрес</Label>
            <Input
              id="mail-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mail-password">Пароль приложения</Label>
            <Input
              id="mail-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-imap">IMAP</Label>
              <Input
                id="mail-imap"
                value={imapHost}
                disabled={!custom}
                onChange={(event) => setImapHost(event.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-imap-port">Порт</Label>
              <Input
                id="mail-imap-port"
                inputMode="numeric"
                value={imapPort}
                disabled={!custom}
                onChange={(event) => setImapPort(event.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-smtp">SMTP</Label>
              <Input
                id="mail-smtp"
                value={smtpHost}
                disabled={!custom}
                onChange={(event) => setSmtpHost(event.target.value)}
                required
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-smtp-port">Порт</Label>
              <Input
                id="mail-smtp-port"
                inputMode="numeric"
                value={smtpPort}
                disabled={!custom}
                onChange={(event) => setSmtpPort(event.target.value)}
                required
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            993 и 465 — шифрование сразу, 143 и 587 — STARTTLS.
          </p>
          <Button type="submit" disabled={busy}>
            {busy ? "Проверяем вход…" : "Подключить"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
