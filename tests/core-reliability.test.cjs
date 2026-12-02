const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {test}=require('node:test');
const html=fs.readFileSync(require('node:path').join(__dirname,'..','JAN_CPT.html'),'utf8');
const cloud=html.slice(html.indexOf('window.JMAA_CLOUD = {'),html.indexOf('// ---------------------------------------------------------------------------\n//  SIGN IN'));
function cloudEnv(failTable,failAction,options={}){
 const clone=value=>JSON.parse(JSON.stringify(value));
 const calls=[],records={projects:[{id:'p',meta:{title:'Project'},updated_at:'revision-1',grant_info:{docs:{}},sched:{startISO:'2026-12-01',days:31}}],weekly_actuals:[],pay_apps:[],...clone(options.records||{})};
 let revision=1;
 const state={before:null,lostResponse:false};
 const matches=(row,filters)=>filters.every(([kind,key,value])=>kind==='not'?!value.slice(1,-1).split(',').includes(String(row[key])):row[key]===value);
 const sb={from(table){let action='select',payload,single=false;const filters=[];const q={
  select(){return q;},single(){single=true;return q;},eq(key,value){filters.push(['eq',key,value]);return q;},not(key,op,value){filters.push(['not',key,value]);return q;},
  update(value){action='update';payload=value;return q;},upsert(value){action='upsert';payload=value;return q;},delete(){action='delete';return q;},
  then(resolve,reject){const call={table,action,filters:clone(filters),payload:payload===undefined?undefined:clone(payload)};calls.push(call);state.before?.(call,records);
   let data,error=table===failTable&&action===failAction?{message:'Network unavailable'}:null;
   if(!error){
    const affected=records[table].filter(row=>matches(row,filters));
    if(action==='select')data=single?affected[0]||null:affected;
    else if(action==='update'){for(const row of affected)Object.assign(row,clone(payload),table==='projects'?{updated_at:'revision-'+(++revision)}:{});data=single?affected[0]||null:affected;}
    else if(action==='upsert'){for(const row of payload){const existing=records[table].find(item=>item.project_id===row.project_id&&item.number===row.number);if(existing)Object.assign(existing,clone(row));else records[table].push(clone(row));}data=[];}
    else if(action==='delete'){records[table]=records[table].filter(row=>!matches(row,filters));data=single?affected[0]||null:affected;}
   }
   return Promise.resolve({data:data===undefined?null:clone(data),error}).then(resolve,reject);
  }};return q;},
  async rpc(name,args){const call={table:'weekly_actuals',action:args.p_operation==='remove'?'delete':'rpc',name,args:clone(args)};calls.push(call);state.before?.(call,records);
   if(call.table===failTable&&call.action===failAction)return{error:{message:'Network unavailable'}};
   const project=records.projects.find(row=>row.id===args.p_project_id),row=records.weekly_actuals.find(row=>row.project_id===args.p_project_id&&String(row.week_no)===args.p_period_key);
   const current=row?{spend:row.spend,daysLost:row.days_lost,note:row.note||''}:null;
   if(project.meta.reportingLog?.frequency==='monthly'||JSON.stringify(project.meta.reportingLog??null)!==JSON.stringify(args.p_expected_log))return{error:{message:'Reporting frequency changed'}};
   const desired=args.p_operation==='remove'?null:args.p_entry;
   if(JSON.stringify(current)!==JSON.stringify(desired)){
    if(JSON.stringify(current)!==JSON.stringify(args.p_expected_entry))return{error:{message:'Another editor changed the week'}};
    if(desired){const saved={project_id:args.p_project_id,week_no:Number(args.p_period_key),spend:desired.spend,days_lost:desired.daysLost,note:desired.note};if(row)Object.assign(row,saved);else records.weekly_actuals.push({...saved,id:'week-'+args.p_period_key});}
    else records.weekly_actuals=records.weekly_actuals.filter(item=>item!==row);
   }
   if(state.lostResponse){state.lostResponse=false;return{error:{message:'Network response lost'}};}
   // JSONB response key order differs from the caller's object construction.
   return{data:clone({meta:project.meta,entry:desired?{note:desired.note,daysLost:desired.daysLost,spend:desired.spend}:null})};
  }};
 const c={window:{},sb,requestWithTimeout:async p=>p,console};vm.createContext(c);vm.runInContext(cloud,c);
 return{c,calls,records,state};
}
test('project loading rejects failed financial queries rather than returning an empty snapshot',async()=>{
 for(const table of ['projects','weekly_actuals','pay_apps']){
  const {c}=cloudEnv(table,'select');await assert.rejects(c.loadProject('p'),/Network unavailable/);
 }
 const {c}=cloudEnv();const p=await c.loadProject('p');assert.equal(p.meta.title,'Project');assert.equal(p.payApps.length,0);
});
test('save reports failed removals and stops later financial writes',async()=>{
 for(const table of ['weekly_actuals','pay_apps']){
  const {c,calls}=cloudEnv(table,'delete',{records:{weekly_actuals:[{id:'w1',project_id:'p',week_no:1,spend:10,days_lost:0,note:''}]}});
  await c.loadProject('p');calls.length=0;
  const result=await c.window.JMAA_CLOUD.saveProject('p',{actuals:{},grant:{},payApps:[],sched:{},meta:{title:'Project'}});
  assert.equal(result.ok,false);assert.match(result.error,/Network unavailable/);
  if(table==='weekly_actuals')assert.equal(calls.some(x=>x.table==='pay_apps'),false);
 }
});
test('no financial rows are removed when a replacement pay application fails',async()=>{
 const {c,calls}=cloudEnv('pay_apps','upsert');
 await c.loadProject('p');calls.length=0;
 const result=await c.window.JMAA_CLOUD.saveProject('p',{actuals:{},grant:{},payApps:[{number:1}],sched:{},meta:{title:'Project'}});
 assert.equal(result.ok,false);assert.equal(calls.some(x=>x.action==='delete'),false);
});
const savedWeek=(week=1,spend=10)=>({id:'w'+week,project_id:'p',week_no:week,spend,days_lost:0,note:''});

