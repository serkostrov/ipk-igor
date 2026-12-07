-- Bind «Приемка этапа, дней» / «Тип приемки, дни» from payment details into
-- contract_payment_settings so postpay planned dates in the payments table
-- include acceptance (calendar / business days).

update public.app_documents
set
  value = jsonb_set(
    jsonb_set(
      jsonb_set(
        value,
        '{details,acceptance}',
        '"field-f8ed0539-c189-4bfe-9136-7c0d14af7cf5"'::jsonb,
        true
      ),
      '{details,acceptanceKind}',
      '"field-214e73ca-83dd-4dbe-b9b8-2f1d50dd74fa"'::jsonb,
      true
    ),
    '{details,businessAcceptance}',
    '"list-8134f0b9-9a31-4541-b647-b4121b14bad9"'::jsonb,
    true
  ),
  updated_at = now()
where key = 'contract_payment_settings';
