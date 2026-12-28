const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
const p=require("../public/electron/e2ee/protocol"),m=require("../public/electron/e2ee/membership");

// Edits split by encoded size (#117.5): an outbox row holds the changes, the versions they were
// made on and, once signed, the record, all under the 1 MiB encoding limit, so an edit of twelve
// tasks with a 10,000-character Korean memo (30 KB each) could be saved but never signed and sent.
// Synthetic vault, keys and server only.
const MEMO="가".repeat(10000),oid=n=>n.toString(16).padStart(32,"0");
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-draft-size-"));
 const store=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,2),scope:{environment:"development",accountId:"fixture",vaultId:"vault"},create:true});
 const device=await p.createDevice(),body={schema:1,vaultId:"vault",recoveryKey:Buffer.alloc(32,1),owner:{id:"owner",role:"write",canAuthorizeDevices:true,signingKey:device.signing.publicKey,encryptionKey:device.encryption.publicKey}};
 const genesis={body,signature:await p.sign(device.signing.privateKey,"genesis",body)},state=await m.verifyGenesis(genesis,p.fingerprint(body));
 const context={device,state,deviceId:"owner",epoch:"1",key:Buffer.alloc(32,3)};
 const replica=new EncryptedReplica(store,{vaultId:"vault",epoch:"1",deviceId:"owner"});
 const {MembershipHistory}=require("../public/electron/e2ee/readProtocol"),{EncryptedSynchronizer}=require("../public/electron/e2ee/synchronize");
 const history=await new MembershipHistory(genesis,p.fingerprint(body)).initialize(),accepted=[],sizes=[];
 const transport={
  membership:async()=>({head:{vaultId:"vault",revision:0,digest:history.current.head},genesis:p.encode(genesis).toString("base64"),records:[],next:0,more:false}),
  // 32 changes or 4 MiB a page, like the server.
  pull:async proof=>{
   const {after,until}=proof.body.parameters,target=until==="0"?String(accepted.length):until,changes=[];let size=0;
   for(const change of accepted.slice(Number(after),Number(target))){const raw=change.record.length*3/4;if(changes.length===32||(size&&size+raw>4*p.MAX_BYTES))break;changes.push(change);size+=raw;}
   const next=String(Number(after)+changes.length);return {until:target,next,more:next!==target,changes};
  },
  push:async record=>{
   const raw=p.encode(record);assert.ok(raw.length<=p.MAX_BYTES,"the server takes 1 MiB at most");sizes.push(raw.length);
   const result={seq:String(accepted.length+1),versions:Object.fromEntries(record.body.operations.map(op=>[op.objectId,String(BigInt(op.baseVersion)+1n)]))};
   accepted.push({record:raw.toString("base64"),result});return result;
  }
 };
 const engine=new EncryptedSynchronizer({replica,history,device,deviceId:"owner",epoch:"1",keyForGeneration:async()=>context.key,transport});
 t.after(()=>{engine.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
 return {store,replica,context,engine,transport,accepted,sizes,app:new ApplicationAdapter(replica)};
}
const row=(n,fields={})=>({entityType:"task",entityId:"t"+n,operation:"upsert",version:"1",
 fields:{title:"T"+n,memo:MEMO,done:false,done_at:0,due_date:0,repeat_period:"",repeat_start_at:0,recurrence_generation:"0",created_at:1,updated_at:1,sort_rank:String(n+1),...fields}});
const object=(n,value,version="1")=>({objectId:oid(n),baseVersion:String(BigInt(version)-1n),version,deleted:false,fields:[{slot:0,value}]});
// Rows already on the server and on this device.
function seed(f,rows){rows.forEach((value,n)=>{const item=object(n,value);f.store.put("confirmed",item.objectId,item);f.store.put("visible",item.objectId,{...item,pending:false});});}
const edit=(n,value,baseVersion="1")=>({objectId:oid(n),baseVersion,deleted:false,fields:[{slot:0,value}]});
const removal=(n,baseVersion="1")=>({objectId:oid(n),baseVersion,deleted:true,fields:[]});
const drafts=f=>f.replica.pending().map(item=>item.value.changes);
const keptBases=f=>f.store.entries("recovery","",256).filter(item=>item.id.startsWith("$draft-bases-"));
// Each later draft repeats a row of the draft before it, on that draft's result.
function linked(list){
 for(let i=1;i<list.length;i++)
  assert.ok(list[i].some(next=>list[i-1].some(old=>old.objectId===next.objectId&&BigInt(next.baseVersion)===BigInt(old.baseVersion)+1n)),"draft "+i+" follows the one before");
}

test("moving a task among many with long memos can be sent (one structural edit, not a composite)",async t=>{
 // The ranks leave no room at the front, so the move also rewrites its neighbours.
 for(const count of [12,18,40]){
  const f=await fixture(t);seed(f,Array.from({length:count},(_,n)=>row(n)));
  f.app.mutate("task/updateTaskOrder",["t"+(count-1),"t0",false]);
  const order=f.app.lists().tasks.map(task=>task.tid);
  assert.equal(order[0],"t"+(count-1));
  const status=await f.engine.run();
  assert.deepEqual([status.pending,status.conflicts],[0,0],count+" tasks");
  assert.deepEqual(f.app.lists().tasks.map(task=>task.tid),order);
  assert.ok(f.app.lists().tasks.every(task=>task.memo===MEMO));
 }
});

test("a composite over many long rows is split by size and reaches the server",async t=>{
 // 20: more than one signed draft holds. 40: more than one local save held before.
 for(const count of [20,40]){
  const f=await fixture(t);
  f.app.mutate("task/addTask",[{tid:"src",title:"Source",memo:MEMO}]);
  for(let i=0;i<count;i++)f.app.mutate("task/createSubtask",[{sid:"s"+i,title:MEMO+i,created_at:i+1},"src"]);
  await f.engine.run();
  f.app.mutate("task/duplicateTask",["src",{tid:"copy"}]);
  linked(drafts(f));
  const status=await f.engine.run();
  assert.deepEqual([status.pending,status.conflicts],[0,0],count+" subtasks");
  assert.deepEqual(f.app.lists().subtasks.filter(item=>item.tid==="copy").map(item=>item.title),Array.from({length:count},(_,i)=>MEMO+i));
 }
});

test("deleting a category with its tasks counts the versions kept for a conflict, not only what is sent",async t=>{
 const f=await fixture(t),count=40;
 f.app.mutate("category/createCategory",[{cid:"diary",title:"Diary",secret:true}]);
 for(let i=0;i<count;i++)f.app.mutate("task/addTask",[{tid:"t"+i,title:"T"+i,memo:MEMO,categories:["diary"]}]);
 await f.engine.run();
 f.app.mutate("category/deleteCategoryWithTasks",["diary"]);
 const list=drafts(f),all=list.flat();
 assert.ok(list.length>1);linked(list);
 // The category goes last; each task goes in one draft with its relation (splitOrder.test.cjs).
 assert.equal(all.at(-1).deleted,true);
 assert.ok(list.every((changes,i)=>changes.filter(change=>change.deleted).length===changes.filter(change=>!change.deleted).length-(i?1:0)+(i===list.length-1?1:0)));
 assert.equal(all.filter(change=>change.deleted).length,count+1);
 const status=await f.engine.run();
 assert.deepEqual([status.pending,status.conflicts],[0,0]);
 assert.deepEqual([f.app.lists().tasks,f.app.lists().categories,f.app.lists().relations],[[],[],[]]);
});

test("the split measures encoded bytes: Korean rows take three times the room of ASCII ones",async t=>{
 const parts=async memo=>{
  const f=await fixture(t);seed(f,Array.from({length:60},(_,n)=>row(n,{memo})));
  const ids=f.replica.enqueueSplit(Array.from({length:60},(_,n)=>edit(n,row(n,{memo,done:true}))));
  assert.equal(ids.length,f.replica.pending().length);linked(drafts(f));
  // Every signed draft keeps its bases in its row, with room for the marks of a review.
  const push=f.transport.push;
  f.transport.push=async record=>{
   const saved=f.store.get("outbox",record.body.mutationId);assert.ok(Array.isArray(saved.bases));
   assert.ok(p.encode({...saved,status:"conflict",reviewReason:"STALE_SIGNED_REQUEST",autoRebaseFailed:true}).length<p.MAX_BYTES-2048);
   return push(record);
  };
  assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);assert.equal(f.accepted.length,ids.length);
  return ids.length;
 };
 const korean=await parts("가".repeat(10000)),ascii=await parts("x".repeat(10000));
 assert.equal(korean,6);assert.equal(ascii,2);
});