test('unrelated saves preserve newer monthly data and leave all unchanged weekly records untouched',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;
 records.projects[0].meta.reportingLog={version:1,frequency:'monthly',months:{'2026-12':{spend:4500,note:'Other editor'}}};
 records.projects[0].updated_at='other-revision';records.weekly_actuals[0].spend=90;records.weekly_actuals.push(savedWeek(2,200));
 snapshot.meta.title='New title';snapshot.meta.reportingLog={version:1,frequency:'weekly',months:{}};
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,true,result.error);
 assert.equal(records.projects[0].meta.reportingLog.months['2026-12'].spend,4500);
 assert.equal(records.projects[0].meta.reportingLog.frequency,'monthly');
 assert.deepEqual(records.weekly_actuals.map(row=>row.spend),[90,200]);
 assert.equal(calls.some(call=>call.table==='weekly_actuals'),false);
});

test('a concurrent reporting metadata change rejects the project CAS and retry keeps the newest log',async()=>{
 const {c,calls,records,state}=cloudEnv();const snapshot=await c.loadProject('p');calls.length=0;
 state.before=(call,db)=>{if(call.table==='projects'&&call.action==='update'){state.before=null;db.projects[0].meta.reportingLog={frequency:'monthly',months:{'2026-12':{spend:600}}};db.projects[0].updated_at='concurrent';}};
 const first=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(first.ok,false);assert.match(first.error,/changed before this save/);
 assert.equal(calls.some(call=>call.table==='pay_apps'),false);
 const retry=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(retry.ok,true,retry.error);assert.equal(records.projects[0].meta.reportingLog.months['2026-12'].spend,600);
});

test('a stale edited week is rejected before any financial mutation',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;snapshot.actuals[1].spend=20;records.weekly_actuals[0].spend=30;
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,false);assert.match(result.error,/changed in another session/);
 assert.equal(records.weekly_actuals[0].spend,30);assert.ok(calls.every(call=>call.action==='select'));
});

test('only locally edited weekly keys reach the atomic reporting RPC',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek(),savedWeek(2,200)]}});
 const snapshot=await c.loadProject('p');calls.length=0;snapshot.actuals[1].spend=20;records.weekly_actuals[1].spend=300;
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,true,result.error);assert.deepEqual(records.weekly_actuals.map(row=>row.spend),[20,300]);
 const writes=calls.filter(call=>call.name);assert.equal(writes.length,1);assert.equal(writes[0].name,'save_project_reporting_log');
 assert.equal(writes[0].args.p_project_id,'p');assert.equal(writes[0].args.p_period_key,'1');assert.equal(writes[0].args.p_expected_entry.spend,10);
 assert.ok(!calls.some(call=>call.table==='weekly_actuals'&&['update','upsert'].includes(call.action)));
});

test('a frequency switch between project save and weekly write is rejected by the atomic RPC',async()=>{
 const {c,records,state}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');snapshot.actuals[1].spend=20;
 state.before=(call,db)=>{if(call.name)db.projects[0].meta.reportingLog={frequency:'monthly',months:{'2026-12':{spend:200}}};};
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,false);assert.match(result.error,/Reporting frequency changed/);assert.equal(records.weekly_actuals[0].spend,10);
});

