-- Calendar parts for formula fields: YEAR / MONTH / DAY / DATE / EOMONTH.
-- Keeps the SQL evaluator in parity with formula.ts.

create or replace function public.er_formula_make_date(
  p_year float8,
  p_month float8,
  p_day float8
)
returns jsonb
language plpgsql
immutable
as $$
declare
  y int;
  m int;
  d int;
begin
  if p_year is null or p_month is null or p_day is null then
    return 'null'::jsonb;
  end if;
  if p_year <> p_year or p_month <> p_month or p_day <> p_day then
    return 'null'::jsonb;
  end if;
  y := round(p_year)::int;
  m := round(p_month)::int;
  d := round(p_day)::int;
  if m < 1 or m > 12 or d < 1 then
    return 'null'::jsonb;
  end if;
  begin
    return to_jsonb(to_char(make_date(y, m, d), 'YYYY-MM-DD'));
  exception when others then
    return 'null'::jsonb;
  end;
end;
$$;

create or replace function er_formula_parse_node(p_tokens jsonb, p_pos int, p_min int)
returns jsonb language plpgsql immutable as $$
declare
  pos int := p_pos;
  tok jsonb;
  kind text;
  val text;
  node jsonb;
  child jsonb;
  acc jsonb;
  rhs jsonb;
  args jsonb := '[]';
  name text;
  cmp_done boolean := false;
