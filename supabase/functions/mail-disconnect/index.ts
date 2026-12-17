import {
  adminClient,
  errorText,
  handleOptions,
  json,
  readJson,
  requireUser,
} from "../mail/http.ts";
import { disconnectAccount, loadOwnedAccount } from "../mail/runtime.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  try {
    const body = await readJson(req);
    const accountId = typeof body.accountId === "string" ? body.accountId : "";
    if (!accountId) return json({ error: "Не указан ящик" }, 400);
    const admin = adminClient();
    const account = await loadOwnedAccount(admin, user.id, accountId);
    await disconnectAccount(admin, account, body.purge === true);
    return json({ ok: true });
  } catch (error) {
    return json({ error: errorText(error) }, 400);
  }
});
