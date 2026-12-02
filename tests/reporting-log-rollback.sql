-- Run after installing the migration. All users and project records below are
-- synthetic and are rolled back; no existing project or account is modified.
begin;
do $$
declare p uuid:=gen_random_uuid(); editor_id uuid:=gen_random_uuid(); viewer_id uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email,raw_user_meta_data) values
  (editor_id,'reporting-editor-'||editor_id::text||'@example.invalid','{}'),
  (viewer_id,'reporting-viewer-'||viewer_id::text||'@example.invalid','{}');
 update public.profiles set role='editor' where id=editor_id;
 update public.profiles set role='viewer' where id=viewer_id;
 insert into public.projects(id,title,meta,sched,grant_info) values
  (p,'Reporting-log rollback fixture',
   '{"name":"Preserve me","riskRegister":{"version":1,"items":[{"title":"Keep risk"}]},"nested":{"custom":true}}',
   '{"startISO":"2028-01-29","days":40,"budget":1000}',
   '{"primeBudget":777,"custom":"Keep grant"}');
 perform set_config('jan.reporting.project',p::text,true);
 perform set_config('jan.reporting.editor',editor_id::text,true);
 perform set_config('jan.reporting.viewer',viewer_id::text,true);
 perform set_config('request.jwt.claim.sub',editor_id::text,true);
 perform set_config('request.jwt.claim.role','authenticated',true);
end $$;

set local role authenticated;
do $$
declare
 p uuid:=current_setting('jan.reporting.project')::uuid;
 result jsonb; log_before jsonb; jan_log jsonb; before_meta jsonb; before_grant jsonb;
 value jsonb; actual_entry jsonb; failed boolean;