test("small edits stay in one draft; 100 changes stay the limit; the smallest row is the one repeated",async t=>{
 const small=(n,fields)=>row(n,{memo:n===70?"":"a short memo",...fields}),all=Array.from({length:130},(_,n)=>small(n));
 const f=await fixture(t);seed(f,all);
 assert.equal(f.replica.enqueueSplit(Array.from({length:100},(_,n)=>edit(n,small(n,{done:true})))).length,1);
 const g=await fixture(t);seed(g,all);
 g.replica.enqueueSplit([...Array.from({length:129},(_,n)=>edit(n+1,small(n+1,{done:true}))),removal(0)]);
 const [first,second]=drafts(g);
 assert.equal(first.length,100);assert.equal(second.length,31);
 assert.deepEqual([second[0].objectId,second[0].baseVersion],[oid(70),"2"]);
 assert.equal(first.some(change=>change.deleted),false);assert.equal(second.at(-1).deleted,true);
});

test("a structural edit over 100 rows is still refused whole",async t=>{
 const f=await fixture(t);
 f.app.mutate("task/addTask",[{tid:"big",title:"Big"}]);
 for(let i=0;i<120;i++)f.app.mutate("task/createSubtask",[{sid:"s"+i,title:"S"},"big"]);
 const before=f.replica.pending().length;
 assert.throws(()=>f.app.mutate("task/deleteTask",["big"]),/INVALID_DRAFT/);
 assert.equal(f.replica.pending().length,before);assert.equal(f.app.lists().tasks.length,1);
});

