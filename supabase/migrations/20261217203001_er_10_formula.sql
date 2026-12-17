-- Record formula DSL evaluator in PL/pgSQL (Stream A, A-06).
-- Mirrors src/entities/entity/model/formula.ts (tokenize -> parse -> evaluate)
-- plus er_formula_cell_value() matching roundComputed() in field-value.ts.
--
-- PL/pgSQL pitfalls already accounted for below:
--   1. INOUT/OUT params require RETURNS RECORD -> parser returns jsonb {node, pos}.
--   2. left / right / full are reserved words -> never use as variable names.
--   3. Postgres lacks isfinite(float8) -> custom er_formula_is_finite().
--   4. LANGUAGE SQL cannot contain DECLARE -> use LANGUAGE plpgsql.
--   5. substring(str FROM 'pattern') with capture groups returns group 1 -> avoid capture groups.
--   6. PL/pgSQL variable names must not clash with query column aliases.
--   7. float8 -> int cast overflows before greatest/least -> clamp in float8 first.
--   8. Evaluate function arguments eagerly into argv before inspecting values.
--   9. Text literals are ambiguous in to_jsonb('...') -> use '"..."'::jsonb.

-- toLocaleLowerCase("ru") without depending on the database collation.
create or replace function er_formula_lower(p text)
returns text language sql immutable as $$
  select lower(translate(p, 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
                           'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'))
$$;