begin
 if not public.is_editor() then raise exception 'Synthetic editor setup failed'; end if;
 select meta,grant_info into before_meta,before_grant from public.projects where id=p;
 -- Weekly defaults need no metadata rewrite; explicit zero is a real entry.
 result:=public.save_project_reporting_log(p,'frequency','weekly',null,null,null,null);
 if result->'meta' is distinct from before_meta then raise exception 'Default weekly mode rewrote metadata'; end if;
 result:=public.save_project_reporting_log(p,'entry','weekly','1','{"spend":"0","daysLost":"0","note":"Start"}',null,null);
 if result->'entry' is distinct from '{"spend":0,"daysLost":0,"note":"Start"}'::jsonb then raise exception 'Weekly zero or normalization failed'; end if;
 if result->'meta' is distinct from before_meta then raise exception 'Weekly entry rewrote metadata'; end if;
 -- Same successful write is safe to retry even with a now-stale expected log.
 result:=public.save_project_reporting_log(p,'entry','weekly','1','{"spend":0,"daysLost":0,"note":"Start"}','{"outdated":true}',null);
 if result->'meta' is distinct from before_meta then raise exception 'Retry returned stale metadata'; end if;
 -- Numeric strings in the old UI snapshot compare equal to database numbers.
 result:=public.save_project_reporting_log(p,'entry','weekly','1','{"spend":80,"daysLost":1,"note":"Updated"}',null,'{"spend":"0.00","daysLost":"0","note":"Start"}');
 begin
  perform public.save_project_reporting_log(p,'entry','weekly','1','{"spend":90,"daysLost":0}',null,'{"spend":0,"daysLost":0,"note":"Start"}');
  raise exception 'Stale weekly save was accepted';
 exception when serialization_failure then null; end;
 begin
  perform public.save_project_reporting_log(p,'entry','weekly','1','{"spend":90,"daysLost":0}',null,null);
  raise exception 'Expected-absent weekly save overwrote a row';
 exception when serialization_failure then null; end;
 begin
  perform public.save_project_reporting_log(p,'remove','weekly','1',null,null,'{"spend":0,"daysLost":0,"note":"Start"}');
  raise exception 'Stale weekly removal was accepted';
 exception when serialization_failure then null; end;
 actual_entry:='{"spend":80,"daysLost":1,"note":"Updated"}';
 result:=public.save_project_reporting_log(p,'remove','weekly','1',null,null,actual_entry);
 if result->'entry'<>'null'::jsonb or exists(select 1 from public.weekly_actuals where project_id=p and week_no=1) then raise exception 'Weekly removal failed'; end if;
 result:=public.save_project_reporting_log(p,'remove','weekly','1',null,'{"outdated":true}',actual_entry);
 if result->'entry'<>'null'::jsonb then raise exception 'Removal retry failed'; end if;
 -- Explicit amount and weekly delay are required; invalid values cannot become 0.
 foreach value in array array[
  '{"spend":"","daysLost":0}'::jsonb,'{"spend":null,"daysLost":0}'::jsonb,
  '{"spend":-1,"daysLost":0}'::jsonb,'{"spend":"NaN","daysLost":0}'::jsonb,
  '{"spend":"1e999","daysLost":0}'::jsonb,'{"spend":true,"daysLost":0}'::jsonb,
  '{"spend":1,"daysLost":""}'::jsonb,'{"spend":1,"daysLost":-1}'::jsonb,
  '{"spend":1,"daysLost":0,"other":"blocked"}'::jsonb,'{"spend":1,"daysLost":0,"note":{}}'::jsonb
 ] loop
  failed:=false;
  begin perform public.save_project_reporting_log(p,'entry','weekly','2',value,null,null);
  exception when invalid_parameter_value then failed:=true; end;
  if not failed then raise exception 'Invalid weekly entry accepted: %',value; end if;
 end loop;
 begin
  perform public.save_project_reporting_log(p,'entry','weekly','7','{"spend":1,"daysLost":0}',null,null);
  raise exception 'Out-of-schedule week accepted';
 exception when invalid_parameter_value then null; end;
 -- A final partial week is valid and its entry survives mode changes.
 result:=public.save_project_reporting_log(p,'entry','weekly','6','{"spend":60,"daysLost":0,"note":"Keep weekly"}',null,null);
 result:=public.save_project_reporting_log(p,'frequency','monthly',null,null,null,null);
 log_before:=result->'meta'->'reportingLog';
 begin
  perform public.save_project_reporting_log(p,'entry','weekly','2','{"spend":1,"daysLost":0}',null,null);
  raise exception 'Inactive weekly mode accepted an entry';
 exception when serialization_failure then null; end;
 begin
  perform public.save_project_reporting_log(p,'remove','weekly','6',null,log_before,'{"spend":60,"daysLost":0,"note":"Keep weekly"}');
  raise exception 'Inactive weekly mode accepted a removal';
 exception when serialization_failure then null; end;
 begin
  perform public.save_project_reporting_log(p,'remove','monthly','2028-01',null,log_before,null);
  raise exception 'Monthly removal accepted';
 exception when invalid_parameter_value then null; end;
 -- Calendar months include clipped January, leap February and clipped March.
 result:=public.save_project_reporting_log(p,'entry','monthly','2028-01','{"spend":"100.00","daysLost":"","note":"One whole month"}',log_before,null);
 jan_log:=result->'meta'->'reportingLog';
 if result->'entry'->'daysLost'<>'""'::jsonb then raise exception 'Blank monthly delay became zero'; end if;
 result:=public.save_project_reporting_log(p,'entry','monthly','2028-02','{"spend":200,"daysLost":2,"note":"Leap month"}',jan_log,null);
 -- A prior successful January request confirms itself without erasing February.
 result:=public.save_project_reporting_log(p,'entry','monthly','2028-01','{"spend":100,"daysLost":"","note":"One whole month"}',log_before,null);
 if result->'meta'->'reportingLog'->'months'->'2028-02'->>'spend'<>'200' then raise exception 'Retry lost or returned stale February entry'; end if;
 begin
  perform public.save_project_reporting_log(p,'entry','monthly','2028-01','{"spend":999}',log_before,null);
  raise exception 'Stale monthly overwrite accepted';
 exception when serialization_failure then null; end;
 log_before:=result->'meta'->'reportingLog';
 result:=public.save_project_reporting_log(p,'entry','monthly','2028-03','{"spend":0}',log_before,null);
 log_before:=result->'meta'->'reportingLog';
 begin
  perform public.save_project_reporting_log(p,'entry','monthly','2028-04','{"spend":1}',log_before,null);
  raise exception 'Out-of-schedule calendar month accepted';
 exception when invalid_parameter_value then null; end;
 begin
  perform public.save_project_reporting_log(p,'entry','monthly','2028-02','{"spend":""}',log_before,null);
  raise exception 'Blank monthly spending accepted';
 exception when invalid_parameter_value then null; end;
 result:=public.save_project_reporting_log(p,'frequency','weekly',null,null,log_before,null);
 if result->'meta'->'reportingLog'->'months' is distinct from log_before->'months' then raise exception 'Frequency change lost monthly entries'; end if;
 if (select spend from public.weekly_actuals where project_id=p and week_no=6)<>60 then raise exception 'Monthly save changed weekly spending'; end if;
 if (result->'meta')-'reportingLog' is distinct from before_meta then raise exception 'Unrelated metadata changed'; end if;
 if (select grant_info from public.projects where id=p) is distinct from before_grant then raise exception 'Grant data changed'; end if;
 if exists(select 1 from public.pay_apps where project_id=p) then raise exception 'Reporting created a pay application'; end if;
 perform set_config('jan.reporting.final_log',(result->'meta'->'reportingLog')::text,true);