begin
  tok := p_tokens -> pos;
  kind := tok ->> 'k';
  val := tok ->> 'v';
  if kind = 'op' and val in ('-', '+') then
    pos := pos + 1;
    child := er_formula_parse_node(p_tokens, pos, 6);
    pos := (child ->> 'pos')::int;
    node := jsonb_build_object('type', 'unary', 'op', val, 'arg', child -> 'node');
  elsif kind = 'id' and val in ('NOT', 'НЕ') then
    pos := pos + 1;
    child := er_formula_parse_node(p_tokens, pos, 3);
    pos := (child ->> 'pos')::int;
    node := jsonb_build_object('type', 'unary', 'op', 'NOT', 'arg', child -> 'node');
  elsif kind = 'num' then
    pos := pos + 1;
    node := jsonb_build_object('type', 'number', 'value', val::float8);
  elsif kind = 'str' then
    pos := pos + 1;
    node := jsonb_build_object('type', 'string', 'value', val);
  elsif kind = 'ref' then
    if val = '' then raise exception 'Пустая ссылка на поле'; end if;
    pos := pos + 1;
    node := jsonb_build_object('type', 'ref', 'fieldId', val);
  elsif kind = 'op' and val = '(' then
    pos := pos + 1;
    child := er_formula_parse_node(p_tokens, pos, 1);
    pos := (child ->> 'pos')::int;
    node := child -> 'node';
    if p_tokens -> pos ->> 'k' <> 'op' or p_tokens -> pos ->> 'v' <> ')' then
      raise exception 'Ожидается «)»';
    end if;
    pos := pos + 1;
  elsif kind = 'id' then
    if val in ('TRUE', 'ИСТИНА') then
      pos := pos + 1;
      node := jsonb_build_object('type', 'boolean', 'value', true);
    elsif val in ('FALSE', 'ЛОЖЬ') then
      pos := pos + 1;
      node := jsonb_build_object('type', 'boolean', 'value', false);
    else
      name := case val
        when 'IF' then 'IF' when 'ЕСЛИ' then 'IF'
        when 'MIN' then 'MIN' when 'МИН' then 'MIN'
        when 'MAX' then 'MAX' when 'МАКС' then 'MAX'
        when 'ROUND' then 'ROUND' when 'ОКРУГЛ' then 'ROUND'
        when 'ABS' then 'ABS' when 'МОДУЛЬ' then 'ABS'
        when 'COALESCE' then 'COALESCE' when 'ПЕРВОЕ' then 'COALESCE'
        when 'WORKDAYS' then 'WORKDAYS' when 'РАБДНИ' then 'WORKDAYS'
        when 'WORKDAY' then 'WORKDAY' when 'РАБДЕНЬ' then 'WORKDAY'
        when 'DAYS' then 'DAYS' when 'ДНИ' then 'DAYS'
        when 'ADDDAYS' then 'ADDDAYS' when 'КАЛДНИ' then 'ADDDAYS'
        when 'TODAY' then 'TODAY' when 'СЕГОДНЯ' then 'TODAY'
        when 'DURATION' then 'DURATION' when 'СРОК' then 'DURATION'
        when 'YEAR' then 'YEAR' when 'ГОД' then 'YEAR'
        when 'MONTH' then 'MONTH' when 'МЕСЯЦ' then 'MONTH'
        when 'DAY' then 'DAY' when 'ДЕНЬ' then 'DAY'
        when 'DATE' then 'DATE' when 'ДАТА' then 'DATE'
        when 'EOMONTH' then 'EOMONTH' when 'КОНЕЦМЕСЯЦА' then 'EOMONTH'
      end;
      if name is null then raise exception 'Неизвестная функция «%»', val; end if;
      pos := pos + 1;
      if p_tokens -> pos ->> 'k' <> 'op' or p_tokens -> pos ->> 'v' <> '(' then
        raise exception 'Ожидается «(»';
      end if;
      pos := pos + 1;
      if not (p_tokens -> pos ->> 'k' = 'op' and p_tokens -> pos ->> 'v' = ')') then
        child := er_formula_parse_node(p_tokens, pos, 1);
        pos := (child ->> 'pos')::int;
        args := args || (child -> 'node');
        while p_tokens -> pos ->> 'k' = 'op' and p_tokens -> pos ->> 'v' = ',' loop
          pos := pos + 1;
          child := er_formula_parse_node(p_tokens, pos, 1);
          pos := (child ->> 'pos')::int;
          args := args || (child -> 'node');
        end loop;
      end if;
      if p_tokens -> pos ->> 'k' <> 'op' or p_tokens -> pos ->> 'v' <> ')' then
        raise exception 'Ожидается «)»';
      end if;
      pos := pos + 1;
      node := jsonb_build_object('type', 'call', 'name', name, 'args', args);
    end if;
  elsif kind = 'eof' then
    raise exception 'Формула оборвалась';
  else
    raise exception 'Ошибка в формуле';
  end if;

  acc := node;
  loop
    tok := p_tokens -> pos;
    kind := tok ->> 'k';
    val := tok ->> 'v';
    if p_min <= 1 and kind = 'id' and val in ('OR', 'ИЛИ') then
      pos := pos + 1;
      rhs := er_formula_parse_node(p_tokens, pos, 2);
      pos := (rhs ->> 'pos')::int;
      acc := jsonb_build_object('type', 'binary', 'op', 'OR', 'left', acc, 'right', rhs -> 'node');
    elsif p_min <= 2 and kind = 'id' and val in ('AND', 'И') then
      pos := pos + 1;
      rhs := er_formula_parse_node(p_tokens, pos, 3);
      pos := (rhs ->> 'pos')::int;
      acc := jsonb_build_object('type', 'binary', 'op', 'AND', 'left', acc, 'right', rhs -> 'node');
    elsif p_min <= 3 and not cmp_done and kind = 'op' and val in ('=', '!=', '>', '<', '>=', '<=') then
      pos := pos + 1;
      cmp_done := true;
      rhs := er_formula_parse_node(p_tokens, pos, 4);
      pos := (rhs ->> 'pos')::int;
      acc := jsonb_build_object('type', 'binary', 'op', val, 'left', acc, 'right', rhs -> 'node');
    elsif p_min <= 4 and kind = 'op' and val in ('+', '-') then
      pos := pos + 1;
      rhs := er_formula_parse_node(p_tokens, pos, 5);
      pos := (rhs ->> 'pos')::int;
      acc := jsonb_build_object('type', 'binary', 'op', val, 'left', acc, 'right', rhs -> 'node');
    elsif p_min <= 5 and kind = 'op' and val in ('*', '/') then
      pos := pos + 1;
      rhs := er_formula_parse_node(p_tokens, pos, 6);
      pos := (rhs ->> 'pos')::int;
      acc := jsonb_build_object('type', 'binary', 'op', val, 'left', acc, 'right', rhs -> 'node');
    else
      exit;
    end if;
  end loop;
  return jsonb_build_object('node', acc, 'pos', pos);
end $$;

create or replace function er_formula_eval_node(
  p_node jsonb, p_values jsonb, p_today text
) returns jsonb language plpgsql immutable as $$
declare
  kind text := p_node ->> 'type';
  op text := p_node ->> 'op';
  l jsonb; r jsonb; a0 jsonb; a1 jsonb; a2 jsonb;
  args jsonb;
  x float8; y float8; digits int; factor float8; shift int;
  ld text; rd text;
  nums float8[] := array[]::float8[];
  argv jsonb;
  el jsonb;
  coalesce_item jsonb;
  v jsonb;
  sa text; sb text;
  diff float8;
