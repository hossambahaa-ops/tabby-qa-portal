# CC Calls — daily refresh runbook

Feeds the Pulse page `/cc-calls` (src/pages/CcCallsPage.jsx). Pulse cannot
reach BigQuery, so a scheduled Claude routine runs these steps with the
Google Sheets, Metabase (database_id 1 = tabby-dp) and Supabase connectors.

Tables (all in Supabase `public`): `cc_distribution`, `cc_agents`,
`cc_agent_weeks`, `cc_calls`, `cc_specialist_hours`. Rules are documented in src/api/ccCalls.js.

**Never** read the `RAW IMPORT` tab of the FL distro sheet — it holds IBANs,
national IDs and phone numbers. Only the tabs named below.

Payloads go from BigQuery into Supabase as one compact string per step — that
is why each BigQuery query below ends in a `string_agg`. Values contain no `'`,
so they paste into a `$PAYLOAD$...$PAYLOAD$` literal safely.

`MONTH` below = first day of the current month (e.g. `2026-12-01`). On days
1–3 of a month, also run steps 4–5 for the PREVIOUS month, so late calls and
the last week's logins land in the month they belong to.

---

## 1. Specialist ↔ TL (`cc_distribution`)

Sheet `1nlJdSk4Janl5w6o7xoghPCxniBxIs4hiE0RJ2LLWS5o` ("CC Specialists
Distribution & Capacity"), tabs `KSA Distribution – New` and
`EGY Distribution – New`, range `A12:F80`. Columns: Group #, CC Specialist
(email), Specialist role, TL name, TL email, LOB.

Keep only rows with **LOB = `FL`** and both emails present. Upsert:

```sql
insert into public.cc_distribution (tl_email, specialist_email, specialist_role, tl_name, country)
values ('<tl_email>','<specialist_email>','<role>','<tl name>','KSA'|'EGY'), ...
on conflict (tl_email) do update set specialist_email = excluded.specialist_email,
  specialist_role = excluded.specialist_role, tl_name = excluded.tl_name,
  country = excluded.country, synced_at = now();
delete from public.cc_distribution where synced_at < now() - interval '1 hour';
```

Never set or reset the `excluded` column — it marks TLs taken off a
specialist's list in Pulse (e.g. faris.alfahad off hossam.bahaa) and must
survive the refresh.

If either tab returns zero FL rows, STOP — do not run the delete.

## 2. KSA agents (`cc_agents`, source `distro_sheet`)

Sheet `1gC-CrpJbasoCgCbB2vsFTuVoqpeIiqqnl4u6EZ5P17U` ("FL Updated Distro"),
tab `All FL KSA`, range `A2:B1000`. Column A = agent email, B = direct TL.
Skip blank rows. Upsert with `country='KSA', source='distro_sheet'`, same
`on conflict (agent_email) do update … synced_at = now()` pattern, then:

```sql
delete from public.cc_agents where source = 'distro_sheet' and synced_at < now() - interval '1 hour';
```

If the tab returns fewer than 100 agents, STOP — do not run the delete.

## 3. Egypt agents (`cc_agents`, source `crm`)

Egypt agent→TL comes from the **CRM**, which is accurate for Egypt (Hossam,
2026-12-16). There is no Egypt agent sheet — the "Operations – EGY only" tab
of the FL distro is actually KSA agents, so never use it. The CRM table keeps
leavers under their old TL, so an agent only counts if they logged in at least
once in the last 30 days. Do NOT use `dm_agents_list` to judge who is active:
it is an HR sheet import and marked two working agents as gone.

Get the EGY FL TL list first:

```sql
select string_agg(quote_literal(split_part(tl_email,'@',1)), ',') from cc_distribution where country = 'EGY';
```

BigQuery (Metabase db 1), with `<EGY_TLS>` = that list:

```sql
with crm as (
  select lower(trim(agent_email)) agent, lower(latest_team_lead_email) tl
  from `tabby-dp.customer_happiness_datamarts.helpdesk_latest_agent_team_lead_om`
  where split(lower(latest_team_lead_email),'@')[offset(0)] in (<EGY_TLS>)
), logins as (
  select split(lower(email),'@')[offset(0)] loc
  from `tabby-dp.customer_happiness_datamarts.agent_shifts_agg`
  where fact_start_time is not null and date(plan_shift_start) >= date_sub(current_date(), interval 30 day)
  group by 1
), active as (
  select c.agent, c.tl,
         row_number() over (partition by split(c.agent,'@')[offset(0)] order by if(c.agent like '%@tabby.ai', 0, 1)) rk
  from crm c join logins l on l.loc = split(c.agent,'@')[offset(0)]
)
select count(*) n, string_agg(concat(agent, ':', tl), ';' order by tl, agent) vals from active where rk = 1
```

(The `rk` dedupe drops stray `@tabby.sa` copies of `@tabby.ai` agents — two
rows with the same local part would double-count calls.)

Supabase:

```sql
insert into public.cc_agents (agent_email, tl_email, country, source)
select split_part(x,':',1), split_part(x,':',2), 'EGY', 'crm'
from unnest(string_to_array($PAYLOAD$<vals>$PAYLOAD$, ';')) x
on conflict (agent_email) do update set tl_email = excluded.tl_email, country = excluded.country,
  source = excluded.source, synced_at = now();
delete from public.cc_agents where country = 'EGY' and synced_at < now() - interval '1 hour';
```

If n < 100, STOP — do not run the delete.

## 4. Weeks worked (`cc_agent_weeks`)

Agent list from Supabase:

```sql
select string_agg(quote_literal(agent_email), ',') from cc_agents;
```

BigQuery, with `<AGENTS>` = that list and `<MONTH>` the month start:

```sql
with agents as (select a agent_email from unnest([<AGENTS>]) a),
bounds as (select date '<MONTH>' m0, last_day(date '<MONTH>') m1, date_trunc(date '<MONTH>', isoweek) w0),
horizon as (select max(date(plan_shift_start)) h from `tabby-dp.customer_happiness_datamarts.agent_shifts_agg`
            where fact_start_time is not null and date(plan_shift_start) <= current_date()),
weeks as (select w, row_number() over (order by w) i from bounds, unnest(generate_date_array(w0, m1, interval 7 day)) w),
worked as (
  select split(lower(s.email),'@')[offset(0)] loc, date(s.plan_shift_start) d
  from `tabby-dp.customer_happiness_datamarts.agent_shifts_agg` s, bounds b
  where date(s.plan_shift_start) between b.m0 and b.m1 and s.fact_start_time is not null
  group by 1,2),
grid as (
  select a.agent_email, w.i, count(k.d) n
  from agents a cross join weeks w cross join bounds b
  left join worked k on k.loc = split(a.agent_email,'@')[offset(0)]
       and k.d between greatest(w.w, b.m0) and least(date_add(w.w, interval 6 day), b.m1)
  group by 1,2),
per as (select agent_email, array_to_string(array_agg(cast(n as string) order by i), ',') arr from grid group by 1)
select count(*) agents, (select h from horizon) horizon,
  string_agg(concat(agent_email, ':', arr), ';' order by agent_email) vals
from per
```

A "worked" day = the agent actually logged in (`fact_start_time` not null).
Leave, absence and no-show days carry a WFM row but no login — on purpose.

Supabase, with `<HORIZON>` = the returned horizon date:

```sql
insert into public.cc_agent_weeks (agent_email, month, worked_days, horizon)
select split_part(x,':',1), date '<MONTH>', string_to_array(split_part(x,':',2), ',')::int[], date '<HORIZON>'
from unnest(string_to_array($PAYLOAD$<vals>$PAYLOAD$, ';')) x
on conflict (agent_email, month) do update set worked_days = excluded.worked_days,
  horizon = excluded.horizon, synced_at = now();
```

## 5. Calls (`cc_calls`)

Done = EVERY phone call a specialist evaluated, on any agent (no per-agent
coverage — the distribution changes daily). A call counts in the month of
its COMPLETED date (`date_completed_at`), never `qa_task_updated_at` — the
updated date also picks up open tasks and old calls edited later. Only
`stage = 'completed'`: a blank completed date is always archived/new, and a
few `new` tasks carry a completed date with score 0 while still in progress.
A task that later leaves `completed` is removed by the cleanup below. Specialist list from Supabase:

```sql
select string_agg(distinct quote_literal(split_part(specialist_email,'@',1)), ',') from cc_distribution;
```

BigQuery, with `<SPECS>` = that list. Window: the last 4 days (`<FROM>` =
today − 3, `<TO>` = today), or the whole previous month on days 1–3:

```sql
select count(*) n, string_agg(concat(ticket_id,'|',lower(trim(agent_email)),'|',
  split(lower(evaluator_email),'@')[offset(0)],'|',cast(date_completed_at as string),'|',
  coalesce(monitoring_source_adjusted,''),'|',coalesce(cast(round(general_evaluation_score) as string),'')), ';') vals
from (
  select ticket_id, any_value(agent_email) agent_email, evaluator_email, min(date_completed_at) date_completed_at,
         any_value(monitoring_source_adjusted) monitoring_source_adjusted, avg(general_evaluation_score) general_evaluation_score
  from `tabby-dp.customer_happiness_quality_datamarts.qa_crm_qa_tasks`
  where channel = 'phone' and ticket_id is not null and stage = 'completed'
    and date_completed_at between '<FROM>' and '<TO>'
    and split(lower(evaluator_email),'@')[offset(0)] in (<SPECS>)
  group by ticket_id, evaluator_email)
```

Supabase:

```sql
with parsed as (
  select f[1] ticket_id, f[2] agent_email, f[3] eval_loc, f[4]::date completed_on,
         nullif(f[5],'') src, nullif(f[6],'')::numeric score
  from (select string_to_array(x,'|') f from unnest(string_to_array($PAYLOAD$<vals>$PAYLOAD$, ';')) x) r
), spec as (select distinct specialist_email, split_part(specialist_email,'@',1) loc from cc_distribution)
insert into public.cc_calls (ticket_id, agent_email, evaluator_email, completed_on, monitoring_source, score)
select p.ticket_id, p.agent_email, coalesce(s.specialist_email, p.eval_loc), p.completed_on, p.src, p.score
from parsed p left join spec s on s.loc = p.eval_loc
on conflict (ticket_id, evaluator_email) do update set agent_email = excluded.agent_email,
  completed_on = excluded.completed_on, monitoring_source = excluded.monitoring_source,
  score = excluded.score, synced_at = now();
```

Cleanup — drop calls in the window that are no longer completed. Run the
BigQuery query again without the stage filter, selecting only the
`ticket_id|evaluator` pairs where `stage != 'completed'`, and delete those
pairs from `cc_calls`.

## 5b. Specialist working hours (`cc_specialist_hours`)

Pro-rates each specialist's target. Source: the Calabrio plan,
`customer_happiness_datamarts.calabrio_helpdesk_status` — one row per planned
activity block. (`agent_shifts_agg.abs_training_h` is NOT usable: it reads 0
on days labelled Training.) Calabrio has no future schedule, so this is
month-to-date.

- working_h = per day, "Floor support" hours minus `max(0, 1 − Break/Lunch
  hours planned that day)` — a 1-hour daily break. Training, Meeting,
  Coaching, Written_Ar (chat shifts), leave and technical issues are not
  working time.
- reference_h = round(days elapsed × 5/7) × 8 — a full-time month so far.

BigQuery, with `<SPECS>` as in step 5 and `<MONTH>` the month start:

```sql
with s as (
  select split(lower(email),'@')[offset(0)] who, date(plan_shift_start) d, calabrio_status st,
         timestamp_diff(end_time_dubai, start_time_dubai, minute)/60.0 h
  from `tabby-dp.customer_happiness_datamarts.calabrio_helpdesk_status`
  where split(lower(email),'@')[offset(0)] in (<SPECS>)
    and date(plan_shift_start) between '<MONTH>' and least(current_date(), last_day(date '<MONTH>'))
), day as (
  select who, d, sum(if(st='Floor support',h,0)) floor_h, sum(if(st in ('Break','Lunch'),h,0)) brk_h from s group by 1,2
), act as (
  select who, string_agg(concat(st, '=', cast(round(hh,2) as string)), ',' order by st) acts
  from (select who, st, sum(h) hh from s group by 1,2) group by 1
), per as (
  select who, sum(greatest(floor_h - greatest(0, 1 - brk_h), 0)) sum_w, count(*) days from day group by 1
), hz as (select max(d) h from s)
select (select h from hz) horizon,
  round((date_diff((select h from hz), date '<MONTH>', day) + 1) * 5 / 7) * 8 reference_h,
  (select string_agg(concat(per.who, ':', cast(round(sum_w,2) as string), ':', cast(days as string), ':', act.acts), ';')
     from per join act using (who)) vals
```

Supabase, with `<HORIZON>` and `<REF>` from the result:

```sql
with raw as (select string_to_array(x, ':') f from unnest(string_to_array($PAYLOAD$<vals>$PAYLOAD$, ';')) x),
spec as (select distinct specialist_email, split_part(specialist_email,'@',1) loc from cc_distribution)
insert into public.cc_specialist_hours (specialist_email, month, working_h, reference_h, scheduled_days, activity_h, horizon)
select s.specialist_email, date '<MONTH>', f[2]::numeric, <REF>, f[3]::int,
       (select jsonb_object_agg(split_part(a,'=',1), split_part(a,'=',2)::numeric) from unnest(string_to_array(f[4], ',')) a),
       date '<HORIZON>'
from raw join spec s on s.loc = f[1]
on conflict (specialist_email, month) do update set working_h = excluded.working_h, reference_h = excluded.reference_h,
  scheduled_days = excluded.scheduled_days, activity_h = excluded.activity_h, horizon = excluded.horizon, synced_at = now();
```

On days 1–3 of a month, run it for the previous month too (with that month's
last day as the end date).

## 6. Report

One line: rows upserted per table, the WFM horizon date, and anything that
made a step STOP.
