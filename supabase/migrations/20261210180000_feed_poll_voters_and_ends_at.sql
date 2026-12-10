-- Poll managers (author + system admin) see named voters at any time, and
-- may change ends_at during the poll and after it finishes.

create or replace function public.feed_build_poll_json(p_poll_id text, p_user_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_poll public.feed_polls%rowtype;
  v_options jsonb := '[]'::jsonb;
  v_my_votes text[];
  v_total int := 0;
  v_ended boolean;
  v_has_voted boolean;
  v_show_results boolean;
  v_can_vote boolean;
  v_can_manage boolean;
  v_eligible_count int := 0;
  v_targets jsonb := '[]'::jsonb;
begin
  select * into v_poll from public.feed_polls where id = p_poll_id;
  if not found then
    return null;
  end if;

  select coalesce(array_agg(option_id), array[]::text[])
  into v_my_votes
  from public.feed_poll_votes
  where poll_id = p_poll_id and user_id = p_user_id;

  v_has_voted := coalesce(cardinality(v_my_votes), 0) > 0;
  v_ended := v_poll.ends_at is not null and v_poll.ends_at <= now();
  v_can_manage := public.feed_can_manage_post(v_poll.post_id);
  -- Managers always see tallies; others only after their vote or poll end.
  v_show_results := v_can_manage or v_has_voted or v_ended;
  v_can_vote := public.feed_poll_user_eligible(p_poll_id, p_user_id);

  select coalesce(count(*)::int, 0) into v_total
  from public.feed_poll_votes
  where poll_id = p_poll_id;

  select coalesce(count(*)::int, 0) into v_eligible_count
  from public.feed_poll_eligible_users
  where poll_id = p_poll_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'kind', t.kind,
      'id', t.target_id
    ) order by t.kind, t.target_id
  ), '[]'::jsonb)
  into v_targets
  from public.feed_poll_audience_targets t
  where t.poll_id = p_poll_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'label', o.label,
      'sort_order', o.sort_order,
      'vote_count', case when v_show_results then (
        select count(*)::int from public.feed_poll_votes v
        where v.poll_id = p_poll_id and v.option_id = o.id
      ) else 0 end,
      'selected', o.id = any (v_my_votes),
      'voter_user_ids', case when v_can_manage then (
        select coalesce(jsonb_agg(v.user_id order by v.user_id), '[]'::jsonb)
        from public.feed_poll_votes v
        where v.poll_id = p_poll_id and v.option_id = o.id
      ) else '[]'::jsonb end
    ) order by o.sort_order, o.id
  ), '[]'::jsonb)
  into v_options
  from public.feed_poll_options o
  where o.poll_id = p_poll_id;

  return jsonb_build_object(
    'id', v_poll.id,
    'question', v_poll.question,
    'allow_multiple', v_poll.allow_multiple,
    'ends_at', v_poll.ends_at,
    'ended', v_ended,
    'has_voted', v_has_voted,
    'show_results', v_show_results,
    'can_reveal_voters', v_can_manage,
    'can_vote', v_can_vote,
    'audience_mode', v_poll.audience_mode,
    'audience_targets', v_targets,
    'eligible_count', v_eligible_count,
    'total_votes', case when v_show_results then v_total else 0 end,
    'my_option_ids', to_jsonb(coalesce(v_my_votes, array[]::text[])),
    'options', v_options
  );
end;
$$;

create or replace function public.feed_update_poll_ends_at(
  p_poll_id text,
  p_ends_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ctx jsonb := public.feed_viewer_context();
  v_uid text := v_ctx ->> 'user_id';
  v_poll public.feed_polls%rowtype;
begin
  select * into v_poll from public.feed_polls where id = p_poll_id;
  if not found then
    raise exception 'Опрос не найден';
  end if;
  if not public.feed_can_manage_post(v_poll.post_id, v_ctx) then
    raise exception 'Недостаточно прав для изменения опроса';
  end if;

  update public.feed_polls
  set ends_at = p_ends_at
  where id = p_poll_id;

  perform public.feed_audit(
    'poll.ends_at.update',
    v_poll.post_id,
    null,
    jsonb_build_object(
      'poll_id', p_poll_id,
      'ends_at', p_ends_at,
      'previous_ends_at', v_poll.ends_at
    )
  );

  return public.feed_build_poll_json(p_poll_id, v_uid);
end;
$$;

grant execute on function public.feed_build_poll_json(text, text)
  to authenticated, service_role;
grant execute on function public.feed_update_poll_ends_at(text, timestamptz)
  to authenticated, service_role;