end $$;
reset role;

-- Extension fields remain intact while the three known monthly fields change.
update public.projects set meta=jsonb_set(meta,'{reportingLog,months,2028-01,audit}', '"keep"'::jsonb,true)
 where id=current_setting('jan.reporting.project')::uuid;
set local role authenticated;
do $$
declare p uuid:=current_setting('jan.reporting.project')::uuid; result jsonb; existing_log jsonb;
begin
 select meta->'reportingLog' into existing_log from public.projects where id=p;
 result:=public.save_project_reporting_log(p,'frequency','monthly',null,null,existing_log,null);
 result:=public.save_project_reporting_log(p,'entry','monthly','2028-01','{"spend":110,"daysLost":0}',result->'meta'->'reportingLog',null);
 if result->'meta'->'reportingLog'->'months'->'2028-01'->>'audit'<>'keep' then raise exception 'Monthly extension field was erased'; end if;
end $$;
reset role;

-- Valid duration-only legacy schedules support weekly entries but not months.
update public.projects set sched='{"days":8}' where id=current_setting('jan.reporting.project')::uuid;
set local role authenticated;
do $$
declare p uuid:=current_setting('jan.reporting.project')::uuid; result jsonb; existing_log jsonb;
begin
 select meta->'reportingLog' into existing_log from public.projects where id=p;
 begin
  perform public.save_project_reporting_log(p,'entry','monthly','2028-01','{"spend":1}',existing_log,null);
  raise exception 'Monthly save accepted a missing start date';
 exception when invalid_parameter_value then null; end;
 result:=public.save_project_reporting_log(p,'frequency','weekly',null,null,existing_log,null);
 perform public.save_project_reporting_log(p,'entry','weekly','2','{"spend":1,"daysLost":0}',result->'meta'->'reportingLog',null);
 result:=public.save_project_reporting_log(p,'remove','weekly','6',null,result->'meta'->'reportingLog','{"spend":60,"daysLost":0,"note":"Keep weekly"}');
 if exists(select 1 from public.weekly_actuals where project_id=p and week_no=6) then raise exception 'A historical out-of-schedule week could not be removed'; end if;
end $$;
reset role;
update public.projects set sched='{"days":0}' where id=current_setting('jan.reporting.project')::uuid;
set local role authenticated;
do $$
declare p uuid:=current_setting('jan.reporting.project')::uuid; existing_log jsonb;
begin
 select meta->'reportingLog' into existing_log from public.projects where id=p;
 begin
  perform public.save_project_reporting_log(p,'entry','weekly','1','{"spend":1,"daysLost":0}',existing_log,null);
  raise exception 'Invalid duration accepted';
 exception when invalid_parameter_value then null; end;
end $$;
reset role;

-- Authenticated viewers cannot call through the function's editor/RLS guard.
select set_config('request.jwt.claim.sub',current_setting('jan.reporting.viewer'),true);
set local role authenticated;
do $$
begin
 begin
  perform public.save_project_reporting_log(current_setting('jan.reporting.project')::uuid,'frequency','monthly',null,null,null,null);
  raise exception 'Viewer save accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
select set_config('request.jwt.claim.sub','',true);
set local role authenticated;
do $$ begin
 begin
  perform public.save_project_reporting_log(current_setting('jan.reporting.project')::uuid,'frequency','monthly',null,null,null,null);
  raise exception 'Missing identity accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
 if has_function_privilege(current_user,'public.save_project_reporting_log(uuid,text,text,text,jsonb,jsonb,jsonb)','EXECUTE') then raise exception 'Anonymous RPC execution granted'; end if;
end $$;
reset role;
do $$ begin
 if (select prosecdef from pg_proc where oid='public.save_project_reporting_log(uuid,text,text,text,jsonb,jsonb,jsonb)'::regprocedure) then raise exception 'RPC bypasses caller RLS'; end if;
end $$;
select 'PASS: weekly/monthly saves, zeros and blanks, schedule membership, mode preservation, stale-write rejection, retry safety, removal, editor/viewer/anonymous access; synthetic fixtures rolled back' as verification;
rollback;