test('monthly projects reject invisible weekly changes before project or payment writes',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;snapshot.actuals[1].spend=20;records.projects[0].meta.reportingLog={frequency:'monthly',months:{}};
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,false);assert.match(result.error,/now uses Monthly/);assert.ok(calls.every(call=>call.action==='select'));
});

test('weekly replacement deletes only locally removed baseline keys and preserves newly added remote weeks',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;delete snapshot.actuals[1];records.weekly_actuals.push(savedWeek(2,200));
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,true,result.error);assert.deepEqual(records.weekly_actuals.map(row=>row.week_no),[2]);
 const removals=calls.filter(call=>call.table==='weekly_actuals'&&call.action==='delete');assert.equal(removals.length,1);assert.equal(removals[0].args.p_operation,'remove');assert.equal(removals[0].args.p_period_key,'1');
});

test('a successful weekly RPC with a lost response is recognized on retry without duplicate writes',async()=>{
 const {c,calls,records,state}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;snapshot.actuals[1].spend=20;state.lostResponse=true;
 const first=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(first.ok,false);assert.equal(records.weekly_actuals[0].spend,20);
 const retry=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(retry.ok,true,retry.error);assert.equal(calls.filter(call=>call.name).length,1);
});

test('confirmed Progress Log writes advance the baseline without overwriting another later edit',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[savedWeek()]}});
 const snapshot=await c.loadProject('p');calls.length=0;snapshot.actuals[1].spend=20;
 c.window.JMAA_CLOUD.acceptWeeklyEntry('p','1',snapshot.actuals[1]);records.weekly_actuals[0].spend=30;
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,true,result.error);assert.equal(records.weekly_actuals[0].spend,30);assert.equal(calls.some(call=>call.table==='weekly_actuals'),false);
});

test('unknown legacy weekly amounts remain unknown and require explicit values before being edited',async()=>{
 const {c,calls,records}=cloudEnv(null,null,{records:{weekly_actuals:[{...savedWeek(),spend:null,days_lost:null}]}});
 const snapshot=await c.loadProject('p');calls.length=0;assert.equal(snapshot.actuals[1].spend,'');assert.equal(snapshot.actuals[1].daysLost,'');
 assert.equal((await c.window.JMAA_CLOUD.saveProject('p',snapshot)).ok,true);assert.equal(records.weekly_actuals[0].spend,null);
 snapshot.actuals[1].note='Needs a value';calls.length=0;
 const result=await c.window.JMAA_CLOUD.saveProject('p',snapshot);
 assert.equal(result.ok,false);assert.match(result.error,/explicit spending amount.*Progress Log/);assert.equal(calls.length,0);
});

test('saving without a complete loaded baseline cannot overwrite financial records',async()=>{
 const {c,calls}=cloudEnv();const result=await c.window.JMAA_CLOUD.saveProject('p',{actuals:{},payApps:[],meta:{},grant:{},sched:{}});
 assert.equal(result.ok,false);assert.match(result.error,/Reopen this project/);assert.equal(calls.length,0);
});

