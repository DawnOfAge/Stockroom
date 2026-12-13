// Crew access (rules v129; v128 is the rollout step) emulator tests. Synthetic records only, two crews (cx1, cx2), project demo-stockroom.
// Loads ../../../firestore.rules into the emulator first. See README.md here.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
process.env.NO_PROXY = '*'; process.env.no_proxy = '*';
const path = require('path'), fs = require('fs');
const FN = path.resolve(__dirname, '../..') + '/';
const rq = require('module').createRequire(FN + 'index.js');
const { initializeApp } = rq('firebase-admin/app');
const { getFirestore } = rq('firebase-admin/firestore');
const cv = require(FN + 'crewview.js');
initializeApp({ projectId: 'demo-stockroom' }); const db = getFirestore();
const HOST = process.env.FIRESTORE_EMULATOR_HOST, AUH = process.env.AUTH_HOST || '127.0.0.1:9099';
const AU = `http://${AUH}/identitytoolkit.googleapis.com/v1/accounts:`, B = `http://${HOST}/v1/projects/demo-stockroom/databases/(default)/documents`;
const V=(x)=>x===null?{nullValue:null}:typeof x==="boolean"?{booleanValue:x}:typeof x==='number'?(Number.isInteger(x)?{integerValue:String(x)}:{doubleValue:x}):Array.isArray(x)?{arrayValue:{values:x.map(V)}}:typeof x==='object'?{mapValue:{fields:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,V(v)]))}}:{stringValue:x};
const F=(o)=>({fields:Object.fromEntries(Object.entries(o).map(([k,v])=>[k,V(v)]))});
const H=(t)=>t?{Authorization:'Bearer '+t,'Content-Type':'application/json'}:{'Content-Type':'application/json'};
const get=(t,c,id)=>fetch(`${B}/${c}/${id}`,{headers:H(t)}).then(async r=>({s:r.status,j:await r.json()}));
const put=(t,c,id,o)=>fetch(`${B}/${c}/${id}`,{method:'PATCH',headers:H(t),body:JSON.stringify(F(o))}).then(r=>r.status);
const upd=(t,c,id,o)=>fetch(`${B}/${c}/${id}?`+Object.keys(o).map(k=>'updateMask.fieldPaths='+k).join('&')+'&currentDocument.exists=true',{method:'PATCH',headers:H(t),body:JSON.stringify(F(o))}).then(r=>r.status);
const del=(t,c,id)=>fetch(`${B}/${c}/${id}`,{method:'DELETE',headers:H(t)}).then(r=>r.status);
const list=async(t,c,field,val)=>{const r=await fetch(`${B}:runQuery`,{method:'POST',headers:H(t),body:JSON.stringify({structuredQuery:{from:[{collectionId:c}],where:{fieldFilter:{field:{fieldPath:field},op:'EQUAL',value:V(val)}}}})});const j=await r.json();return {s:r.status,n:r.ok?j.filter(x=>x.document).length:-1,ids:r.ok?j.filter(x=>x.document).map(x=>x.document.name.split('/').pop()).sort():[]};};
const listAll=async(t,c)=>{const r=await fetch(`${B}:runQuery`,{method:'POST',headers:H(t),body:JSON.stringify({structuredQuery:{from:[{collectionId:c}]}})});return r.status;};
const R=[]; let fails=0;
const ok=(name,got,want)=>{const p=JSON.stringify(got)===JSON.stringify(want); if(!p)fails++; R.push(`${p?'PASS':'FAIL'}  ${name}  (got ${JSON.stringify(got)}${p?'':', want '+JSON.stringify(want)})`);};
const sec=(t)=>R.push('\n## '+t);

async function account(u){ let r=await (await fetch(AU+'signUp?key=x',{method:'POST',headers:H(),body:JSON.stringify({email:u+'@crewtest.local',password:'pass123',returnSecureToken:true})})).json();
  if(!r.idToken) r=await (await fetch(AU+'signInWithPassword?key=x',{method:'POST',headers:H(),body:JSON.stringify({email:u+'@crewtest.local',password:'pass123',returnSecureToken:true})})).json();
  return {uid:r.localId,tok:r.idToken}; }