test("a conflict on the first of several drafts keeps their order and both devices' edits",async t=>{
 const f=await fixture(t),count=30,push=f.transport.push;
 seed(f,[...Array.from({length:count},(_,n)=>row(n)),row(count,{memo:""})]);
 const ids=f.replica.enqueueSplit([...Array.from({length:count},(_,n)=>edit(n,row(n,{done:true}))),removal(count)]);
 assert.ok(ids.length>=3);
 const sent=[];let conflicts=0;
 f.transport.push=async record=>{
  if(record.body.mutationId===ids[0]){conflicts++;f.store.put("confirmed",oid(0),object(0,row(0,{title:"other device",memo:"가".repeat(9000)}),"2"));throw Error("OBJECT_CONFLICT");}
  sent.push(...record.body.operations);return push(record);
 };
 const status=await f.engine.run();
 assert.equal(conflicts,1);assert.deepEqual([status.pending,status.conflicts],[0,0]);
 const merged=f.store.get("confirmed",oid(0)).fields[0].value.fields;
 assert.deepEqual([merged.title,merged.memo.length,merged.done],["other device",9000,true]);
 for(let n=1;n<count;n++)assert.equal(f.store.get("confirmed",oid(n)).fields[0].value.fields.done,true);
 assert.equal(sent.at(-1).objectId,oid(count));assert.equal(sent.at(-1).deleted,true);
 assert.equal(sent.filter(op=>op.deleted).length,1);
});

