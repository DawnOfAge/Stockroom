// v212 scheduler sync: server + rules against the emulators and the fake Jobber (mock.js, port 8791). Synthetic data only.
const rq=require('module').createRequire(require('path').join(__dirname,'../../index.js'));process.env.FIRESTORE_EMULATOR_HOST=process.env.FIRESTORE_EMULATOR_HOST||'127.0.0.1:8080';process.env.JOBBER_BASE=process.env.JOBBER_BASE||'http://127.0.0.1:8791/jb';
const {initializeApp}=rq('firebase-admin/app'),{getFirestore}=rq('firebase-admin/firestore');initializeApp({projectId:'demo-stockroom'});const db=getFirestore();
const FN='http://127.0.0.1:5001/demo-stockroom/northamerica-northeast1/jobberApi', MK='http://127.0.0.1:8791', AU='http://'+(process.env.AUTH_HOST||'127.0.0.1:9099')+'/identitytoolkit.googleapis.com/v1/accounts:';
const B='http://'+process.env.FIRESTORE_EMULATOR_HOST+'/v1/projects/demo-stockroom/databases/(default)/documents';
const V=(x)=>x===null?{nullValue:null}:Array.isArray(x)?{arrayValue:{values:x.map(V)}}:typeof x==='boolean'?{booleanValue:x}:typeof x==='number'?{integerValue:String(x)}:typeof x==='object'?{mapValue:F(x)}:{stringValue:String(x)};
const F=(o)=>({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,V(v)]))});
const tok=async(u)=>(await (await fetch(AU+'signInWithPassword?key=x',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:u+(u[0]==='x'?'@crewtest.local':'@stockroom.local'),password:'pass123',returnSecureToken:true})})).json()).idToken;
const rest=(t,method,path,body)=>fetch(B+path,{method,headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}).then(r=>r.status);
const api=async(t,action)=>{const r=await fetch(FN+'?action='+action,{headers:t?{Authorization:'Bearer '+t}:{}});let j=null;try{j=await r.json()}catch(e){}return{s:r.status,j}};
const mock=(b)=>fetch(MK+'/set',{method:'POST',body:JSON.stringify(b)});
let pass=0,fails=0;const ok=(c,m,x)=>{c?pass++:fails++;console.log((c?'PASS ':'FAIL ')+m+(c?'':'  '+JSON.stringify(x===undefined?'':x).slice(0,400)))};
const TZ='America/Toronto', dayOf=(t)=>new Intl.DateTimeFormat('en-CA',{timeZone:TZ}).format(new Date(t));
const addDays=(k,n)=>{const d=new Date(k+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10)};
const wk=(k)=>[0,6].includes(new Date(k+'T12:00:00Z').getUTCDay());
const TODAY=dayOf(Date.now()); const W=(n)=>{let k=TODAY,c=0;while(c<n||wk(k)){k=addDays(k,1);if(!wk(k))c++;}return k}; // nth working day after today
const at=(k,h)=>new Date(k+'T'+String(h).padStart(2,'0')+':00:00-05:00').toISOString();
const visit=(id,num,users,s,e,extra)=>Object.assign({id,title:'Visit '+num,startAt:s,endAt:e,allDay:false,instructions:'',users,job:{id:'J'+num,jobNumber:num,title:'Job '+num,client:{name:'Client '+num},property:{address:{street:num+' Test St',city:'Ottawa',province:'ON'}}}},extra||{});
const sched=async(id)=>{const s=await db.doc('schedule/'+id).get();return s.exists?s.data():null};
const resetThrottle=()=>db.doc('wfSchedSync/status').set({at:0},{merge:true});
(async()=>{
  // ---- clean slate (synthetic test data only) ----
  for(const c of ['wfBookings','wfSchedFlags','wfSchedSync','wfSchedPlans','wfSchedSettings']) for(const d of (await db.collection(c).get()).docs) await d.ref.delete();
  for(const d of (await db.collection('schedule').where('date','>=',addDays(TODAY,-20)).get()).docs) await d.ref.delete();
  await db.doc('wfJobberAuth/token').delete(); await mock({visits:[],fail:false,rotate:true,resetStats:true}); // the server's cached token stops working
  await db.doc('crews/crewA').set({jobberUserIds:['U1','U2']},{merge:true}); await db.doc('crews/crewB').set({jobberUserIds:['U3']},{merge:true});
  await db.doc('crews/cx1').set({jobberUserIds:[]},{merge:true}); await db.doc('crews/cx2').set({jobberUserIds:[]},{merge:true});
  const T={};for(const u of ['andre','jose','mike','sam','xdisp','luis'])T[u]=await tok(u);
  ok(Object.values(T).every(Boolean),'test sign-ins');
  // ---- who can sync ----
  let r=await api(T.andre,'sync'); ok(r.s===503&&r.j.code==='notconnected','not connected yet -> clear message',r);
  ok((await db.doc('wfSchedSync/status').get()).data()?.ok===false,'failed read recorded on the status');
  for(const u of ['mike','sam','xdisp','luis']){r=await api(T[u],'sync');ok(r.s===403,u+' cannot refresh from Jobber',r)}
  r=await api(null,'sync'); ok(r.s===401,'signed out -> 401',r);
  // connect (as if an admin had approved the app)
  await db.doc('wfJobberAuth/token').set({access:'stale',refresh:'ref-1',exp:0,connectedAt:Date.now(),connectedBy:'Test'});
  // ---- board before Jobber: hand entries ----
  const D1=W(1),D3=W(3),D4=W(4),D5=W(5),D8=W(8),D10=W(10),D12=W(12);
  await db.doc(`schedule/${D1}_crewA`).set({date:D1,crewId:'crewA',crewName:'Crew A',jobNumber:'999',customer:'Hand Client',address:'9 Hand St',note:'Bring pump',updatedAt:1,updatedBy:'Andre Admin',wfStageIds:['stX'],noteFromWf:false});
  await db.doc(`schedule/${D3}_crewA`).set({date:D3,crewId:'crewA',crewName:'Crew A',jobNumber:'501',customer:'Client 501',address:'501 Test St, Ottawa, ON',note:'Gate code 12',type:'Underpinning',lat:45.4,lng:-75.7,geoAddr:'501 Test St, Ottawa, ON',updatedAt:1,updatedBy:'Andre Admin'});
  await db.doc(`schedule/${D8}_crewB`).set({date:D8,crewId:'crewB',crewName:'Concrete Crew',jobNumber:'777',customer:'Only Here',address:'7 Hand St',note:'',updatedAt:1,updatedBy:'Andre Admin'});
  await db.doc(`schedule/${D1}_cx1`).set({date:D1,crewId:'cx1',crewName:'Test Crew One',jobNumber:'888',customer:'Unlinked',address:'8 Hand St',note:'',updatedAt:1,updatedBy:'Andre Admin'});
  // ---- Jobber visits ----
  const V1=visit('Z2lkOi8vVjE=','501',['U1'],at(D3,8),at(D5,16));        // 3 working days crew A (id with = sign)
  const V2=visit('V2','502',['U2'],at(D1,7),at(D1,15));                    // replaces the 999 hand entry
  const V3=visit('V3','503',['U3'],at(D1,8),at(D1,11)), V3b=visit('V3b','504',['U3'],at(D1,13),at(D1,16)); // double on crew B
  const V4=visit('V4','505',['U9'],at(D4,8),at(D4,16));                    // nobody linked
  const V5=visit('V5','506',['U1','U3'],at(D10,8),at(D10,16));             // both crews
  const V6=visit('V6','507',['U2'],at(D12,0),new Date(Date.parse(at(D12,0))+864e5).toISOString(),{allDay:true}); // all day, ends at midnight
  const V7=visit('V7','508',['U1'],at(addDays(TODAY,70),8),at(addDays(TODAY,70),16)); // outside the window
  const V8=visit('V8','509',['U1'],at(addDays(TODAY,-3),8),at(addDays(TODAY,-3),16)); // past (history)
  await mock({visits:[V1,V2,V3,V3b,V4,V5,V6,V7,V8],fail:false});
  r=await api(T.jose,'sync'); ok(r.s===200&&r.j.ok===true,'field manager refreshes from Jobber',r);
  const st=r.j||{};
  ok(st.stats&&st.stats.visits===8,'8 visits in the window (the far one left out)',st.stats);
  ok(st.unassignedCount===1&&st.unassigned[0].jobNumber==='505'&&st.unassigned[0].users[0]==='Nobody Linked','visit with nobody linked is listed To schedule',st.unassigned);
  ok((st.unlinkedCrews||[]).includes('Test Crew One')&&!(st.unlinkedCrews||[]).includes('Crew A'),'crews with no Jobber link listed',st.unlinkedCrews);
  let x=await sched(`${D3}_crewA`); ok(x&&x.source==='jobber'&&x.jobNumber==='501'&&x.note==='Gate code 12'&&x.type==='Underpinning'&&x.lat===45.4,'same job: day confirmed from Jobber, office note, type and map pin kept',x);
  ok(!!(await sched(`${D4}_crewA`))&&!!(await sched(`${D5}_crewA`)),'multi-day visit fills every working day');
  if(wk(addDays(D3,1))||wk(addDays(D4,1))) { const wkd=[addDays(D3,1),addDays(D4,1)].find(wk); ok(!(await sched(`${wkd}_crewA`)),'weekend inside a multi-day visit skipped'); }
  x=await sched(`${D1}_crewA`); ok(x&&x.jobNumber==='502'&&x.source==='jobber'&&x.note===''&&(x.wfStageIds||[]).length===0&&x.startAt===Date.parse(at(D1,7)),'Jobber wins: hand entry 999 replaced by 502, old note and stages dropped',x);
  let f=(await db.doc(`wfSchedFlags/${D1}_crewA_replaced`).get()).data(); ok(f&&f.was.jobNumber==='999'&&f.was.note==='Bring pump'&&f.was.stages===1&&f.now.jobNumber==='502'&&!f.dismissedAt,'replaced hand entry kept in a flag (job, note, stages)',f);
  x=await sched(`${D1}_crewB`); ok(x&&x.jobNumber==='503'&&x.also.length===1&&x.also[0].jobNumber==='504','two visits on one crew-day: first shown, other listed',x);
  f=(await db.doc(`wfSchedFlags/${D1}_crewB_double`).get()).data(); ok(f&&f.kind==='double'&&f.jobs.length===2,'double booking flagged',f);
  f=(await db.doc(`wfSchedFlags/${D8}_crewB_notInJobber`).get()).data(); ok(f&&f.was.jobNumber==='777','hand entry not in Jobber flagged (linked crew)',f);
  ok(!(await db.doc(`wfSchedFlags/${D1}_cx1_notInJobber`).get()).exists&&!!(await sched(`${D1}_cx1`)),'unlinked crew hand entry left alone, not flagged');
  ok(!!(await sched(`${D8}_crewB`)),'hand entry not in Jobber is kept (not deleted)');
  ok(!!(await sched(`${D10}_crewA`))&&!!(await sched(`${D10}_crewB`)),'visit with people from two crews books both crews');
  ok(!!(await sched(`${D12}_crewA`))&&!(await sched(`${addDays(D12,1)}_crewA`)),'all-day visit ending at midnight is one day');
  ok(!(await db.collection('schedule').where('jobNumber','==','508').get()).size,'visit outside the window not written');
  ok(!!(await sched(`${addDays(TODAY,-3)}_crewA`)),'past visit written as history');
  let b=(await db.doc('wfBookings/Z2lkOi8vVjE').get()).data(); ok(b&&b.days.length===3&&b.crewIds.join()==='crewA'&&b.customer==='Client 501'&&!('price' in b)&&!('total' in b),'booking record per visit (safe id, days, crews, no prices)',b);
  // ---- crew summaries follow (trigger) ----
  // (the trigger itself isn't wired to this emulator: run what it runs, on the day as the sync wrote it)
  let cv=null; try{cv=require('../../crewview.js')}catch(e){} // crew-view summaries (only once that release is in)
  if(cv){ await cv.syncSchedSummary(db,`${D1}_crewA`,await sched(`${D1}_crewA`));
  const sc=(await db.doc(`wfSchedCrew/${D1}_crewA`).get()).data(); ok(sc&&sc.jobNumber==='502'&&!('note' in sc)&&!('source' in sc)&&!('also' in sc),'labourer/temp summary of a Jobber day: allowlisted fields only',sc); }
  // ---- no change -> no writes ----
  const t0=(await db.doc(`schedule/${D3}_crewA`).get()).updateTime.toMillis(), tb=(await db.doc('wfBookings/V2').get()).updateTime.toMillis();
  await resetThrottle(); r=await api(T.andre,'sync'); ok(r.s===200&&r.j.stats.added===0&&r.j.stats.changed===0&&r.j.stats.replaced===0,'second sync with nothing new changes nothing',r.j&&r.j.stats);
  ok((await db.doc(`schedule/${D3}_crewA`).get()).updateTime.toMillis()===t0&&(await db.doc('wfBookings/V2').get()).updateTime.toMillis()===tb,'records not rewritten when unchanged');
  r=await api(T.andre,'sync'); ok(r.s===200&&r.j.recent===true,'a second tap within a minute reuses the last read',r.j&&r.j.recent);
  // ---- rules ----
  ok(await rest(T.andre,'PATCH',`/schedule/${D3}_crewA?updateMask.fieldPaths=note&updateMask.fieldPaths=updatedAt&updateMask.fieldPaths=updatedBy`,F({note:'Call first',updatedAt:Date.now(),updatedBy:'Andre Admin'}))===200,'admin adds the office note to a Jobber day');
  ok(await rest(T.andre,'PATCH',`/schedule/${D3}_crewA?updateMask.fieldPaths=jobNumber`,F({jobNumber:'111'}))===403,'admin cannot change the job on a Jobber day');
  ok(await rest(T.andre,'PATCH',`/schedule/${D3}_crewA?updateMask.fieldPaths=source`,F({source:'app'}))===403,'admin cannot turn a Jobber day into a hand entry');
  ok(await rest(T.andre,'DELETE',`/schedule/${D3}_crewA`)===403,'admin cannot delete a Jobber day');
  ok(await rest(T.andre,'PATCH',`/schedule/${D12}_cx2`,F({date:D12,crewId:'cx2',jobNumber:'1',source:'jobber'}))===403,'nobody can create a fake Jobber day');
  ok(await rest(T.andre,'PATCH',`/schedule/${D12}_cx2`,F({date:D12,crewId:'cx2',crewName:'Test Crew Two',jobNumber:'1',customer:'',address:'',note:'',updatedAt:1,updatedBy:'A'}))===200,'admin hand entry still works');
  ok(await rest(T.andre,'DELETE',`/schedule/${D12}_cx2`)===200,'admin clears a hand entry');
  ok(await rest(T.mike,'GET','/wfBookings/V2')===403&&await rest(T.luis,'GET','/wfBookings/V2')===403,'foreman and labourer cannot read bookings');
  ok(await rest(T.jose,'GET','/wfBookings/V2')===200&&await rest(T.xdisp,'GET','/wfBookings/V2')===200&&await rest(T.sam,'GET','/wfSchedSync/status')===200,'field manager, dispatcher, restocker read bookings/status');
  ok(await rest(T.jose,'PATCH','/wfBookings/V2?updateMask.fieldPaths=jobNumber',F({jobNumber:'1'}))===403&&await rest(T.andre,'PATCH','/wfSchedSync/status?updateMask.fieldPaths=ok',F({ok:true}))===403,'bookings and status are server-only');
  ok(await rest(T.mike,'GET',`/wfSchedFlags/${D1}_crewA_replaced`)===403,'foreman cannot read flags');
  ok(await rest(T.mike,'PATCH',`/wfSchedFlags/${D1}_crewB_double?updateMask.fieldPaths=dismissedAt&updateMask.fieldPaths=dismissedBy`,F({dismissedAt:Date.now(),dismissedBy:'M'}))===403,'foreman cannot dismiss a flag');
  ok(await rest(T.jose,'PATCH',`/wfSchedFlags/${D1}_crewB_double?updateMask.fieldPaths=kind`,F({kind:'x'}))===403,'field manager cannot change a flag');
  ok(await rest(T.jose,'PATCH',`/wfSchedFlags/${D1}_crewB_double?updateMask.fieldPaths=dismissedAt&updateMask.fieldPaths=dismissedBy`,F({dismissedAt:Date.now(),dismissedBy:'Jose'}))===200,'field manager ticks Got it');
  ok(await rest(T.andre,'DELETE',`/wfSchedFlags/${D1}_crewB_double`)===403,'flags are not deleted from the app');
  // dismissed flag stays dismissed on the next sync
  await resetThrottle(); await api(T.andre,'sync');
  ok(!!(await db.doc(`wfSchedFlags/${D1}_crewB_double`).get()).data().dismissedAt,'dismissed flag stays dismissed');
  // ---- settings + planned moves (off) ----
  const plan={visitId:'V2',jobNumber:'502',customer:'Client 502',fromCrewId:'crewA',fromCrewName:'Crew A',fromDays:[D1],toCrewId:'crewB',toCrewName:'Concrete Crew',toStart:D4,note:'',at:Date.now(),done:false};
  ok(await rest(T.jose,'POST','/wfSchedPlans',F(Object.assign({byUid:'x',byName:'Jose'},plan)))===403,'planned moves refused while there are no settings (off)');
  ok(await rest(T.jose,'PATCH','/wfSchedSettings/main',F({autoSync:true,plannedMoves:true}))===403,'field manager cannot change scheduler settings');
  ok(await rest(T.andre,'PATCH','/wfSchedSettings/main',F({autoSync:true,plannedMoves:false,updatedAt:1,updatedBy:'A'}))===200,'admin saves settings');
  ok(await rest(T.andre,'PATCH','/wfSchedSettings/main',F({autoSync:true,plannedMoves:false,evil:1}))===403,'settings take only known fields');
  const jUid=(await db.collection('users').where('username','==','jose').get()).docs[0].id;
  ok(await rest(T.jose,'POST','/wfSchedPlans',F(Object.assign({byUid:jUid,byName:'Jose'},plan)))===403,'planned moves refused while switched off');
  await rest(T.andre,'PATCH','/wfSchedSettings/main',F({autoSync:true,plannedMoves:true,updatedAt:1,updatedBy:'A'}));
  const mUid=(await db.collection('users').where('username','==','mike').get()).docs[0].id;
  ok(await rest(T.mike,'POST','/wfSchedPlans',F(Object.assign({byUid:mUid,byName:'Mike'},plan)))===403,'foreman cannot plan moves');
  ok(await rest(T.jose,'POST','/wfSchedPlans',F(Object.assign({byUid:'someoneelse',byName:'Jose'},plan)))===403,'plan must be signed as yourself');
  ok(await rest(T.jose,'POST','/wfSchedPlans',F(Object.assign({byUid:jUid,byName:'Jose'},plan,{done:true})))===403,'plan starts not done');
  ok(await rest(T.jose,'POST','/wfSchedPlans',F(Object.assign({byUid:jUid,byName:'Jose'},plan)))===200,'field manager plans a move when switched on');
  const plan2=Object.assign({},plan,{visitId:'V5',jobNumber:'506',customer:'Client 506',fromDays:[D10],toCrewId:'cx1',toCrewName:'Test Crew One',toStart:D10});
  ok(await rest(T.andre,'POST','/wfSchedPlans',F(Object.assign({byUid:(await db.collection('users').where('username','==','andre').get()).docs[0].id,byName:'Andre'},plan2)))===200,'admin plans another move');
  ok(await rest(T.jose,'PATCH','/wfSchedPlans/x?updateMask.fieldPaths=done',F({done:true}))===403,'plans are not edited from the app');
  // ---- Jobber changes: V2 moved to crew B on D4 (matches the plan); V1 cancelled; Jobber is read again ----
  const V2m=visit('V2','502',['U3'],at(D4,7),at(D4,15));
  await mock({visits:[V2m,V3,V3b,V4,V5,V6,V7,V8]});
  await resetThrottle(); r=await api(T.andre,'sync'); ok(r.s===200&&r.j.plansDone===1,'sync notices the move in Jobber',r.j);
  ok(!(await sched(`${D3}_crewA`))&&!(await sched(`${D4}_crewA`)),'cancelled visit taken off the board (from today on)');
  ok(!(await sched(`${D1}_crewA`))&&(await sched(`${D4}_crewB`)).jobNumber==='502','moved visit follows Jobber');
  ok(!!(await db.doc(`wfSchedFlags/${D1}_crewA_replaced`).get()).exists,'replaced flag stays until someone ticks it');
  const pls=(await db.collection('wfSchedPlans').get()).docs.map(d=>d.data()); ok(pls.find(p=>p.visitId==='V2').done===true&&pls.find(p=>p.visitId==='V5').done===false,'matching plan cleared, the other stays',pls.map(p=>[p.visitId,p.done]));
  ok(!(await db.doc('wfBookings/Z2lkOi8vVjE').get()).exists&&!!(await db.doc('wfBookings/V8').get()).exists,'cancelled upcoming booking dropped; past booking kept');
  // hand entry 777 now booked in Jobber for that crew/day -> notInJobber flag clears, the day becomes Jobber's
  await mock({visits:[V2m,V3,V3b,V4,V5,V6,V8,visit('V9','777',['U3'],at(D8,8),at(D8,16))]});
  await resetThrottle(); await api(T.andre,'sync');
  ok(!(await db.doc(`wfSchedFlags/${D8}_crewB_notInJobber`).get()).exists&&(await sched(`${D8}_crewB`)).source==='jobber','hand entry booked in Jobber: flag clears itself');
  // ---- Jobber down ----
  await mock({fail:true}); await resetThrottle(); r=await api(T.andre,'sync'); ok(r.s===502,'Jobber error reported',r);
  const s2=(await db.doc('wfSchedSync/status').get()).data(); ok(s2.ok===false&&/Jobber/.test(s2.error),'status shows the failure',s2);
  ok(!!(await sched(`${D4}_crewB`)),'board kept as it was when Jobber fails');
  await mock({fail:false});
  // ---- the 30-minute job ----
  const jb=require('../../jobber.js')({db,TZ,getAuth:()=>null,ID:{value:()=>'jb-id'},SECRET:{value:()=>'jb-secret'}});
  process.env.JOBBER_BASE; // base read at load time
  { const cur=(await db.doc('wfSchedSettings/main').get()).data()||{}; delete cur.autoSync; await db.doc('wfSchedSettings/main').set(cur); }
  ok((await jb.autoSync()).skipped==='off','auto sync never switched on -> skipped (off by default)');
  await db.doc('wfSchedSettings/main').set({autoSync:false},{merge:true});
  ok((await jb.autoSync()).skipped==='off','auto sync off -> skipped');
  await db.doc('wfSchedSettings/main').set({autoSync:true},{merge:true});
  const tokSave=(await db.doc('wfJobberAuth/token').get()).data(); await db.doc('wfJobberAuth/token').delete();
  ok((await jb.autoSync()).skipped==='notconnected','not connected -> skipped quietly');
  await db.doc('wfJobberAuth/token').set(tokSave);
  const jbNoKeys=require('../../jobber.js')({db,TZ,getAuth:()=>null,ID:{value:()=>''},SECRET:{value:()=>''}});
  ok((await jbNoKeys.autoSync()).skipped==='notconnected','no app keys -> skipped quietly');
  // ---- nothing written to Jobber ----
  const ms=await (await fetch(MK+'/stats')).json(); ok(ms.mutations===0&&ms.ops.every(o=>o==='Visits'),'only read queries sent to Jobber (no mutations)',ms.ops.filter(o=>o!=='Visits'));
  console.log(`\n${pass} passed, ${fails} failed`); process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(2)});