(async()=>{
 // ---------- rules: the repo's firestore.rules
 { const r=await fetch(`http://${HOST}/emulator/v1/projects/demo-stockroom:securityRules`,{method:'PUT',headers:H(),body:JSON.stringify({rules:{files:[{name:'firestore.rules',content:fs.readFileSync(process.env.RULES_FILE||FN+'../firestore.rules','utf8')}]}})}); if(!r.ok) throw new Error('could not load rules: '+r.status); }
 // ---------- seed (admin SDK bypasses rules) ----------
 const people = [['xadmin','Ada Admin','admin',''],['xdisp','Dee Dispatch','dispatch',''],['xstaff','Stu Staff','staff',''],['xfm','Fay FieldMgr','fieldmgr',''],
   ['xfa','Fred ForemanA','foreman','cx1'],['xfb','Gus ForemanB','foreman','cx2'],['xla','Lou LabA','labourer','cx1'],['xla2','Lee LabA2','labourer','cx1'],
   ['xlb','Lars LabB','labourer','cx2'],['xta','Tia TempA','temp','cx1'],['xtb','Tom TempB','temp','cx2'],['xoff','Otto Off','labourer','cx1'],['xsub','Sid Sub','sub',''],
   ['xnone','Nia NoCrew','labourer','']];
 const U={};
 for(const [u,name,role,crew] of people){ const a=await account(u); U[u]=a;
   await db.doc('users/'+a.uid).set({name,username:u,role,active:u!=='xoff',crewId:crew,createdAt:1,eulaAt:Date.now(),eulaVersion:99}); }
 await db.doc('crews/cx1').set({name:'Test Crew One',active:true,foremanUid:U.xfa.uid,createdAt:1});
 await db.doc('crews/cx2').set({name:'Test Crew Two',active:true,foremanUid:U.xfb.uid,createdAt:1});
 const full=(o)=>Object.assign({stageId:'',jobId:'JX',jobNumber:'9001',kind:'crew',assigneeUid:'',crewId:'',assigneeName:'',title:'Underpin wall',jobTitle:'',clientName:'Pat Example',
   address:'100 Test Ave, Testville',phone:'613-555-0100',date:'2026-12-14',days:2,instructions:'PRIVATE: gate code 1234',files:[{id:'FX',name:'plan.pdf',kind:'pdf',type:'application/pdf',chunks:1,size:10}],
   lineItems:[{name:'Piers',qty:6,unit:'ea',note:''}],checklistIds:['c1'],checklists:[],blockedBy:'',source:'app',status:'assigned',startedAt:null,doneAt:null,doneNote:'',
   locate:{ticket:'T-1',status:'clear'},locateDocs:[{id:'LX',name:'locate.pdf'}],jobPhotos:[{id:'p1'}],createdAt:1,createdBy:'A',updatedAt:1,updatedBy:'A'},o);
 const A={ c1:full({kind:'crew',crewId:'cx1'}), c2:full({kind:'crew',crewId:'cx2',clientName:'Bo Example',address:'200 Test Ave'}),
   pla:full({kind:'person',assigneeUid:U.xla.uid,clientName:'Personal For Lou'}), pla2:full({kind:'person',assigneeUid:U.xla2.uid,clientName:'Personal For Lee'}),
   pfa:full({kind:'person',assigneeUid:U.xfa.uid,clientName:'Personal For Fred'}), sub:full({kind:'sub',assigneeUid:U.xsub.uid,clientName:'Sub Job'}),
   done:full({kind:'crew',crewId:'cx1',status:'done',clientName:'Finished Job'}), canc:full({kind:'crew',crewId:'cx1',status:'cancelled',clientName:'Cancelled Job'}) };
 for(const c of ['wfAsgSummary','wfSchedCrew']) for(const d of (await db.collection(c).get()).docs) await d.ref.delete();   // start clean
 for(const [k,v] of Object.entries(A)) await db.doc('wfAssignments/ca_'+k).set(v);
 // a stale summary for the cancelled one (as if it was open before) – backfill must remove it
 await db.doc('wfAsgSummary/ca_canc').set({clientName:'x',address:'x',date:'2026-12-14',foremanName:'',crewId:'cx1',assigneeUid:''});
 const S0={date:'2026-12-14',crewName:'',address:'100 Test Ave',note:'PRIVATE schedule note',jobNumber:'9001',customer:'Pat Example',type:'Underpin',lat:45.4,lng:-75.7,geoAddr:'100 Test Ave',geoFail:false,wfStageIds:['s1'],noteFromWf:true,updatedAt:1,updatedBy:'A'};
 await db.doc('schedule/2026-12-14_cx1').set({...S0,crewId:'cx1',crewName:'Test Crew One'});
 await db.doc('schedule/2026-12-14_cx2').set({...S0,crewId:'cx2',crewName:'Test Crew Two',address:'200 Test Ave',customer:'Bo Example'});
 // files & locate sheets, shared to: labourer Lou (uid share), crew cx1, the sub
 await db.doc('wfFileParts/FX_0').set({fileId:'FX',i:0,data:'QUJD'}); await db.doc('wfLocateFiles/LX_0').set({docId:'LX',i:0,data:'QUJD'});
 await db.doc('wfFiles/FX').set({clientId:'',jobId:'JX',name:'plan.pdf'}); await db.doc('wfLocateDocs/LX').set({jobId:'JX',name:'locate.pdf'});
 for(const s of [U.xla.uid+'_FX','crew_cx1_FX',U.xsub.uid+'_FX',U.xla.uid+'_LX','crew_cx1_LX',U.xsub.uid+'_LX']) await db.doc('wfShares/'+s).set({at:1});
 await db.doc('wfAssignPhotos/ph1').set({assignmentId:'ca_c1',assigneeUid:'',crewId:'cx1',byUid:U.xfa.uid,byName:'Fred',at:1,data:'data:image/jpeg;base64,xx',caption:''});
 await db.doc('wfAsgEvents/ev1').set({asgId:'ca_c1',crewId:'cx1',assigneeUid:'',byUid:U.xfa.uid,kind:'start',at:1});
 await db.doc('wfAars/aar1').set({asgId:'ca_c1',crewId:'cx1',foremanUid:U.xfa.uid,happened:'x'});
 await db.doc('punches/pu_la').set({uid:U.xla.uid,crewId:'cx1',status:'closed',date:'2026-12-14'}); await db.doc('punches/pu_la2').set({uid:U.xla2.uid,crewId:'cx1',status:'closed',date:'2026-12-14'});

 // ---------- backfill (the real script, against the emulator) ----------
 const { execFileSync } = require('child_process');
 const env={...process.env,GOOGLE_CLOUD_PROJECT:'demo-stockroom'};
 const dryOut=execFileSync('node',[FN+'backfill-crewview.js','--dry-run'],{env}).toString().trim();
 const sumBeforeReal=(await db.collection('wfAsgSummary').get()).size;
 const realOut=execFileSync('node',[FN+'backfill-crewview.js'],{env}).toString().trim();
 sec('Backfill'); R.push('dry run: '+dryOut.replace(/\n/g,' | ')); R.push('real:    '+realOut.replace(/\n/g,' | '));
 ok('dry run writes nothing (only the 1 stale summary exists)', sumBeforeReal, 1);
 const sums=(await db.collection('wfAsgSummary').get()).docs.filter(d=>d.id.startsWith('ca_')).map(d=>d.id).sort();
 ok('summaries exist for open crew/person work only (not sub, done, cancelled)', sums, ['ca_c1','ca_c2','ca_pfa','ca_pla','ca_pla2']);
 const s1=(await db.doc('wfAsgSummary/ca_c1').get()).data();
 ok('summary has exactly the allowlisted fields', Object.keys(s1).sort(), [...cv.ASG_SUMMARY_FIELDS].sort());
 ok('summary values', s1, {clientName:'Pat Example',address:'100 Test Ave, Testville',date:'2026-12-14',foremanName:'Fred ForemanA',crewId:'cx1',assigneeUid:''});
 const sp=(await db.doc('wfAsgSummary/ca_pla').get()).data(); ok('person summary: crewId empty, foreman from assignee crew', [sp.crewId, sp.assigneeUid===U.xla.uid, sp.foremanName], ['', true, 'Fred ForemanA']);
 const sc=(await db.doc('wfSchedCrew/2026-12-14_cx1').get()).data();
 ok('schedule summary has exactly the allowlisted fields', Object.keys(sc).sort(), [...cv.SCHED_SUMMARY_FIELDS].sort());
 ok('schedule summary leaves out the note', JSON.stringify(sc).includes('PRIVATE'), false);

 const T=Object.fromEntries(Object.entries(U).map(([k,v])=>[k,v.tok]));
 // ---------- admin, dispatch, staff, field manager ----------
 sec('Admin / dispatch / office');
 ok('admin reads full assignment', (await get(T.xadmin,'wfAssignments','ca_c1')).s, 200);
 ok('admin reads a summary', (await get(T.xadmin,'wfAsgSummary','ca_c1')).s, 200);
 ok('admin lists all summaries', await listAll(T.xadmin,'wfAsgSummary'), 200);
 ok('admin reads schedule crew 2', (await get(T.xadmin,'schedule','2026-12-14_cx2')).s, 200);
 ok('dispatch reads schedule crew 1', (await get(T.xdisp,'schedule','2026-12-14_cx1')).s, 200);
 ok('dispatch reads schedule crew 2', (await get(T.xdisp,'schedule','2026-12-14_cx2')).s, 200);
 ok('dispatch lists the whole schedule', await listAll(T.xdisp,'schedule'), 200);
 ok('dispatch cannot read a full crew assignment (unchanged)', (await get(T.xdisp,'wfAssignments','ca_c1')).s, 403);
 ok('dispatch cannot read summaries', (await get(T.xdisp,'wfAsgSummary','ca_c1')).s, 403);
 ok('staff lists the whole schedule', await listAll(T.xstaff,'schedule'), 200);
 ok('field manager lists the whole schedule', await listAll(T.xfm,'schedule'), 200);
 ok('admin cannot write a summary either (server only)', await put(T.xadmin,'wfAsgSummary','ca_c1',{clientName:'x'}), 403);

 // ---------- foremen ----------
 sec('Foremen');
 ok('foreman A reads own crew full assignment', (await get(T.xfa,'wfAssignments','ca_c1')).s, 200);
 ok('foreman A reads own direct assignment', (await get(T.xfa,'wfAssignments','ca_pfa')).s, 200);
 ok('foreman A cannot read crew 2 assignment', (await get(T.xfa,'wfAssignments','ca_c2')).s, 403);
 ok('foreman A cannot read a labourer\'s personal assignment', (await get(T.xfa,'wfAssignments','ca_pla')).s, 403);
 let q=await list(T.xfa,'wfAssignments','crewId','cx1'); ok('foreman A list query crewId==cx1', [q.s, q.ids.filter(i=>i.startsWith('ca_'))], [200,['ca_c1','ca_canc','ca_done']]);
 q=await list(T.xfa,'wfAssignments','assigneeUid',U.xfa.uid); ok('foreman A list query assigneeUid==self', [q.s,q.ids], [200,['ca_pfa']]);
 ok('foreman A list query crewId==cx2 denied', (await list(T.xfa,'wfAssignments','crewId','cx2')).s, 403);
 ok('foreman A reads own crew schedule', (await get(T.xfa,'schedule','2026-12-14_cx1')).s, 200);
 ok('foreman A cannot read crew 2 schedule', (await get(T.xfa,'schedule','2026-12-14_cx2')).s, 403);
 q=await list(T.xfa,'schedule','crewId','cx1'); ok('foreman A schedule list crewId==cx1 (app query)', [q.s,q.n], [200,1]);
 ok('foreman A schedule list of everything denied', await listAll(T.xfa,'schedule'), 403);
 ok('foreman B schedule list crewId==cx1 denied', (await list(T.xfb,'schedule','crewId','cx1')).s, 403);
 ok('foreman cannot read summaries (uses full records)', (await get(T.xfa,'wfAsgSummary','ca_c1')).s, 403);
 ok('foreman A reads crew-shared file part', (await get(T.xfa,'wfFileParts','FX_0')).s, 200);
 ok('foreman A reads crew-shared locate sheet', (await get(T.xfa,'wfLocateFiles','LX_0')).s, 200);
 ok('foreman B cannot read crew 1 file part', (await get(T.xfb,'wfFileParts','FX_0')).s, 403);
 ok('foreman A reads crew photos', (await get(T.xfa,'wfAssignPhotos','ph1')).s, 200);
 ok('foreman A reads crew events', (await get(T.xfa,'wfAsgEvents','ev1')).s, 200);
 ok('foreman A reads crew AAR', (await get(T.xfa,'wfAars','aar1')).s, 200);
 // normal foreman actions
 ok('foreman A starts crew job', await upd(T.xfa,'wfAssignments','ca_c1',{status:'started',startedAt:5,updatedAt:5,updatedBy:'Fred'}), 200);
 ok('foreman A saves drive time', await upd(T.xfa,'wfAssignments','ca_c1',{drive:{min:20,km:15,addr:'100 Test Ave, Testville',from:'shop',at:5}}), 200);
 ok('foreman A marks done', await upd(T.xfa,'wfAssignments','ca_c1',{status:'done',doneAt:6,doneNote:'ok',updatedAt:6,updatedBy:'Fred'}), 200);
 ok('foreman B cannot change crew 1 job', await upd(T.xfb,'wfAssignments','ca_c1',{status:'started',startedAt:7,updatedAt:7,updatedBy:'Gus'}), 403);
 ok('foreman A posts a photo', await put(T.xfa,'wfAssignPhotos','ph2_'+Date.now(),{assignmentId:'ca_c1',assigneeUid:'',crewId:'cx1',byUid:U.xfa.uid,byName:'Fred',at:7,data:'data:x',caption:''}), 200);
 // put back for the crew tests
 await db.doc('wfAssignments/ca_c1').set(A.c1); await cv.syncAsgSummary(db,'ca_c1',A.c1);

 // ---------- subcontractor ----------
 sec('Subcontractor');
 ok('sub reads own assignment', (await get(T.xsub,'wfAssignments','ca_sub')).s, 200);
 q=await list(T.xsub,'wfAssignments','assigneeUid',U.xsub.uid); ok('sub list query assigneeUid==self', [q.s,q.ids], [200,['ca_sub']]);
 ok('sub reads uid-shared file part', (await get(T.xsub,'wfFileParts','FX_0')).s, 200);
 ok('sub reads uid-shared locate sheet', (await get(T.xsub,'wfLocateFiles','LX_0')).s, 200);
 ok('sub starts own job', await upd(T.xsub,'wfAssignments','ca_sub',{status:'started',startedAt:5,updatedAt:5,updatedBy:'Sid'}), 200);
 ok('sub cannot read summaries', (await get(T.xsub,'wfAsgSummary','ca_c1')).s, 403);
 ok('sub cannot read schedule', (await get(T.xsub,'schedule','2026-12-14_cx1')).s, 403);

 // ---------- labourers & temps ----------
 for (const [w,crewmate,other] of [['xla','xla2','xlb'],['xta','xla','xtb']]) {
  const t=T[w], role=w==='xla'?'labourer':'temp'; sec(`${role} on crew 1 (${w})`);
  ok(`${role}: full crew assignment denied`, (await get(t,'wfAssignments','ca_c1')).s, 403);
  ok(`${role}: own crew summary allowed`, (await get(t,'wfAsgSummary','ca_c1')).s, 200);
  ok(`${role}: crew 2 summary denied`, (await get(t,'wfAsgSummary','ca_c2')).s, 403);
  ok(`${role}: crewmate's personal summary denied`, (await get(t,'wfAsgSummary',w==='xla'?'ca_pla2':'ca_pla')).s, 403);
  ok(`${role}: foreman's personal summary denied`, (await get(t,'wfAsgSummary','ca_pfa')).s, 403);
  q=await list(t,'wfAsgSummary','crewId','cx1'); ok(`${role}: app list query crewId==own crew`, [q.s,q.ids.filter(i=>i.startsWith('ca_'))], [200,['ca_c1']]);
  q=await list(t,'wfAsgSummary','assigneeUid',U[w].uid); ok(`${role}: app list query assigneeUid==self`, [q.s,q.ids], [200,w==='xla'?['ca_pla']:[]]);
  ok(`${role}: list query crewId==cx2 denied`, (await list(t,'wfAsgSummary','crewId','cx2')).s, 403);
  ok(`${role}: list query on a crewmate's uid denied`, (await list(t,'wfAsgSummary','assigneeUid',U[crewmate].uid)).s, 403);
  ok(`${role}: list of all summaries denied`, await listAll(t,'wfAsgSummary'), 403);
  ok(`${role}: full list query crewId==cx1 denied`, (await list(t,'wfAssignments','crewId','cx1')).s, 403);
  ok(`${role}: full list query assigneeUid==self denied`, (await list(t,'wfAssignments','assigneeUid',U[w].uid)).s, 403);
  ok(`${role}: full schedule day denied`, (await get(t,'schedule','2026-12-14_cx1')).s, 403);
  ok(`${role}: own crew schedule summary allowed (time clock)`, (await get(t,'wfSchedCrew','2026-12-14_cx1')).s, 200);
  ok(`${role}: crew 2 schedule summary denied`, (await get(t,'wfSchedCrew','2026-12-14_cx2')).s, 403);
  q=await list(t,'wfSchedCrew','crewId','cx1'); ok(`${role}: schedule summary list crewId==own`, [q.s,q.n], [200,1]);
  ok(`${role}: file part denied (crew share)`, (await get(t,'wfFileParts','FX_0')).s, 403);
  ok(`${role}: locate sheet denied (crew share)`, (await get(t,'wfLocateFiles','LX_0')).s, 403);
  ok(`${role}: file record denied`, (await get(t,'wfFiles','FX')).s, 403);
  ok(`${role}: locate record denied`, (await get(t,'wfLocateDocs','LX')).s, 403);
  ok(`${role}: shares denied`, (await get(t,'wfShares','crew_cx1_FX')).s, 403);
  ok(`${role}: assignment photos denied`, (await get(t,'wfAssignPhotos','ph1')).s, 403);
  ok(`${role}: assignment events denied`, (await get(t,'wfAsgEvents','ev1')).s, 403);
  ok(`${role}: AARs denied`, (await get(t,'wfAars','aar1')).s, 403);
  ok(`${role}: post a photo denied`, await put(t,'wfAssignPhotos','ph_'+w,{assignmentId:'ca_c1',assigneeUid:'',crewId:'cx1',byUid:U[w].uid,byName:'x',at:7,data:'data:x',caption:''}), 403);
  ok(`${role}: start the crew job denied`, await upd(t,'wfAssignments','ca_c1',{status:'started',startedAt:5,updatedAt:5,updatedBy:'x'}), 403);
  ok(`${role}: write drive time denied`, await upd(t,'wfAssignments','ca_c1',{drive:{min:1,km:1,addr:'zzz',from:'shop',at:1}}), 403);
  ok(`${role}: create summary denied`, await put(t,'wfAsgSummary','new_'+w,{clientName:'x',address:'x',date:'2026-12-14',foremanName:'',crewId:'cx1',assigneeUid:''}), 403);
  ok(`${role}: update summary denied`, await upd(t,'wfAsgSummary','ca_c1',{clientName:'hacked'}), 403);
  ok(`${role}: delete summary denied`, await del(t,'wfAsgSummary','ca_c1'), 403);
  ok(`${role}: create schedule summary denied`, await put(t,'wfSchedCrew','2026-12-15_cx1',{date:'2026-12-15',crewId:'cx1'}), 403);
  ok(`${role}: update schedule summary denied`, await upd(t,'wfSchedCrew','2026-12-14_cx1',{address:'hacked'}), 403);
  ok(`${role}: delete schedule summary denied`, await del(t,'wfSchedCrew','2026-12-14_cx1'), 403);
  ok(`${role}: write schedule denied`, await upd(t,'schedule','2026-12-14_cx1',{note:'x'}), 403);
 }
 sec('Labourer direct assignment, payroll');
 ok('labourer: own direct assignment summary allowed', (await get(T.xla,'wfAsgSummary','ca_pla')).s, 200);
 ok('labourer: own direct full assignment denied', (await get(T.xla,'wfAssignments','ca_pla')).s, 403);
 ok('labourer: uid-shared file part denied', (await get(T.xla,'wfFileParts','FX_0')).s, 403);
 ok('labourer: uid-shared locate sheet denied', (await get(T.xla,'wfLocateFiles','LX_0')).s, 403);
 ok('labourer: own punch allowed (unchanged)', (await get(T.xla,'punches','pu_la')).s, 200);
 ok('labourer: crewmate punch denied (unchanged)', (await get(T.xla,'punches','pu_la2')).s, 403);
 ok('foreman: crew punch denied (unchanged)', (await get(T.xfa,'punches','pu_la')).s, 403);
 ok('labourer: list all punches denied', await listAll(T.xla,'punches'), 403);
 const sumDoc=(await get(T.xla,'wfAsgSummary','ca_c1')).j;
 ok('what the labourer receives: only allowlisted fields', Object.keys(sumDoc.fields||{}).sort(), [...cv.ASG_SUMMARY_FIELDS].sort());
 ok('what the labourer receives: no phone/instructions/files/locate', /555-0100|PRIVATE|plan\.pdf|T-1|lineItems|jobPhotos/.test(JSON.stringify(sumDoc)), false);

 sec('Crew 2 labourer and temp');
 ok('crew 2 labourer: crew 1 summary denied', (await get(T.xlb,'wfAsgSummary','ca_c1')).s, 403);
 ok('crew 2 labourer: own crew summary allowed', (await get(T.xlb,'wfAsgSummary','ca_c2')).s, 200);
 ok('crew 2 temp: own crew summary allowed', (await get(T.xtb,'wfAsgSummary','ca_c2')).s, 200);
 ok('crew 2 temp: Lou\'s direct summary denied', (await get(T.xtb,'wfAsgSummary','ca_pla')).s, 403);
 ok('crew 2 labourer: crew 1 schedule summary denied', (await get(T.xlb,'wfSchedCrew','2026-12-14_cx1')).s, 403);

 sec('Inactive, no crew, signed out');
 ok('inactive labourer: own crew summary denied', (await get(T.xoff,'wfAsgSummary','ca_c1')).s, 403);
 ok('inactive labourer: list query denied', (await list(T.xoff,'wfAsgSummary','crewId','cx1')).s, 403);
 ok('inactive labourer: schedule summary denied', (await get(T.xoff,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 ok('labourer with no crew: crew summary denied', (await get(T.xnone,'wfAsgSummary','ca_c1')).s, 403);
 ok('labourer with no crew: crewId=="" list query denied', (await list(T.xnone,'wfAsgSummary','crewId','')).s, 403);
 ok('signed out: summary denied', (await get(null,'wfAsgSummary','ca_c1')).s, 403);
 ok('signed out: schedule summary denied', (await get(null,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 ok('signed out: schedule denied', (await get(null,'schedule','2026-12-14_cx1')).s, 403);
 ok('signed out: assignment denied', (await get(null,'wfAssignments','ca_c1')).s, 403);
 ok('signed out: summary write denied', await put(null,'wfAsgSummary','zz',{crewId:'cx1'}), 403);
 // deactivating a user takes effect at once
 await db.doc('users/'+U.xla2.uid).update({active:false});
 ok('labourer deactivated mid-way loses the summary', (await get(T.xla2,'wfAsgSummary','ca_c1')).s, 403);
 await db.doc('users/'+U.xla2.uid).update({active:true});
 // moving a labourer to another crew
 await db.doc('users/'+U.xla2.uid).update({crewId:'cx2'});
 ok('labourer moved to crew 2: crew 1 summary denied', (await get(T.xla2,'wfAsgSummary','ca_c1')).s, 403);
 ok('labourer moved to crew 2: crew 2 summary allowed', (await get(T.xla2,'wfAsgSummary','ca_c2')).s, 200);
 await db.doc('users/'+U.xla2.uid).update({crewId:'cx1'});

 // ---------- reassignment / cancel / delete (the trusted writer) ----------
 sec('Reassign, cancel, delete (summary writer)');
 const moved={...A.c1,crewId:'cx2'}; await db.doc('wfAssignments/ca_c1').set(moved); await cv.syncAsgSummary(db,'ca_c1',moved);
 ok('after crew 1 -> crew 2: crew 1 labourer denied', (await get(T.xla,'wfAsgSummary','ca_c1')).s, 403);
 ok('after crew 1 -> crew 2: crew 1 temp denied', (await get(T.xta,'wfAsgSummary','ca_c1')).s, 403);
 ok('after crew 1 -> crew 2: crew 1 list no longer returns it', (await list(T.xla,'wfAsgSummary','crewId','cx1')).ids.includes('ca_c1'), false);
 ok('after crew 1 -> crew 2: crew 2 labourer allowed', (await get(T.xlb,'wfAsgSummary','ca_c1')).s, 200);
 ok('after crew 1 -> crew 2: foreman shown is crew 2\'s', (await db.doc('wfAsgSummary/ca_c1').get()).get('foremanName'), 'Gus ForemanB');
 ok('after crew 1 -> crew 2: foreman A loses the full record', (await get(T.xfa,'wfAssignments','ca_c1')).s, 403);
 const toPerson={...A.c1,kind:'person',crewId:'',assigneeUid:U.xla2.uid}; await db.doc('wfAssignments/ca_c1').set(toPerson); await cv.syncAsgSummary(db,'ca_c1',toPerson);
 ok('crew job -> one person: crew 2 labourer denied', (await get(T.xlb,'wfAsgSummary','ca_c1')).s, 403);
 ok('crew job -> one person: that person\'s crewmate (Lou) denied', (await get(T.xla,'wfAsgSummary','ca_c1')).s, 403);
 ok('crew job -> one person: the person (Lee) allowed', (await get(T.xla2,'wfAsgSummary','ca_c1')).s, 200);
 const toLou={...toPerson,assigneeUid:U.xla.uid}; await cv.syncAsgSummary(db,'ca_c1',toLou);
 ok('person -> another person: former assignee denied', (await get(T.xla2,'wfAsgSummary','ca_c1')).s, 403);
 ok('person -> another person: new assignee allowed', (await get(T.xla,'wfAsgSummary','ca_c1')).s, 200);
 const toSub={...A.c1,kind:'sub',crewId:'',assigneeUid:U.xsub.uid}; await cv.syncAsgSummary(db,'ca_c1',toSub);
 ok('-> subcontractor: summary removed', (await db.doc('wfAsgSummary/ca_c1').get()).exists, false);
 await cv.syncAsgSummary(db,'ca_c1',A.c1); ok('back to crew 1: summary back', (await get(T.xla,'wfAsgSummary','ca_c1')).s, 200);
 await cv.syncAsgSummary(db,'ca_c1',{...A.c1,status:'cancelled'}); ok('cancelled: summary removed', (await db.doc('wfAsgSummary/ca_c1').get()).exists, false);
 await cv.syncAsgSummary(db,'ca_c1',A.c1); await cv.syncAsgSummary(db,'ca_c1',{...A.c1,status:'done'}); ok('done: summary removed', (await db.doc('wfAsgSummary/ca_c1').get()).exists, false);
 await cv.syncAsgSummary(db,'ca_c1',A.c1); await cv.syncAsgSummary(db,'ca_c1',null); ok('deleted: summary removed', (await db.doc('wfAsgSummary/ca_c1').get()).exists, false);
 await cv.syncSchedSummary(db,'2026-12-14_cx1',{...S0,crewId:'cx2'});
 ok('schedule day moved to crew 2: crew 1 labourer denied', (await get(T.xla,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 await cv.syncSchedSummary(db,'2026-12-14_cx1',null); ok('schedule day deleted: summary removed', (await db.doc('wfSchedCrew/2026-12-14_cx1').get()).exists, false);
 // extra fields on the source never reach the summary
 const s9=cv.asgSummaryFor({...A.c1,secret:'zzz',price:99,clientName:'  '.repeat(3)+'A'.repeat(500)},'F');
 ok('writer drops unknown fields and caps lengths', [Object.keys(s9).sort().join(), s9.clientName.length], [[...cv.ASG_SUMMARY_FIELDS].sort().join(), 120]);
 // restore
 await db.doc('wfAssignments/ca_c1').set(A.c1); await cv.syncAsgSummary(db,'ca_c1',A.c1); await cv.syncSchedSummary(db,'2026-12-14_cx1',{...S0,crewId:'cx1'});

 // ---------- v129: lent for the day (wfRoster, v213)
 sec('Lent for the day (wfRoster)');
 await cv.syncSchedSummary(db,'2026-12-15_cx1',{...S0,date:'2026-12-15',crewId:'cx1'}); await db.doc('schedule/2026-12-15_cx1').set({...S0,date:'2026-12-15',crewId:'cx1'});
 ok('crew 2 labourer, not lent: crew 1 day summary denied', (await get(T.xlb,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 ok('labourer cannot lend himself (roster write denied)', await put(T.xlb,'wfRoster','2026-12-14_'+U.xlb.uid,{date:'2026-12-14',uid:U.xlb.uid,name:'Lars',fromCrewId:'cx2',toCrewId:'cx1',toCrewName:'x',byUid:U.xlb.uid,byName:'x',at:1}), 403);
 await db.doc('wfRoster/2026-12-14_'+U.xlb.uid).set({date:'2026-12-14',uid:U.xlb.uid,name:'Lars LabB',fromCrewId:'cx2',toCrewId:'cx1',toCrewName:'Test Crew One',byUid:U.xadmin.uid,byName:'Ada',at:1});
 await db.doc('wfRoster/2026-12-14_'+U.xfb.uid).set({date:'2026-12-14',uid:U.xfb.uid,name:'Gus ForemanB',fromCrewId:'cx2',toCrewId:'cx1',toCrewName:'Test Crew One',byUid:U.xadmin.uid,byName:'Ada',at:1});
 ok('lent labourer reads his own roster row', (await get(T.xlb,'wfRoster','2026-12-14_'+U.xlb.uid)).s, 200);
 ok('lent labourer: the crew he is lent to, that day: summary allowed (time clock)', (await get(T.xlb,'wfSchedCrew','2026-12-14_cx1')).s, 200);
 ok('lent labourer: that crew on another day: denied', (await get(T.xlb,'wfSchedCrew','2026-12-15_cx1')).s, 403);
 ok('lent labourer: still not the full schedule day', (await get(T.xlb,'schedule','2026-12-14_cx1')).s, 403);
 ok('lent labourer: own crew day still allowed', (await get(T.xlb,'wfSchedCrew','2026-12-14_cx2')).s, 200);
 ok('lent labourer: crew 1 assignments still not readable', (await get(T.xlb,'wfAssignments','ca_c1')).s, 403);
 ok('lent foreman: the crew he is lent to, that day: schedule allowed', (await get(T.xfb,'schedule','2026-12-14_cx1')).s, 200);
 ok('lent foreman: that crew on another day: denied', (await get(T.xfb,'schedule','2026-12-15_cx1')).s, 403);
 ok('lent foreman: own crew list still works', (await list(T.xfb,'schedule','crewId','cx2')).s, 200);
 ok('someone else lent does not open it for crew 2 temp', (await get(T.xtb,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 await db.doc('wfRoster/2026-12-14_'+U.xlb.uid).delete(); await db.doc('wfRoster/2026-12-14_'+U.xfb.uid).delete();
 ok('lending removed: labourer denied again', (await get(T.xlb,'wfSchedCrew','2026-12-14_cx1')).s, 403);
 ok('lending removed: foreman denied again', (await get(T.xfb,'schedule','2026-12-14_cx1')).s, 403);
 await db.doc('wfSchedCrew/2026-12-15_cx1').delete(); await db.doc('schedule/2026-12-15_cx1').delete();

 console.log(R.join('\n')); console.log(`\n${R.filter(x=>x.startsWith('PASS')).length} passed, ${fails} failed`);
 process.exit(fails?1:0);
})().catch(e=>{console.error(e);process.exit(2);});