test('a recorded zero reimbursement remains zero; a blank amount uses the expected share',()=>{
 const c={useMemo:fn=>fn(),meta:{},DEFAULT_RETAINAGE:0.05,reimbShare:()=>0.9,Date,
  parseISO:s=>new Date(s+'T12:00:00'),daysBetween:(a,b)=>Math.round((b-a)/86400000),payApps:[{number:1,workCompleted:1000,retainagePct:0,paid:'2026-10-01',reimbReceived:'2026-10-03',reimbAmount:0}]};
 vm.createContext(c);vm.runInContext('function calculate(){'+html.slice(html.indexOf('  const pay = useMemo('),html.indexOf('  /* executive summary'))+'return pay;}',c);
 assert.equal(c.calculate().cumReimb,0);assert.equal(c.calculate().exposure,1000);
 c.payApps[0].reimbAmount='';assert.equal(c.calculate().cumReimb,900);
});
test('grant execution recognizes current and legacy checklist labels',()=>{
 const c={expandItems:items=>items};vm.createContext(c);
 const start=html.indexOf('    const sectionIsExecuted = sec =>');
 vm.runInContext(html.slice(start,html.indexOf('    const grantsExecuted',start))+'globalThis.executed=sectionIsExecuted;',c);
 for(const label of ['Executed Grant Agreement','Grant Executed']){
  assert.equal(c.executed({items:[label,'Closeout'],done:{[label]:true}}),true);
  assert.equal(c.executed({items:[label,'Closeout'],done:{Closeout:true}}),false);
 }
});
test('budget edits immediately update the scheduled weekly projection',()=>{
 let cached,deps;
 const c={sched:{startISO:'2026-11-01',days:21,fyStartMonth:10},meta:{totalBudget:300},
  useMemo(fn,next){if(!deps||next.some((v,i)=>v!==deps[i])){cached=fn();deps=next;}return cached;},
  parseISO:s=>new Date(s+'T12:00:00'),addDays:(d,n)=>new Date(d.getTime()+n*86400000),fmtDateShort:d=>d.toISOString().slice(0,10),fyTag:()=>'',daysBetween:(a,b)=>Math.round((b-a)/86400000)};
 vm.createContext(c);
 const source=html.slice(html.indexOf('  const cal = useMemo('),html.indexOf('  // Data arrives already loaded'));
 vm.runInContext('function calendar(){'+source+'return cal;}',c);
 assert.equal(c.calendar().weeklyProjection,100);
 c.meta={totalBudget:600};assert.equal(c.calendar().weeklyProjection,200);assert.equal(c.calendar().nWeeks,3);
});
test('animated figures show real amounts immediately and finish subsequent changes',()=>{
 let slots=[],cursor=0,effects=[],frame;
 const c={window:{matchMedia:()=>({matches:false})},performance:{now:()=>0},
  useState:init=>{const i=cursor++;if(!(i in slots))slots[i]=init;return[slots[i],v=>slots[i]=v];},
  useEffect:fn=>effects.push(fn),requestAnimationFrame:fn=>{frame=fn;return 1;},cancelAnimationFrame:()=>{},
  React:{useRef:init=>{const i=cursor++;if(!(i in slots))slots[i]={current:init};return slots[i];},createElement:(tag,props,...children)=>({children})}};
 vm.createContext(c);vm.runInContext(html.slice(html.indexOf('function CountUp('),html.indexOf('const Field =')),c);
 const render=value=>{cursor=0;return c.CountUp({value});};
 assert.equal(render(192216).children[0],192216);effects.pop()();frame(700);
 render(200000);effects.pop()();frame(700);assert.equal(render(200000).children[0],200000);
});
function queueEnv(save){
 const timers=new Map(),statuses=[];let seq=0;
 const c={setTimeout:fn=>{const id=++seq;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id),requestWithTimeout:async p=>p};
 vm.createContext(c);vm.runInContext(html.slice(html.indexOf('function createProjectSaveQueue('),html.indexOf('function Tracker(')),c);
 return {q:c.createProjectSaveQueue(save,s=>statuses.push(s)),timers,statuses};
}
test('back flushes the latest edit without waiting for debounce',async()=>{
 const writes=[],{q,timers}=queueEnv(async data=>{writes.push(data);return{ok:true};});
 q.schedule({value:1});q.schedule({value:2});assert.equal(q.hasPending(),true);
 await q.flush();assert.equal(writes.length,1);assert.equal(writes[0].value,2);assert.equal(q.hasPending(),false);assert.equal(timers.size,0);
});
test('edits during an in-flight save are serialized and back waits for both',async()=>{
 const writes=[],releases=[];const {q}=queueEnv(data=>{writes.push(data.value);return new Promise(resolve=>releases.push(resolve));});
 q.schedule({value:1});const first=q.flush();await new Promise(resolve=>setImmediate(resolve));
 q.schedule({value:2});let finished=false;const back=q.flush().then(()=>finished=true);
 assert.deepEqual(writes,[1]);assert.equal(finished,false);releases.shift()({ok:true});await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(writes,[1,2]);assert.equal(finished,false);releases.shift()({ok:true});await Promise.all([first,back]);
 assert.equal(finished,true);assert.equal(q.hasPending(),false);
});
test('failed save retains the latest snapshot for a visible retry',async()=>{
 let attempts=0;const {q,statuses}=queueEnv(async()=>++attempts===1?{ok:false,error:'Offline'}:{ok:true});
 q.schedule({value:1});await assert.rejects(q.flush(),/Offline/);assert.equal(q.hasPending(),true);
 assert.ok(statuses.some(s=>s==='Save failed — Offline'));await q.flush();assert.equal(q.hasPending(),false);
});
test('back keeps the project open on a save failure',async()=>{
 let wentBack=false;const c={leavingProject:false,isEditor:true,cancelRiskReview:()=>true,riskSavePending:{current:false},riskDraftDirty:false,reportDraftDirty:false,setLeavingProject:v=>c.leavingProject=v,onBack:()=>wentBack=true,saveQueue:{current:{flush:async()=>{throw Error('Offline');}}}};
 vm.createContext(c);const start=html.indexOf('  async function leaveProject()');
 vm.runInContext(html.slice(start,html.indexOf('  async function retrySave()',start)),c);
 await c.leaveProject();assert.equal(wentBack,false);assert.equal(c.leavingProject,false);
 c.saveQueue.current.flush=async()=>{};await c.leaveProject();assert.equal(wentBack,true);
});