create or replace function er_formula_trim(p text)
returns text language sql immutable as $$
  select btrim(p, E' \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
$$;

create or replace function er_formula_ws(p text)
returns text language sql immutable as $$
  select regexp_replace(p, '[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g')
$$;

create or replace function er_formula_upper(p text)
returns text language sql immutable as $$
  select upper(translate(p, 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя',
                           'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'))
$$;

-- JS Math.round (halves go toward +inf).
create or replace function er_formula_round_js(p float8)
returns float8 language sql immutable as $$
  select floor(p + 0.5)
$$;

-- JS toNumber() over a string: strip whitespace, first "," -> ".", JS Number().
create or replace function er_formula_to_number_text(p text)
returns float8 language plpgsql immutable as $$
declare
  c text := replace(er_formula_ws(p), ',', '.');
  sign float8 := 1;
  body text;
  base int;
  digit text;
  total numeric := 0;
  i int;
  n float8;
begin
  if c = '' then return 0; end if;
  if c ~* '^[+-]?inf(inity)?$' then
    return case when c like '-%' then '-Infinity'::float8 else 'Infinity'::float8 end;
  end if;
  if c ~ '^[+-]?(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+)$' then
    if c like '-%' then sign := -1; c := substr(c, 2); end if;
    c := er_formula_trim(c);
    base := case when c like '0x%' or c like '0X%' then 16
                 when c like '0o%' or c like '0O%' then 8 else 2 end;
    body := substr(c, 3);
    for i in 1..char_length(body) loop
      digit := substr(body, i, 1);
      total := total * base
        + case when digit ~ '[0-9]' then digit::numeric
               else ascii(upper(digit)) - 55 end;
    end loop;
    return sign * total::float8;
  end if;
  if c ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?$' then
    begin
      n := c::float8;
    exception when others then
      n := case when c like '-%' then '-Infinity'::float8 else 'Infinity'::float8 end;
    end;
    return n;
  end if;
  return 'NaN'::float8;
end $$;

-- Token stream: [{k: num|str|ref|id|op|eof, v: text}].
create or replace function er_formula_tokens(p_src text)
returns jsonb language plpgsql immutable as $$
declare
  src text := p_src;
  n int := char_length(src);
  i int := 1;
  ch text;
  rest text;
  m text;
  p int;
  buf text;
  out_arr jsonb := '[]';
begin
  while i <= n loop
    ch := substr(src, i, 1);
    if ch ~ '[ \t\n\r\f\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]' then
      i := i + 1; continue;
    end if;
    if substr(src, i, 2) = '{{' then
      rest := substr(src, i + 2);
      p := position('}}' in rest);
      if p = 0 then raise exception 'Не закрыта ссылка на поле'; end if;
      out_arr := out_arr || jsonb_build_object('k', 'ref', 'v', er_formula_trim(substr(rest, 1, p - 1)));
      i := i + 2 + p + 1;
      continue;
    end if;
    if ch ~ '^[0-9]$' then
      m := substring(substr(src, i) from '^[0-9]+(?:[.,][0-9]+)?');
      out_arr := out_arr || jsonb_build_object('k', 'num', 'v', (replace(m, ',', '.'))::float8);
      i := i + char_length(m);
      continue;
    end if;
    if ch = '"' then
      buf := '';
      i := i + 1;
      while i <= n and substr(src, i, 1) <> '"' loop
        if substr(src, i, 1) = '\' and i + 1 <= n then i := i + 1; end if;
        buf := buf || substr(src, i, 1);
        i := i + 1;
      end loop;
      if substr(src, i, 1) <> '"' then raise exception 'Не закрыта строка в кавычках'; end if;
      i := i + 1;
      out_arr := out_arr || jsonb_build_object('k', 'str', 'v', buf);
      continue;
    end if;
    if ch ~ '^[A-Za-zА-Яа-яЁё_]' then
      m := substring(substr(src, i) from '^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*');
      out_arr := out_arr || jsonb_build_object('k', 'id', 'v', er_formula_upper(m));
      i := i + char_length(m);
      continue;
    end if;
    if substr(src, i, 2) in ('>=', '<=', '!=', '<>') then
      out_arr := out_arr || jsonb_build_object('k', 'op', 'v',
        case substr(src, i, 2) when '<>' then '!=' else substr(src, i, 2) end);
      i := i + 2;
      continue;
    end if;
    if position(ch in '+-*/(),;=<>') > 0 then
      out_arr := out_arr || jsonb_build_object('k', 'op', 'v', case ch when ';' then ',' else ch end);
      i := i + 1;
      continue;
    end if;
    raise exception 'Неожиданный символ «%»', ch;
  end loop;
  return out_arr || jsonb_build_object('k', 'eof', 'v', '');
end $$;

-- Recursive-descent parse of p_tokens[p_pos ..] with operators of precedence >= p_min.
-- 1 OR · 2 AND · 3 comparison · 4 +- · 5 */ · unary/primary. Returns {node, pos}.
-- (INOUT parameters are not allowed with a non-record return type — hence jsonb in/out.)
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

-- Referenced field ids in first-occurrence order (left-to-right).
create or replace function er_formula_ast_refs(p_node jsonb)
returns jsonb language plpgsql immutable as $$
declare
  out_arr jsonb := '[]';
  arg jsonb;
begin
  if p_node is null then return out_arr; end if;
  case p_node ->> 'type'
    when 'ref' then return jsonb_build_array(p_node ->> 'fieldId');
    when 'unary' then return er_formula_ast_refs(p_node -> 'arg');
    when 'binary' then return er_formula_ast_refs(p_node -> 'left') || er_formula_ast_refs(p_node -> 'right');
    when 'call' then
      for arg in select jsonb_array_elements(coalesce(p_node -> 'args', '[]'::jsonb)) loop
        out_arr := out_arr || er_formula_ast_refs(arg);
      end loop;
      return out_arr;
    else return out_arr;
  end case;
end $$;

-- {ok:true, ast, refs:[...]} | {ok:false, error}
create or replace function er_formula_parse(p_expression text)
returns jsonb language plpgsql immutable as $$
declare
  tokens jsonb;
  parsed jsonb;
  ast jsonb;
  pos int;
  all_refs jsonb;
  refs text[] := array[]::text[];
  r text;
begin
  if coalesce(er_formula_trim(p_expression), '') = '' then
    return jsonb_build_object('ok', false, 'error', 'Формула пуста');
  end if;
  begin
    tokens := er_formula_tokens(p_expression);
    parsed := er_formula_parse_node(tokens, 0, 1);
    ast := parsed -> 'node';
    pos := (parsed ->> 'pos')::int;
    if tokens -> pos ->> 'k' <> 'eof' then
      return jsonb_build_object('ok', false, 'error', 'Лишние символы в конце формулы');
    end if;
    all_refs := er_formula_ast_refs(ast);
    for r in select jsonb_array_elements_text(all_refs) loop
      if not (r = any(refs)) then refs := refs || r; end if;
    end loop;
    return jsonb_build_object('ok', true, 'ast', ast, 'refs', to_jsonb(refs));
  exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm);
  end;
