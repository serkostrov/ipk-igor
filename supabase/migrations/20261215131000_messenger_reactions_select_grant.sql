-- Ensure authenticated clients can read reactions under RLS.
-- Without this grant, PostgREST fails the reactions query and (previously)
-- blanked the whole message thread.

grant select on public.messenger_reactions to authenticated;
