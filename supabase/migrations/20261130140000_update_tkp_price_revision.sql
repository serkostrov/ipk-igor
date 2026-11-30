-- Allow controlled update of the *latest* TKP price revision (before approval).
-- History rows stay append-only for clients; UPDATE only via this SECURITY DEFINER RPC.

CREATE OR REPLACE FUNCTION public.prevent_tkp_price_revisions_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Controlled overwrite of the latest revision (see update_tkp_price_revision).
  IF TG_OP = 'UPDATE'
     AND coalesce(current_setting('app.allow_tkp_revision_update', true), '') = '1'
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'История цен ТКП неизменяема';
END;
$$;

CREATE OR REPLACE FUNCTION public.update_tkp_price_revision(
  p_revision_id text,
  p_price_mode text,
  p_sale_coefficient numeric,
  p_manual_total_before_vat numeric,
  p_retro_amount numeric,
  p_calculation_snapshot jsonb,
  p_gip_calculation_snapshot jsonb DEFAULT NULL,
  p_created_by_name text DEFAULT NULL
)
RETURNS public.tkp_price_revisions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target public.tkp_price_revisions%ROWTYPE;
  max_revision integer;
  calc jsonb := p_calculation_snapshot;
  updated public.tkp_price_revisions%ROWTYPE;
  revision_uuid uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Необходима авторизация';
  END IF;

  IF p_revision_id IS NULL OR btrim(p_revision_id) = '' THEN
    RAISE EXCEPTION 'revision_id обязателен';
  END IF;

  BEGIN
    revision_uuid := btrim(p_revision_id)::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Некорректный идентификатор ревизии';
  END;

  IF p_price_mode NOT IN ('coefficient', 'manual') THEN
    RAISE EXCEPTION 'Некорректный режим цены';
  END IF;

  IF calc IS NULL OR jsonb_typeof(calc) <> 'object' THEN
    RAISE EXCEPTION 'calculation_snapshot обязателен';
  END IF;

  SELECT *
  INTO target
  FROM public.tkp_price_revisions
  WHERE id = revision_uuid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ревизия цены не найдена';
  END IF;

  SELECT COALESCE(MAX(revision_number), 0)
  INTO max_revision
  FROM public.tkp_price_revisions
  WHERE entity_id = target.entity_id
    AND record_id = target.record_id;

  IF target.revision_number <> max_revision THEN
    RAISE EXCEPTION 'Редактировать можно только последнюю ревизию цены';
  END IF;

  PERFORM set_config('app.allow_tkp_revision_update', '1', true);

  UPDATE public.tkp_price_revisions
  SET
    price_mode = p_price_mode,
    sale_coefficient =
      CASE WHEN p_price_mode = 'coefficient' THEN p_sale_coefficient ELSE NULL END,
    manual_total_before_vat =
      CASE WHEN p_price_mode = 'manual' THEN p_manual_total_before_vat ELSE NULL END,
    retro_amount = COALESCE(p_retro_amount, 0),
    cost_with_fixed = COALESCE((calc ->> 'costWithFixed')::numeric, 0),
    cost_with_coefficient = COALESCE((calc ->> 'costWithCoefficient')::numeric, 0),
    profit_tax_amount = COALESCE((calc ->> 'profitTaxAmount')::numeric, 0),
    contractor_work_total = COALESCE((calc ->> 'contractorWorkTotal')::numeric, 0),
    additional_work_total = COALESCE((calc ->> 'additionalWorkTotal')::numeric, 0),
    base_total_before_vat = COALESCE((calc ->> 'baseTotalBeforeVat')::numeric, 0),
    total_before_vat = COALESCE((calc ->> 'totalBeforeVat')::numeric, 0),
    vat_rate = COALESCE((calc ->> 'vatRate')::numeric, 22),
    vat_amount = COALESCE((calc ->> 'vatAmount')::numeric, 0),
    total_with_vat = COALESCE((calc ->> 'totalWithVat')::numeric, 0),
    net_profit = COALESCE((calc ->> 'netProfit')::numeric, 0),
    profitability_percent = COALESCE((calc ->> 'profitabilityPercent')::numeric, 0),
    calculation_snapshot = calc,
    gip_calculation_snapshot = p_gip_calculation_snapshot,
    created_by_name = COALESCE(
      NULLIF(btrim(COALESCE(p_created_by_name, '')), ''),
      created_by_name
    )
  WHERE id = target.id
  RETURNING * INTO updated;

  RETURN updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_tkp_price_revision(
  text, text, numeric, numeric, numeric, jsonb, jsonb, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_tkp_price_revision(
  text, text, numeric, numeric, numeric, jsonb, jsonb, text
) TO authenticated, service_role;

COMMENT ON FUNCTION public.update_tkp_price_revision IS
  'Overwrite the latest tkp_price_revisions row (before approval / new version).';

NOTIFY pgrst, 'reload schema';
