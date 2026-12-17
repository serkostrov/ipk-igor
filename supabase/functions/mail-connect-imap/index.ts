import {
  errorText,
  handleOptions,
  json,
  requireUser,
  adminClient,
} from "../mail/http.ts";
import { connectImap } from "../mail/runtime.ts";

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const user = await requireUser(req);
  if (user instanceof Response) return user;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const result = await connectImap(adminClient(), user.id, body);
    return json(result);
  } catch (error) {
    return json({ error: errorText(error) }, 400);
  }
});
