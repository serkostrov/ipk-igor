-- Права чтения кадровых таблиц и стартовые региональные праздники календаря.

grant select on public.payroll_children to authenticated;
grant select on public.payroll_schedules to authenticated;
grant select on public.payroll_attendance to authenticated;
grant select on public.payroll_attendance_corrections to authenticated;
grant select on public.payroll_absences to authenticated;
grant select on public.payroll_timesheets to authenticated;
grant select on public.payroll_accrual_runs to authenticated;
grant select on public.payroll_accruals to authenticated;
grant select on public.payroll_payouts to authenticated;
grant select on public.payroll_sfr_earnings to authenticated;
grant select on public.payroll_import_log to authenticated;

update public.app_documents
set value = coalesce(value, '{}'::jsonb) || jsonb_build_object(
  'regions',
  coalesce(value -> 'regions', '{}'::jsonb) || jsonb_build_object(
    'bashkortostan', jsonb_build_array(jsonb_build_object(
      'id', 'reg-bash-republic',
      'date', '2026-10-11',
      'endDate', '2026-10-11',
      'title', 'День Республики Башкортостан',
      'description', '',
      'kind', 'holiday'
    )),
    'tatarstan', jsonb_build_array(
      jsonb_build_object(
        'id', 'reg-tat-republic',
        'date', '2026-08-30',
        'endDate', '2026-08-30',
        'title', 'День Республики Татарстан',
        'description', '',
        'kind', 'holiday'
      ),
      jsonb_build_object(
        'id', 'reg-tat-constitution',
        'date', '2026-11-06',
        'endDate', '2026-11-06',
        'title', 'День Конституции Татарстана',
        'description', '',
        'kind', 'holiday'
      )
    ),
    'belgorod', jsonb_build_array(jsonb_build_object(
      'id', 'reg-bel-city',
      'date', '2026-08-05',
      'endDate', '2026-08-05',
      'title', 'День города Белгорода',
      'description', '',
      'kind', 'holiday'
    )),
    'stavropol', jsonb_build_array(jsonb_build_object(
      'id', 'reg-stav-region',
      'date', '2026-05-16',
      'endDate', '2026-05-16',
      'title', 'День Ставропольского края',
      'description', '',
      'kind', 'holiday'
    ))
  )
),
updated_at = now()
where key = 'work-calendar';