test("a rebase that makes a draft too large splits it instead of holding it for review",async t=>{
 const f=await fixture(t),count=40,push=f.transport.push;
 seed(f,Array.from({length:count},(_,n)=>row(n,{memo:""})));
 const id=f.replica.enqueue(Array.from({length:count},(_,n)=>edit(n,row(n,{memo:"",done:true}))));
 // Meanwhile another device wrote a long memo on every one of them.
 f.transport.push=async record=>{
  if(record.body.mutationId!==id)return push(record);
  for(let n=0;n<count;n++)f.store.put("confirmed",oid(n),object(n,row(n),"2"));
  throw Error("OBJECT_CONFLICT");
 };
 const status=await f.engine.run();
 assert.deepEqual([status.pending,status.conflicts],[0,0]);assert.ok(f.accepted.length>1);
 for(let n=0;n<count;n++){const {memo,done}=f.store.get("confirmed",oid(n)).fields[0].value.fields;assert.deepEqual([memo.length,done],[10000,true]);}
});

test("one row over a third of the limit is sent with its base kept apart, and still merges after a conflict",async t=>{
 const huge="가".repeat(150000);// 450 KB; written before the memo limit
 const f=await fixture(t);seed(f,[row(0,{memo:huge}),row(1)]);
 f.app.mutate("task/updateTaskDone",["t0",true]);f.app.mutate("task/updateTaskTitle",["t1","after"]);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 assert.deepEqual(f.app.lists().tasks.map(task=>[task.title,task.done,task.memo.length]),[["T0",true,150000],["after",false,10000]]);
 assert.deepEqual(keptBases(f),[]);
 // The same with a conflict: the kept base decides what this device changed.
 const g=await fixture(t),push=g.transport.push;seed(g,[row(0,{memo:huge})]);
 g.app.mutate("task/updateTaskDone",["t0",true]);
 const id=g.replica.pending()[0].id;
 g.transport.push=async record=>{
  if(record.body.mutationId!==id)return push(record);
  assert.equal(g.store.get("outbox",id).bases,undefined);assert.equal(keptBases(g).length,1);
  g.store.put("confirmed",oid(0),object(0,row(0,{memo:huge,title:"other device"}),"2"));throw Error("OBJECT_CONFLICT");
 };
 assert.deepEqual(await g.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 const {title,done}=g.store.get("confirmed",oid(0)).fields[0].value.fields;
 assert.deepEqual([title,done],["other device",true]);assert.deepEqual(keptBases(g),[]);
});

test("a huge row inside a split edit goes in a draft of its own",async t=>{
 const f=await fixture(t),huge="가".repeat(130000);
 seed(f,Array.from({length:25},(_,n)=>row(n,n===12?{memo:huge}:n===3?{memo:""}:{})));
 f.replica.enqueueSplit(Array.from({length:25},(_,n)=>edit(n,row(n,{done:true,...(n===12?{memo:huge}:n===3?{memo:""}:{})}))));
 const list=drafts(f),alone=list.findIndex(changes=>changes.some(change=>change.objectId===oid(12)));
 assert.equal(list[alone].length,1);
 // The drafts around it keep following each other through the smallest row.
 assert.equal(list[alone+1][0].objectId,oid(3));linked(list.filter((_,i)=>i!==alone));
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 for(let n=0;n<25;n++)assert.equal(f.store.get("confirmed",oid(n)).fields[0].value.fields.done,true);
});

test("an edit that can never be sent is refused before anything is saved, alone or among others",async t=>{
 const f=await fixture(t),never="가".repeat(180000);// 540 KB: signed and plain copies pass 1 MiB
 seed(f,Array.from({length:30},(_,n)=>row(n)));
 const visible=()=>f.store.entries("visible","",256).map(item=>[item.id,item.value.version]),before=visible();
 assert.throws(()=>f.app.mutate("task/updateTaskMemo",["t0",never]),/ENCODING_SIZE/);
 assert.throws(()=>f.app.mutate("task/addTask",[{tid:"new",title:"New",memo:never}]),/ENCODING_SIZE/);
 // The drafts queued before it in the same edit go away with it.
 assert.throws(()=>f.replica.enqueueSplit(Array.from({length:30},(_,n)=>edit(n,row(n,n===29?{memo:never}:{done:true})))),/ENCODING_SIZE/);
 assert.deepEqual([f.replica.pending().length,visible()],[0,before]);
 assert.equal(f.store.get("confirmed","$sync-state").counter,"0");
 // Sync goes on, and the task can still be edited.
 f.app.mutate("task/updateTaskTitle",["t0","still works"]);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
});

test("an oversized draft queued by an older version is sent by the next sync, with the edits after it",async t=>{
 const f=await fixture(t);seed(f,Array.from({length:17},(_,n)=>row(n)));
 // As 2.7.0 queued it: one draft that fits unsigned (17 rows) but not signed.
 const id=f.replica.enqueue(Array.from({length:17},(_,n)=>edit(n,row(n,{done:true}))));
 f.replica.enqueue([edit(0,row(0,{done:true,title:"later"}),"2")]);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 assert.equal(f.accepted.length,2);assert.equal(p.decode(Buffer.from(f.accepted[0].record,"base64")).body.mutationId,id);
 assert.equal(f.store.get("confirmed",oid(0)).fields[0].value.fields.title,"later");
 assert.deepEqual(keptBases(f),[]);
});

// An old draft whose changes alone pass half the limit cannot be signed as it is (enqueue refuses
// it now), so it is written the way an older version saved it.
function oldDraft(f,changes,id=changes[0].objectId.replace(/^./,"f")){
 const meta=f.store.get("confirmed","$sync-state"),counter=String(BigInt(meta.counter)+1n);
 f.store.put("confirmed","$sync-state",{...meta,counter});
 f.store.put("outbox",id,{status:"draft",counter,changes,bases:changes.map(change=>({objectId:change.objectId,value:null}))});
 for(const change of changes)f.store.put("visible",change.objectId,{...change,version:"1",pending:true});
 return id;
}
test("an old draft too large to sign is queued again in parts; one that cannot be cut waits for review and blocks nothing",async t=>{
 const f=await fixture(t);
 oldDraft(f,Array.from({length:30},(_,n)=>edit(n,row(n),"0")));
 f.app.mutate("task/updateTaskTitle",["t0","later"]);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 assert.ok(f.accepted.length>1);
 assert.deepEqual(f.app.lists().tasks.map(task=>[task.title,task.memo.length]),Array.from({length:30},(_,n)=>[n?"T"+n:"later",10000]));
 const g=await fixture(t),id=oldDraft(g,[edit(1,row(1,{memo:"가".repeat(250000)}),"0")]);
 g.app.mutate("task/addTask",[{tid:"other",title:"Other"}]);
 const status=await g.engine.run();
 assert.equal(status.conflicts,1);assert.equal(status.pending,1);
 assert.equal(g.store.get("outbox",id).status,"conflict");
 // The other task reached the server, and the held edit is still here in full.
 assert.ok(g.store.entries("confirmed").some(item=>item.value.fields?.[0]?.value.entityId==="other"));
 assert.equal(g.store.get("outbox",id).changes[0].fields[0].value.fields.memo.length,250000);
 assert.equal((await g.engine.run()).conflicts,1);
});

test("any number of old drafts too large to sign goes out in one sync, and does not hold up the edits behind them",async t=>{
 const f=await fixture(t);
 for(let i=0;i<6;i++)oldDraft(f,Array.from({length:18},(_,n)=>edit(100*i+n,row(100*i+n),"0")));
 f.app.mutate("task/addTask",[{tid:"after",title:"After"}]);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 assert.equal(f.app.lists().tasks.length,6*18+1);
});

test("re-encryption of tasks with long memos does not block the sync",async t=>{
 const f=await fixture(t),job=require("../public/electron/e2ee/reencryption");
 for(let n=0;n<15;n++)f.app.mutate("task/addTask",[{tid:"t"+n,title:"T"+n,memo:MEMO}]);
 await f.engine.run();
 const authority=()=>f.store.put("recovery","$last-sync-authority",{epoch:"1",keyGeneration:1,cursor:f.replica.cursor(),head:f.context.state.head});
 authority();job.execute(f.replica,"start",{confirmed:true});job.advance(f.replica);
 assert.deepEqual(await f.engine.run().then(s=>[s.pending,s.conflicts]),[0,0]);
 authority();job.advance(f.replica);
 assert.equal(job.execute(f.replica,"status").phase,"DONE");
});