begin
  case kind
    when 'number' then return p_node -> 'value';
    when 'string' then return p_node -> 'value';
    when 'boolean' then return p_node -> 'value';
    when 'ref' then return er_formula_norm(p_values -> (p_node ->> 'fieldId'));
    when 'unary' then
      v := er_formula_eval_node(p_node -> 'arg', p_values, p_today);
      if op = 'NOT' then return to_jsonb(not er_formula_truthy(v)); end if;
      x := er_formula_to_number(v);
      return er_formula_finite(case when op = '-' then -x else x end);
    when 'binary' then
      l := er_formula_eval_node(p_node -> 'left', p_values, p_today);
      r := er_formula_eval_node(p_node -> 'right', p_values, p_today);
      if op = 'AND' then
        return to_jsonb(er_formula_truthy(l) and er_formula_truthy(r));
      elsif op = 'OR' then
        return to_jsonb(er_formula_truthy(l) or er_formula_truthy(r));
      elsif op in ('=', '!=', '>', '<', '>=', '<=') then
        if er_formula_kind(l) in ('number', 'boolean', 'null')
           and er_formula_kind(r) in ('number', 'boolean', 'null') then
          diff := er_formula_to_number(l) - er_formula_to_number(r);
        else
          sa := er_formula_trim(er_formula_lower(er_formula_text(l)));
          sb := er_formula_trim(er_formula_lower(er_formula_text(r)));
          diff := case when sa = sb then 0
                       when sa < sb collate "C" then -1 else 1 end;
        end if;
        return to_jsonb(case op
          when '=' then diff = 0 when '!=' then diff <> 0
          when '>' then diff > 0 when '<' then diff < 0
          when '>=' then diff >= 0 else diff <= 0 end);
      end if;
      x := er_formula_to_number(l);
      y := er_formula_to_number(r);
      if op = '+' then
        ld := case when er_formula_kind(l) = 'string' then er_formula_extract_date(l #>> '{}') end;
        if ld is not null and er_formula_kind(r) = 'number' then
          -- JS: Math.max(0, NaN) - 1 = NaN -> addBusinessDays() returns the same date.
          if y = 'NaN'::float8 then return to_jsonb(ld); end if;
          shift := er_formula_shift_int(y);
          if shift is null then return 'null'::jsonb; end if;
          return to_jsonb(to_char(er_formula_add_business_days(er_formula_to_date(ld),
            greatest(0, shift) - 1), 'YYYY-MM-DD'));
        end if;
        return er_formula_finite(x + y);
      elsif op = '-' then
        ld := case when er_formula_kind(l) = 'string' then er_formula_extract_date(l #>> '{}') end;
        rd := case when er_formula_kind(r) = 'string' then er_formula_extract_date(r #>> '{}') end;
        if ld is not null and rd is not null then
          return to_jsonb((er_formula_to_date(ld) - er_formula_to_date(rd))::float8);
        elsif ld is not null and er_formula_kind(r) = 'number' then
          if y = 'NaN'::float8 then return to_jsonb(ld); end if;
          shift := er_formula_shift_int(y);
          if shift is null then return 'null'::jsonb; end if;
          return to_jsonb(to_char(er_formula_add_business_days(er_formula_to_date(ld),
            -(greatest(0, shift) - 1)), 'YYYY-MM-DD'));
        end if;
        return er_formula_finite(x - y);
      elsif op = '*' then
        return er_formula_finite(x * y);
      else
        if y = 0 then return 'null'::jsonb; end if;
        return er_formula_finite(x / y);
      end if;
    when 'call' then
      args := coalesce(p_node -> 'args', '[]'::jsonb);
      -- every argument is evaluated eagerly (same as the TS engine)
      argv := '[]'::jsonb;
      for el in select jsonb_array_elements(args) loop
        argv := argv || er_formula_eval_node(el, p_values, p_today);
      end loop;
      a0 := er_formula_norm(argv -> 0);
      a1 := er_formula_norm(argv -> 1);
      a2 := er_formula_norm(argv -> 2);
      op := p_node ->> 'name';
      if op = 'IF' then
        if er_formula_truthy(a0) then return a1; else return a2; end if;
      elsif op in ('MIN', 'MAX') then
        select array_agg(er_formula_to_number(num_val) order by ord)
          into nums
          from jsonb_array_elements(argv) with ordinality as t(num_val, ord)
        where not er_formula_empty(num_val)
          and er_formula_is_finite(er_formula_to_number(num_val));
        if nums is null or cardinality(nums) = 0 then return 'null'::jsonb; end if;
        x := case when op = 'MIN' then (select min(u) from unnest(nums) u)
                  else (select max(u) from unnest(nums) u) end;
        return er_formula_finite(x);
      elsif op = 'ROUND' then
        -- JS: Math.round(NaN) = NaN -> 10 ** NaN = NaN -> null.
        if er_formula_to_number(a1) = 'NaN'::float8 then return 'null'::jsonb; end if;
        -- clamp in float before the int cast: Math.min(6, 1e21) = 6 must not overflow
        digits := greatest(0.0, least(6.0, er_formula_round_js(er_formula_to_number(a1))))::int;
        factor := case digits when 0 then 1.0 when 1 then 10.0 when 2 then 100.0
                               when 3 then 1000.0 when 4 then 10000.0
                               when 5 then 100000.0 else 1000000.0 end;
        x := er_formula_round_js((er_formula_to_number(a0) + 2.220446049250313e-16) * factor) / factor;
        return er_formula_finite(x);
      elsif op = 'ABS' then
        return er_formula_finite(abs(er_formula_to_number(a0)));
      elsif op = 'COALESCE' then
        for coalesce_item in select jsonb_array_elements(argv) loop
          if not er_formula_empty(coalesce_item) then return coalesce_item; end if;
        end loop;
        return 'null'::jsonb;
      elsif op = 'WORKDAYS' then
        ld := er_formula_extract_date(er_formula_text(a0));
        rd := er_formula_extract_date(er_formula_text(a1));
        if ld is null or rd is null then return 'null'::jsonb; end if;
        return to_jsonb(er_formula_business_days_between(er_formula_to_date(ld), er_formula_to_date(rd)));
      elsif op = 'WORKDAY' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        -- JS: NaN shift -> addBusinessDays() returns the same date.
        if er_formula_to_number(a1) = 'NaN'::float8 then return to_jsonb(ld); end if;
        shift := er_formula_shift_int(er_formula_to_number(a1));
        if shift is null then return 'null'::jsonb; end if;
        return to_jsonb(to_char(er_formula_add_business_days(er_formula_to_date(ld), shift), 'YYYY-MM-DD'));
      elsif op = 'DAYS' then
        ld := er_formula_extract_date(er_formula_text(a0));
        rd := er_formula_extract_date(er_formula_text(a1));
        if ld is null or rd is null then return 'null'::jsonb; end if;
        return to_jsonb(er_formula_round_js(
          (er_formula_to_date(ld) - er_formula_to_date(rd))::float8 * -1.0)::float8);
      elsif op = 'ADDDAYS' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        -- JS mirrors exactly: an invalid Date is rendered as the junk string "NaN-NaN-NaN"
        -- (NaN or out-of-range shift). Kept for parity — reachable only with garbage input.
        if not er_formula_is_finite(er_formula_to_number(a1))
           or abs(er_formula_to_number(a1)) > 3650000 then
          return '"NaN-NaN-NaN"'::jsonb; -- text literal -> jsonb string (to_jsonb('...') is ambiguous)
        end if;
        shift := er_formula_shift_int(er_formula_to_number(a1));
        return to_jsonb(to_char(er_formula_to_date(ld) + shift, 'YYYY-MM-DD'));
      elsif op = 'TODAY' then
        return to_jsonb(p_today);
      elsif op = 'DURATION' then
        return public.er_formula_duration(er_formula_text(a0), er_formula_text(a1));
      elsif op = 'YEAR' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        return to_jsonb(extract(year from er_formula_to_date(ld))::int);
      elsif op = 'MONTH' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        return to_jsonb(extract(month from er_formula_to_date(ld))::int);
      elsif op = 'DAY' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        return to_jsonb(extract(day from er_formula_to_date(ld))::int);
      elsif op = 'DATE' then
        return public.er_formula_make_date(
          er_formula_to_number(a0),
          er_formula_to_number(a1),
          er_formula_to_number(a2)
        );
      elsif op = 'EOMONTH' then
        ld := er_formula_extract_date(er_formula_text(a0));
        if ld is null then return 'null'::jsonb; end if;
        return to_jsonb(to_char((date_trunc('month', er_formula_to_date(ld)) + interval '1 month' - interval '1 day')::date, 'YYYY-MM-DD'));
      end if;
      return 'null'::jsonb;
    else
      return 'null'::jsonb;
  end case;
end $$;