end $$;

-- ---- value helpers (values are jsonb scalars; SQL NULL and jsonb null both mean "empty") ----

-- Postgres has no isfinite(float8); NaN = NaN is true in float comparisons.
create or replace function er_formula_is_finite(p float8)
returns boolean language sql immutable as $$
  select p <> 'Infinity'::float8 and p <> '-Infinity'::float8 and p <> 'NaN'::float8
$$;

create or replace function er_formula_kind(p jsonb)
returns text language sql immutable as $$
  select case
    when p is null or jsonb_typeof(p) = 'null' then 'null'
    when jsonb_typeof(p) = 'number' then 'number'
    when jsonb_typeof(p) = 'string' then 'string'
    when jsonb_typeof(p) = 'boolean' then 'boolean'
    else 'other' end
$$;

create or replace function er_formula_to_number(p jsonb)
returns float8 language sql immutable as $$
  select case er_formula_kind(p)
    when 'null' then 0::float8
    when 'number' then (p #>> '{}')::float8
    when 'boolean' then case when p #>> '{}' = 'true' then 1::float8 else 0::float8 end
    else er_formula_to_number_text(p #>> '{}') end
$$;

create or replace function er_formula_truthy(p jsonb)
returns boolean language sql immutable as $$
  select case er_formula_kind(p)
    when 'null' then false
    when 'boolean' then p #>> '{}' = 'true'
    when 'number' then er_formula_to_number(p) <> 0 and er_formula_is_finite(er_formula_to_number(p))
    else length(er_formula_trim(p #>> '{}')) > 0 end
$$;

create or replace function er_formula_empty(p jsonb)
returns boolean language sql immutable as $$
  select case er_formula_kind(p)
    when 'null' then true
    when 'string' then coalesce(er_formula_trim(p #>> '{}'), '') = ''
    else false end
$$;

-- String(v) for the string-compare mode (matches JS Number.prototype.toString()).
create or replace function er_formula_text(p jsonb)
returns text language plpgsql immutable as $$
declare
  n float8;
  s text;
begin
  case er_formula_kind(p)
    when 'null' then return '';
    when 'boolean' then return p #>> '{}';
    when 'number' then
      n := (p #>> '{}')::float8;
      if n = 0 then return '0'; end if;
      if er_formula_is_finite(n) and abs(n) >= 1e-6 and abs(n) < 1e21 then
        s := (n::numeric)::text;
        if position('.' in s) > 0 then
          return rtrim(rtrim(s, '0'), '.');
        end if;
        return s;
      end if;
      return regexp_replace(n::text, 'e([+-])0+([0-9]+)$', 'e\1\2');
    else
      return p #>> '{}';
  end case;
end $$;

-- ---- dates ----

-- YYYY-MM-DD | YYYY-MM-DDTHH:mm | DD.MM.YYYY -> YYYY-MM-DD, else NULL.
create or replace function er_formula_extract_date(p text)
returns text language plpgsql immutable as $$
declare s text := er_formula_trim(p); m text;
begin
  if s is null then return null; end if;
  -- no capture groups here: substring(... from ...) returns the first group when groups exist
  m := substring(s from '^[0-9]{4}-[0-9]{2}-[0-9]{2}');
  if m is not null then return m; end if;
  if s ~ '^[0-9]{2}\.[0-9]{2}\.[0-9]{4}([ T].*)?$' then
    return substr(s, 7, 4) || '-' || substr(s, 4, 2) || '-' || substr(s, 1, 2);
  end if;
  return null;
end $$;

-- JS new Date(y, m-1, d): month/day overflow rolls over instead of failing.
create or replace function er_formula_to_date(p text)
returns date language plpgsql immutable as $$
declare
  y int; m int; d int;
begin
  if p is null or p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return null; end if;
  y := substr(p, 1, 4)::int; m := substr(p, 6, 2)::int; d := substr(p, 9, 2)::int;
  return make_date(y, 1, 1) + make_interval(months => m - 1) + make_interval(days => d - 1);
end $$;

-- JS Math.round(x) as an int day shift; NULL for ±Infinity / out-of-range
-- (the TS engine would loop forever on such input).
create or replace function er_formula_shift_int(p float8)
returns int language sql immutable as $$
  select case
    when p = 'NaN'::float8 then 0
    when not er_formula_is_finite(p) or abs(p) > 3650000 then null
    else er_formula_round_js(p)::int end
$$;

create or replace function er_formula_business_days_between(p_start date, p_end date)
returns int language sql immutable as $$
  select case when p_end < p_start then 0 else
    ((p_end - p_start) / 7) * 5 + (
      select count(*)::int from generate_series(0, (p_end - p_start) % 7) k
      where ((extract(isodow from p_start)::int - 1 + k) % 7) < 5)
  end
$$;

-- Shift by n business days (each step = next/prev Mon-Fri; 0 keeps the date).
create or replace function er_formula_add_business_days(p_start date, p_days int)
returns date language plpgsql immutable as $$
declare
  remaining int := abs(p_days);
  step int := case when p_days < 0 then -1 else 1 end;
  d date := p_start;
  whole_weeks int;
  k int;
begin
  if remaining = 0 then return p_start; end if;
  whole_weeks := remaining / 5;
  d := d + step * 7 * whole_weeks;
  remaining := remaining % 5;
  k := 0;
  while remaining > 0 and k < 14 loop
    d := d + step;
    if extract(isodow from d) <= 5 then remaining := remaining - 1; end if;
    k := k + 1;
  end loop;
  return d;
end $$;

create or replace function er_formula_finite(p float8)
returns jsonb language sql immutable as $$
  select case when er_formula_is_finite(p) then to_jsonb(p) else 'null'::jsonb end
$$;

create or replace function er_formula_norm(p jsonb)
returns jsonb language sql immutable as $$
  select case when p is null then 'null'::jsonb else p end
$$;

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
      end if;
      return 'null'::jsonb;
    else
      return 'null'::jsonb;
  end case;
end $$;

-- Public entry: evaluateFormula() — invalid formula or any failure -> null.
create or replace function er_formula_eval(p_expression text, p_values jsonb, p_today text)
returns jsonb language plpgsql immutable as $$
declare parsed jsonb;
begin
  parsed := er_formula_parse(p_expression);
  if (parsed ->> 'ok')::boolean is not true then return 'null'::jsonb; end if;
  return er_formula_eval_node(parsed -> 'ast', coalesce(p_values, '{}'::jsonb), p_today);
end $$;

-- Formula cell value for er_cell: er_formula_eval + roundComputed (Math.round(v * 1e8) / 1e8).
-- Non-number values (strings, booleans, null) are returned untouched.
create or replace function er_formula_cell_value(p_expression text, p_values jsonb, p_today text)
returns jsonb language plpgsql immutable as $$
declare
  v jsonb;
  n numeric;
begin
  v := er_formula_eval(p_expression, p_values, p_today);
  if er_formula_kind(v) <> 'number' then
    return v;
  end if;
  n := floor((v #>> '{}')::numeric * 100000000 + 0.5) / 100000000;
  return er_formula_finite(n::float8);
end $$;
