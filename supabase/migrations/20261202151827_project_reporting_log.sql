-- Prepared migration; create the versioned migration from the deployment's actual
-- migration timestamp. No financial, risk-register, or other metadata is replaced.
create or replace function public.save_project_reporting_log(
 p_project_id uuid,
 p_operation text,
 p_frequency text,
 p_period_key text,
 p_entry jsonb,
 p_expected_log jsonb,
 p_expected_entry jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
 v_project public.projects%rowtype;
 v_week public.weekly_actuals%rowtype;
 v_exists boolean;
 v_log jsonb;
 v_next_log jsonb;
 v_months jsonb;
 v_current jsonb;
 v_expected jsonb;
 v_input jsonb;
 v_normalized jsonb;
 v_values jsonb[];
 v_value jsonb;
 v_field text;
 v_text text;
 v_number numeric;
 v_spend numeric;
 v_days_lost numeric;
 v_note text;
 v_days integer;
 v_week_no integer;
 v_start date;
 v_finish date;
 v_month date;
 v_count integer;
 v_index integer;
begin
 if auth.uid() is null or not coalesce(public.is_editor(), false) then
  raise exception using errcode='42501', message='Editor access is required to save the progress log.';
 end if;
 if p_operation is null or p_operation not in ('frequency','entry','remove')
    or p_frequency is null or p_frequency not in ('weekly','monthly') then
  raise exception using errcode='22023', message='Choose a valid progress-log operation and frequency.';
 end if;
 if p_operation='remove' and p_frequency<>'weekly' then
  raise exception using errcode='22023', message='Only a weekly entry can be removed.';
 end if;

 select * into v_project from public.projects where id=p_project_id for update;
 if not found then
  raise exception using errcode='P0002', message='The project was not found or is not available to you.';
 end if;
 if jsonb_typeof(v_project.meta)<>'object' then
  raise exception using errcode='22023', message='The project metadata is invalid. Reopen the project before saving.';
 end if;
 v_log:=coalesce(v_project.meta->'reportingLog','null'::jsonb);
 if jsonb_typeof(v_log) not in ('object','null') then
  raise exception using errcode='22023', message='The saved progress log is invalid. Reopen the project before saving.';
 end if;

 if p_operation='frequency' then
  -- Confirm a timed-out successful request without overwriting newer entries.
  if (case when v_log->>'frequency'='monthly' then 'monthly' else 'weekly' end)=p_frequency then
   return jsonb_build_object('meta',v_project.meta);
  end if;
  if v_log is distinct from coalesce(p_expected_log,'null'::jsonb) then
   raise exception using errcode='40001', message='The progress log changed. Reopen the project before changing its frequency.';
  end if;
  v_next_log:=(case when jsonb_typeof(v_log)='object' then v_log else '{}'::jsonb end)
    ||jsonb_build_object('version',1,'frequency',p_frequency);
  if not v_next_log ? 'months' then v_next_log:=v_next_log||'{"months":{}}'::jsonb; end if;
  update public.projects set meta=jsonb_set(meta,'{reportingLog}',v_next_log,true)
   where id=p_project_id returning meta into v_project.meta;
  get diagnostics v_count=row_count;
  if v_count<>1 then
   raise exception using errcode='42501', message='The reporting frequency save was not confirmed. Check your access and try again.';
  end if;
  return jsonb_build_object('meta',v_project.meta);
 end if;

 if (case when v_log->>'frequency'='monthly' then 'monthly' else 'weekly' end)<>p_frequency then
  raise exception using errcode='40001', message='The reporting frequency changed. Reopen the project before saving an entry.';
 end if;

 -- Removal can clean up a historical week after the schedule is shortened.
 -- New or edited entries must belong to the current schedule.
 if p_operation='remove' then
  if p_period_key is null or p_period_key !~ '^[1-9][0-9]{0,9}$' then
   raise exception using errcode='22023', message='Choose a valid weekly entry to remove.';
  end if;
  if p_period_key::numeric>2147483647 then
   raise exception using errcode='22023', message='Choose a valid weekly entry to remove.';
  end if;
  v_week_no:=p_period_key::integer;
 else
 -- Validate against the current schedule, not a client-provided period list.
 v_text:=btrim(v_project.sched->>'days');
 if v_text is null or v_text !~ '^[+]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$' then
  raise exception using errcode='22023', message='Set a valid planned duration before saving progress.';
 end if;
 begin v_number:=v_text::numeric;
 exception when numeric_value_out_of_range or invalid_text_representation then
  raise exception using errcode='22023', message='Set a valid planned duration before saving progress.';
 end;
 if v_number<1 or v_number>36600 or trunc(v_number)<>v_number then
  raise exception using errcode='22023', message='The planned duration must be a whole number from 1 to 36600 days.';
 end if;
 v_days:=v_number::integer;
 if p_frequency='weekly' then
  if p_period_key is null or p_period_key !~ '^[1-9][0-9]{0,4}$' then
   raise exception using errcode='22023', message='Choose a valid week in the project schedule.';
  end if;
  v_week_no:=p_period_key::integer;
  if v_week_no>(v_days+6)/7 then
   raise exception using errcode='22023', message='This week is outside the project schedule.';
  end if;
 else
  if p_period_key is null or p_period_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or coalesce(v_project.sched->>'startISO','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
   raise exception using errcode='22023', message='Set a valid start date and choose a calendar month in the schedule.';
  end if;
  begin
   v_start:=(v_project.sched->>'startISO')::date;
   v_month:=(p_period_key||'-01')::date;
  exception when datetime_field_overflow or invalid_datetime_format then
   raise exception using errcode='22023', message='Set a valid start date and choose a calendar month in the schedule.';
  end;
  if to_char(v_start,'YYYY-MM-DD')<>v_project.sched->>'startISO' then
   raise exception using errcode='22023', message='The project start date is invalid.';
  end if;
  v_finish:=v_start+v_days-1;
  if v_month>v_finish or (v_month+interval '1 month')::date<=v_start then
   raise exception using errcode='22023', message='This month is outside the project schedule.';
  end if;
 end if;
 end if;

 if p_operation='entry' then
  if p_entry is null or jsonb_typeof(p_entry)<>'object'
     or exists(select 1 from jsonb_object_keys(p_entry) k where k not in ('spend','daysLost','note')) then
   raise exception using errcode='22023', message='A progress entry may contain only spend, daysLost, and note.';
  end if;
  foreach v_field in array array['spend','daysLost'] loop
   v_value:=p_entry->v_field;
   v_text:=btrim(p_entry->>v_field);
   if v_value is null or v_value='null'::jsonb or v_text='' then
    if v_field='spend' or p_frequency='weekly' then
     raise exception using errcode='22023', message=case when v_field='spend'
      then 'Enter the period spending, including 0 when no money was spent.'
      else 'Enter the weekly days lost, including 0 when none were lost.' end;
    end if;
    v_days_lost:=null;
   else
    if jsonb_typeof(v_value) not in ('number','string')
       or v_text !~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$' then
     raise exception using errcode='22023', message='Spending and days lost must be finite, nonnegative numbers.';
    end if;
    begin v_number:=v_text::numeric;
    exception when numeric_value_out_of_range or invalid_text_representation then
     raise exception using errcode='22023', message='Spending and days lost must be finite, nonnegative numbers.';
    end;
    if v_number<0 or v_number>1.7976931348623157e308::numeric then
     raise exception using errcode='22023', message='Spending and days lost must be finite, nonnegative numbers.';
    end if;
    if v_field='spend' then v_spend:=v_number; else v_days_lost:=v_number; end if;
   end if;
  end loop;
  if p_entry ? 'note' and jsonb_typeof(p_entry->'note') not in ('string','null') then
   raise exception using errcode='22023', message='The progress note must be text.';
  end if;
  v_note:=coalesce(p_entry->>'note','');
  v_input:=jsonb_build_object('spend',v_spend,'daysLost',coalesce(to_jsonb(v_days_lost),'""'::jsonb),'note',v_note);
 end if;

 if p_frequency='weekly' then
  -- A project lock alone cannot serialize older clients writing this table.
  select * into v_week from public.weekly_actuals
   where project_id=p_project_id and week_no=v_week_no for update;
  v_exists:=found;
  v_current:=case when v_exists then jsonb_build_object('spend',v_week.spend,'daysLost',v_week.days_lost,'note',coalesce(v_week.note,'')) else 'null'::jsonb end;
  v_expected:=coalesce(p_expected_entry,'null'::jsonb);
 else
  v_months:=coalesce(v_log->'months','{}'::jsonb);
  if jsonb_typeof(v_months)<>'object' then
   raise exception using errcode='22023', message='The saved monthly entries are invalid. Reopen the project before saving.';
  end if;
  v_current:=coalesce(v_months->p_period_key,'null'::jsonb);
  v_expected:='null'::jsonb;
 end if;

 -- Canonicalize only entry fields for retries and expected weekly comparisons;
 -- numeric strings and numeric JSON mean the same thing. Invalid old data never
 -- becomes zero, and unrelated extension fields are retained in saved metadata.
 v_values:=array[v_current,v_expected];
 for v_index in 1..2 loop
  if jsonb_typeof(v_values[v_index])='object' then
   v_normalized:=jsonb_build_object('note',coalesce(v_values[v_index]->>'note',''));
   foreach v_field in array array['spend','daysLost'] loop
    v_value:=v_values[v_index]->v_field;
    v_text:=btrim(v_values[v_index]->>v_field);
    if v_value is null or v_value='null'::jsonb or v_text='' then
     v_value:='""'::jsonb;
    elsif jsonb_typeof(v_value) in ('number','string')
       and v_text ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$' then
     begin v_value:=to_jsonb(v_text::numeric);
     exception when numeric_value_out_of_range or invalid_text_representation then null;
     end;
    end if;
    v_normalized:=v_normalized||jsonb_build_object(v_field,v_value);
   end loop;
   v_values[v_index]:=v_normalized;
  end if;
 end loop;
 v_current:=v_values[1]; v_expected:=v_values[2];
 if p_operation='entry' and v_current=v_input then
  return jsonb_build_object('meta',v_project.meta,'entry',v_current);
 elsif p_operation='remove' and not v_exists then
  return jsonb_build_object('meta',v_project.meta,'entry',null);
 end if;
 if v_log is distinct from coalesce(p_expected_log,'null'::jsonb) then
  raise exception using errcode='40001', message='The progress log changed. Reopen the project before saving your entry.';
 end if;

 if p_frequency='monthly' then
  v_value:=case when jsonb_typeof(v_months->p_period_key)='object' then v_months->p_period_key else '{}'::jsonb end;
  v_months:=jsonb_set(v_months,array[p_period_key],v_value||v_input,true);
  v_next_log:=(case when jsonb_typeof(v_log)='object' then v_log else '{}'::jsonb end)
   ||jsonb_build_object('version',1,'frequency','monthly','months',v_months);
  update public.projects set meta=jsonb_set(meta,'{reportingLog}',v_next_log,true)
   where id=p_project_id returning meta into v_project.meta;
  get diagnostics v_count=row_count;
  if v_count<>1 then
   raise exception using errcode='42501', message='The monthly entry save was not confirmed. Check your access and try again.';
  end if;
  return jsonb_build_object('meta',v_project.meta,'entry',v_input);
 end if;

 if v_current is distinct from v_expected then
  raise exception using errcode='40001', message='This weekly entry changed. Reopen the project before saving it.';
 end if;
 if p_operation='remove' then
  delete from public.weekly_actuals where id=v_week.id;
  get diagnostics v_count=row_count;
  if v_count<>1 then
   raise exception using errcode='42501', message='The weekly entry removal was not confirmed. Check your access and try again.';
  end if;
  return jsonb_build_object('meta',v_project.meta,'entry',null);
 elsif v_exists then
  update public.weekly_actuals set spend=v_spend,days_lost=v_days_lost,note=v_note where id=v_week.id;
  get diagnostics v_count=row_count;
  if v_count<>1 then
   raise exception using errcode='42501', message='The weekly entry save was not confirmed. Check your access and try again.';
  end if;
 else
  insert into public.weekly_actuals(project_id,week_no,spend,days_lost,note)
   values(p_project_id,v_week_no,v_spend,v_days_lost,v_note)
   on conflict(project_id,week_no) do nothing;
  get diagnostics v_count=row_count;
  if v_count<>1 then
   raise exception using errcode='40001', message='This weekly entry was added by another save. Reopen the project before saving it.';
  end if;
 end if;
 return jsonb_build_object('meta',v_project.meta,'entry',v_input);
end;
$$;

revoke all on function public.save_project_reporting_log(uuid,text,text,text,jsonb,jsonb,jsonb) from public,anon;
grant execute on function public.save_project_reporting_log(uuid,text,text,text,jsonb,jsonb,jsonb) to authenticated;
comment on function public.save_project_reporting_log(uuid,text,text,text,jsonb,jsonb,jsonb) is
 'Saves one progress entry or reporting frequency with editor/RLS checks, row locks, conflict detection, and idempotent retries.';
