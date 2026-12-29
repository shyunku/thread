// What the vault keeps for AI apps and how their calls run on it (#117, electron/agent/agentVault.js):
// the real workspace service, an encrypted store in a temporary folder, an in-memory server and a
// synthetic account.
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{EventEmitter}=require("node:events"),{createHash}=require("node:crypto");
const {VaultWorkspaceService}=require("../public/electron/e2ee/workspaceService"),routing=require("../public/electron/e2ee/applicationRouting");
const {AgentVault}=require("../public/electron/agent/agentVault"),{agent}=require("./agentWorld.cjs"),{twoDevices}=require("./twoDevices.cjs");
const p=require("../public/electron/e2ee/protocol"),owner=require("../public/electron/e2ee/ownerIdentity");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const NOW=new Date(2026,11,28,14,30).getTime(),DAY=86400000,ID="A".repeat(22),OTHER="b".repeat(22);
const row=(more={})=>({id:ID,name:"Claude Code",app:"claude",read:true,write:true,delete:true,grants:[],ask:true,createdAt:NOW,lastUsedAt:null,client:null,...more});
const code=message=>error=>error.message===message,refusal=wanted=>error=>error.agent?.error===wanted;
// How many changes the user can still take back, however short the list is.
const undoable=(vault,now)=>vault.activity({now,limit:1}).undoable;

// An open vault of the account "fixture". edit: what the user does in the window; ask: a checked
// call of an AI app that reads; change: one that changes something.
async function workspace(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-agent-vault-")),window=new EventEmitter(),power=new EventEmitter(),events=[],accepted=[];
 window.webContents=new EventEmitter();power.getSystemIdleTime=()=>0;
 const deps={enabled:true,baseDirectory:dir,environment:"development",getAccount:()=>"fixture",getWindow:()=>window,powerMonitor:power,
  protector:{protect:key=>Buffer.from(key),unprotect:bytes=>Buffer.from(bytes)},osAuth:{availability:async()=>true,verify:async()=>true},notify:()=>{}};
 const group={userService:{setCurrent:()=>{}},ipcService:{sender:(...event)=>events.push(event)}};
 const w={dir,deps,events,accepted,clock:NOW,fell:0,runs:[]};
 // A start of the app on the same folder.
 w.start=()=>{
  const s=w.s=new VaultWorkspaceService(deps);w.vault=new AgentVault(s);
  s.agentService=()=>({rowsChanged:()=>{if(w.vault.keepGrants())w.fell++;}});
  s.inject(group);
  const sync=s.syncEncrypted.bind(s);s.syncEncrypted=()=>{const run=sync();w.runs.push(run);return run;};
  return s;
 };
 t.after(()=>{w.s.reset();fs.rmSync(dir,{recursive:true,force:true});});
 const s=w.start();
 await s.create("synthetic test password");await s.unlock("os");
 await s.context().controller.use(async store=>{await owner.prepareOwner(store);const kit=owner.recoveryMaterial(store);await owner.confirmOwnerRecovery(store,kit.code,kit.bytes);});
 const saved=s.context().controller.use(store=>store.get("recovery","$owner-identity")),vaultId=s.context().controller.use(store=>store.scope().vaultId);
 deps.transport={
  accountStatus:async()=>({vaultId,accountMode:"e2ee",vaultMode:"active",epoch:"1",revision:0,keyGeneration:1,head:saved.fingerprint}),
  membership:async()=>({genesis:p.encode(saved.genesis).toString("base64"),head:{vaultId,revision:0,digest:saved.fingerprint},records:[],next:0,more:false}),
  snapshot:async()=>({id:"00000000-0000-0000-0000-000000000001",epoch:"1",seq:"0",membershipHead:saved.fingerprint,count:0,digest:createHash("sha256").digest("hex")}),
  snapshotPage:async()=>({objects:[],next:"",more:false}),
  pull:async proof=>{const target=proof.body.parameters.until==="0"?String(accepted.length):proof.body.parameters.until;return {changes:accepted.slice(Number(proof.body.parameters.after),Number(target)),next:target,until:target,more:false};},
  push:async record=>{const result={seq:String(accepted.length+1),versions:Object.fromEntries(record.body.operations.map(op=>[op.objectId,String(BigInt(op.baseVersion)+1n)]))};accepted.push({record:p.encode(record).toString("base64"),result});return result;},
 };
 w.settle=async()=>{for(let seen=-1;seen!==w.runs.length;){seen=w.runs.length;await Promise.allSettled(w.runs);await wait(60);}};
 assert.deepEqual(await s.bootstrap("fixture"),{mode:"E2EE"});await w.settle();
 let number=0;
 w.edit=async(topic,...args)=>{const reqId="e"+ ++number;await w.s.interceptApplication(topic,reqId,args);const reply=events.find(event=>event[1]===reqId);assert.equal(reply[2],true,topic+" "+JSON.stringify(reply[3]));};
 w.use=work=>w.s.active.controller.use(work);
 w.lists=()=>routing.withAdapter(w.s,w.s.active,adapter=>adapter.lists());
 w.pending=()=>w.use(store=>store.entries("outbox").length);
 w.agentRows=()=>w.use(store=>store.entries("agent","",256));
 w.ask=(tool,args={},id=ID)=>w.vault.read(id,tool,agent.check(tool,args),w.clock+=1000).reply;
 w.change=(tool,args,{id=ID,...more}={})=>w.vault.change(id,tool,agent.check(tool,args),{now:w.clock+=1000,...more});
 return w;
}
// A sync that hangs: the vault stays busy until release().
function hold(w){let release;const held=new Promise(resolve=>{release=resolve;}),push=w.deps.transport.push;w.deps.transport.push=async record=>{await held;return push(record);};return ()=>{w.deps.transport.push=push;release();};}

test("connections: exactly their fields, newest first, at most 20, removed without their records",{timeout:30000},async t=>{
 const w=await workspace(t),{vault}=w;
 assert.deepEqual(vault.connections(),[]);assert.equal(vault.connection(ID),null);assert.equal(vault.connection("../x"),null);assert.equal(vault.connection(undefined),null);
 assert.deepEqual(vault.putConnection({...row({name:"  Claude\n Code "}),limited:5,full:false}),row());
 assert.deepEqual(vault.connection(ID),row());
 for(const bad of [{id:"-"+"A".repeat(21)},{id:"short"},{name:""},{name:"x".repeat(41)},{name:" \u200b "},{app:"cursor"},{read:1},{read:false,write:false},{read:false,delete:true},{ask:undefined},{grants:"S"},{grants:[1]},{createdAt:null},{lastUsedAt:-1},{client:"x"}])
  assert.throws(()=>vault.putConnection(row(bad)),code("INVALID_AGENT_INPUT"),JSON.stringify(bad));
 for(let i=1;i<20;i++)vault.putConnection(row({id:"c"+String(i).padStart(21,"0"),createdAt:NOW+i}));
 assert.throws(()=>vault.putConnection(row({id:OTHER})),code("AGENT_TOO_MANY"));
 assert.equal(vault.putConnection(row({name:"Renamed"})).name,"Renamed","one that is there can still change");
 const list=vault.connections();assert.equal(list.length,20);assert.deepEqual([list[0].createdAt,list[19].id],[NOW+19,ID]);
 // Used: once a minute, and at once when the AI app calls itself something else.
 assert.equal(vault.touch("c"+"9".repeat(21),{now:NOW}),null);
 assert.deepEqual(vault.touch(ID,{now:NOW}).lastUsedAt,NOW);
 assert.equal(vault.touch(ID,{now:NOW+59000}).lastUsedAt,NOW);
 const client={name:"claude-code\u202e\n  "+"y".repeat(200),version:7};
 const used=vault.touch(ID,{now:NOW+59000,client});assert.equal(used.lastUsedAt,NOW+59000);assert.match(used.client.name,/^claude-code y+…$/);assert.equal(used.client.name.length,100);assert.equal(used.client.version,"");
 assert.equal(vault.touch(ID,{now:NOW+60000,client}).lastUsedAt,NOW+59000);
 assert.equal(vault.touch(ID,{now:NOW+119001,client}).lastUsedAt,NOW+119001);
 assert.deepEqual(vault.connection(ID),{...used,lastUsedAt:NOW+119001});
 await w.change("create_tasks",{tasks:[{title:"A"}]});
 assert.equal(vault.removeConnection(ID),true);assert.equal(vault.removeConnection(ID),false);assert.equal(vault.connection(ID),null);
 const {items}=vault.activity({now:w.clock});assert.deepEqual([items.length,items[0].by],[1,{id:ID,name:"Renamed"}]);
 assert.throws(()=>vault.read(ID,"list_tasks",{},NOW),code("AGENT_NOT_FOUND"));
 await assert.rejects(w.change("create_tasks",{tasks:[{title:"B"}]}),code("AGENT_NOT_FOUND"));
 assert.deepEqual(w.lists().tasks.map(x=>x.title),["A"]);
});

test("a change is stored with its record, published and synced; an answer says what the rules say and no more",{timeout:30000},async t=>{
 const w=await workspace(t),{vault}=w;vault.putConnection(row());
 await w.edit("category/createCategory",{cid:"S",title:"SECRET diary",secret:true,locked:true});await w.edit("task/addTask",{tid:"hidden",title:"SECRET task",categories:["S"]});await w.settle();
 w.events.length=0;const sent=w.accepted.length;
 const made=await w.change("create_tasks",{tasks:[{title:"A",subtasks:["a"]},{title:"B"}]},{request:"r1"});
 assert.deepEqual(Object.keys(made),["reply","change"]);assert.equal(made.reply.change_id,made.change);assert.deepEqual(made.reply.tasks.map(x=>x.title),["A","B"]);
 assert.equal(w.events.filter(event=>event[0]==="sync-v2/state").at(-1)[3].tasks.length,3);
 await w.settle();assert.equal(w.accepted.length,sent+1);assert.equal(w.pending(),0);
 const read=vault.read(ID,"list_tasks",{},w.clock);assert.deepEqual(Object.keys(read),["reply"]);assert.equal(read.reply.total,2);assert.ok(!JSON.stringify([made,read,w.ask("list_categories")]).includes("SECRET"));
 assert.throws(()=>w.ask("get_task",{task_id:"hidden"}),refusal("not_found"));
 assert.equal(vault.applied(ID,"r1"),made.change);assert.equal(vault.applied(OTHER,"r1"),null);assert.equal(vault.applied(ID,"r2"),null);assert.equal(vault.applied(ID,undefined),null);
 // Nothing to change: no record, no draft, no sync.
 const before=[w.runs.length,vault.used(ID),w.agentRows().length];assert.ok(before[1]>0);
 const same=await w.change("update_tasks",{tasks:[{task_id:made.reply.tasks[0].task_id,title:"A"}]},{request:"r2"});
 assert.equal(same.change,null);assert.equal(same.reply.change_id,null);assert.deepEqual([w.runs.length,vault.used(ID),w.agentRows().length],before);assert.equal(vault.applied(ID,"r2"),null);
 // A refusal neither, and the next call still knows the first record.
 await assert.rejects(w.change("complete_tasks",{tasks:[{task_id:"hidden"}]}),refusal("not_found"));
 await assert.rejects(vault.change(ID,"list_tasks",{},{now:w.clock}),refusal("unknown_tool"));
 vault.putConnection(row({write:false,delete:false}));await assert.rejects(w.change("create_tasks",{tasks:[{title:"C"}]}),refusal("not_allowed"));
 assert.deepEqual([w.runs.length,vault.used(ID),w.agentRows().length],before);assert.deepEqual(w.lists().tasks.map(x=>x.title),["SECRET task","A","B"]);
 vault.putConnection(row());
 // The AI app takes it back: the same change, found by either request.
 const back=await w.change("undo_change",{change_id:made.change},{request:"r3"});assert.equal(back.change,made.change);assert.equal(back.reply.undone,true);
 assert.deepEqual([vault.applied(ID,"r1"),vault.applied(ID,"r3")],[made.change,made.change]);
 await w.settle();assert.deepEqual(w.lists().tasks.map(x=>x.tid),["hidden"]);assert.equal(w.pending(),0);
});

test("a change that fails while its record is stored leaves nothing: no task, no draft, no record",{timeout:30000},async t=>{
 const w=await workspace(t),{vault}=w;vault.putConnection(row());await w.change("create_tasks",{tasks:[{title:"A"}]});await w.settle();
 const all=()=>w.use(store=>JSON.stringify(["confirmed","visible","outbox","recovery","agent"].map(bucket=>store.entries(bucket,"",256)))),before=all(),runs=w.runs.length;
 const store=w.use(value=>value),put=store.put.bind(store);
 // The head goes in, a part does not; then the same when the last of the changed rows is queued.
 for(const fails of [(bucket,id)=>bucket==="agent"&&/^change\/\d+\/000002$/.test(id),bucket=>bucket==="outbox"]){
  store.put=(bucket,id,value)=>{if(fails(bucket,id))throw Error("SQLITE_FULL");return put(bucket,id,value);};
  await assert.rejects(w.change("create_tasks",{tasks:[{title:"B"},{title:"C"}]}),code("SQLITE_FULL"));delete store.put;
  assert.equal(all(),before);assert.equal(w.runs.length,runs);
 }
 const next=await w.change("create_tasks",{tasks:[{title:"B"}]});assert.ok(next.change);
 assert.deepEqual(vault.activity({now:w.clock}).items.map(x=>x.state),["open","open"]);
});

test("it waits for the vault behind the user's changes, and what was decided meanwhile counts",{timeout:60000},async t=>{
 const w=await workspace(t),{vault,s}=w;vault.putConnection(row());
 await w.edit("category/createCategory",{cid:"C",title:"Work"});await w.edit("task/addTask",{tid:"a",title:"A"});await w.settle();
 const cases=[
  ["cut",()=>vault.removeConnection(ID),code("AGENT_NOT_FOUND")],
  ["fewer rights",()=>vault.putConnection(row({write:false,delete:false})),refusal("not_allowed")],
  // The user's own change waits for the same sync and still goes first.
  ["made secret",()=>{void w.edit("category/createCategory",{cid:"S",title:"Diary",secret:true});void w.edit("task/addTaskCategory","a","S");},refusal("not_found")],
 ];
 for(const [name,meanwhile,expected] of cases){
  vault.putConnection(row());const release=hold(w);await w.edit("task/addTask",{tid:"t-"+name,title:name});assert.equal(s.busy,true);
  const waiting=assert.rejects(w.change("update_tasks",{tasks:[{task_id:"a",title:"changed by the AI app"}]}),expected,name);
  await wait(60);meanwhile();release();await waiting;await w.settle();
  assert.equal(w.lists().tasks.find(x=>x.tid==="a").title,"A",name);assert.equal(w.agentRows().filter(x=>x.id.startsWith("change/")).length,0,name);
 }
 // Nothing in the way: it is applied after the sync, one at a time, each sent before the next.
 vault.putConnection(row());const release=hold(w);await w.edit("task/addTask",{tid:"b",title:"B"});const order=[],sent=w.accepted.length;
 const first=w.change("create_tasks",{tasks:[{title:"one"}]}).then(()=>order.push(["one",w.accepted.length-sent,s.busy])),second=w.change("create_tasks",{tasks:[{title:"two"}]}).then(()=>order.push(["two",w.accepted.length-sent]));
 const mine=w.edit("task/updateTaskTitle","b","B2");w.events.length=0;
 await wait(60);assert.deepEqual(order,[]);release();await Promise.all([first,second,mine]);await w.settle();
 assert.deepEqual(order,[["one",1,true],["two",3]]);assert.equal(w.pending(),0);
 // Sent after the two, the user's rename was still the first to show in the window.
 const shown=w.events.filter(event=>event[0]==="sync-v2/state").map(event=>event[3].tasks.map(x=>x.title).filter(title=>/^(B2|one|two)$/.test(title)));
 assert.deepEqual(shown.find(titles=>titles.length),["B2"]);assert.deepEqual(shown.at(-1),["B2","one","two"]);
});

test("the vault stays busy: an AI app hears so after its own wait, the user after the user's",{timeout:30000},async t=>{
 const w=await workspace(t),{vault,s}=w;vault.putConnection(row());s.mutationWait=500;s.agentWait=200;s.busy=true;
 const started=Date.now(),end=promise=>promise.then(()=>["ok",Date.now()-started],error=>[error.message,Date.now()-started]);
 const [long,short,user]=await Promise.all([end(routing.changeForAgent(s,s.active,()=>({changed:false}),{})),(s.agentWait=60,end(w.change("create_tasks",{tasks:[{title:"late"}]}))),
  (async()=>{await s.interceptApplication("task/addTask","mine",[{tid:"m",title:"mine"}]);return [w.events.find(event=>event[1]==="mine")[3].code,Date.now()-started];})()]);
 // The one behind ran out first, and neither took the user's change along.
 assert.deepEqual([long[0],short[0],user[0]],["VAULT_BUSY","VAULT_BUSY","VAULT_BUSY"]);assert.ok(short[1]<190&&long[1]>=195&&long[1]<480&&user[1]>=495,JSON.stringify([long,short,user]));
 s.busy=false;await wait(80);assert.deepEqual(w.lists().tasks,[]);assert.equal(s.mutationQueue.length,0);assert.equal(w.agentRows().length,1);
 // A free vault with an AI app's change in the queue: the user's change does not wait at all.
 s.agentWait=5000;s.busy=true;const later=w.change("create_tasks",{tasks:[{title:"AI"}]});s.busy=false;
 let answered=false;void w.edit("task/addTask",{tid:"n",title:"now"}).then(()=>{answered=true;});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(answered,true);assert.deepEqual(w.lists().tasks.map(x=>x.title),["now"]);
 await later;await w.settle();assert.deepEqual(w.lists().tasks.map(x=>x.title),["now","AI"]);
});

test("a call that was given up, or whose vault locks, signs out or closes while it waits, is never applied",{timeout:60000},async t=>{
 const w=await workspace(t),{vault}=w;let {s}=w;vault.putConnection(row());
 await assert.rejects(w.change("create_tasks",{tasks:[{title:"X"}]},{signal:AbortSignal.abort()}),code("AGENT_CANCELLED"));
 const call=signal=>w.vault.change(ID,"create_tasks",{tasks:[{title:"X"}]},{now:w.clock,signal});
 // Given up: it leaves the queue at once, the others stay. Afterwards the signal means nothing.
 s.busy=true;const stop=new AbortController(),kept=new AbortController(),gone=assert.rejects(call(stop.signal),code("AGENT_CANCELLED")),stays=call(kept.signal);
 assert.equal(s.mutationQueue.length,2);stop.abort();await gone;assert.equal(s.mutationQueue.length,1);
 s.busy=false;assert.equal((await stays).reply.tasks.length,1);kept.abort();await w.settle();assert.equal(w.lists().tasks.length,1);
 // Locked: at once, and not after the next unlock either.
 s.busy=true;const locked=assert.rejects(call(),code("VAULT_LOCKED"));s.lock();await locked;assert.equal(s.mutationQueue.length,0);s.busy=false;
 for(const use of [()=>vault.connections(),()=>vault.connection(ID),()=>vault.putConnection(row()),()=>vault.removeConnection(ID),()=>vault.touch(ID,{now:NOW}),()=>vault.keepGrants(),()=>vault.read(ID,"list_tasks",{},NOW),()=>vault.applied(ID,"r"),
  ()=>vault.activity({now:NOW}),()=>vault.addGrant(ID,["S"],NOW),()=>vault.clear(),()=>vault.used(ID),()=>vault.full(ID),()=>vault.expire(NOW)])assert.throws(use,code("VAULT_LOCKED"),String(use));
 await assert.rejects(call(),code("VAULT_LOCKED"));await assert.rejects(vault.undo(["x"],{now:NOW}),code("VAULT_LOCKED"));
 await s.unlock("os");assert.deepEqual(await s.bootstrap("fixture"),{mode:"E2EE"});await s.syncEncrypted();await w.settle();assert.equal(w.lists().tasks.length,1);
 // Quitting: the user's change that waits is saved, the AI app's is not, and its caller hears it.
 s.busy=true;const late=assert.rejects(call(),code("VAULT_LOCKED")),mine=w.edit("task/addTask",{tid:"m",title:"mine"});await wait(40);s.saveBeforeExit();await Promise.all([late,mine]);
 assert.deepEqual(w.lists().tasks.map(x=>x.title),["X","mine"]);assert.equal(s.mutationQueue.length,0);
 // Signing out the same.
 const out=assert.rejects(call(),code("VAULT_LOCKED"));s.signOut("fixture");await out;assert.equal(s.mutationQueue.length,0);assert.throws(()=>vault.connections(),code("VAULT_LOCKED"));
 s=w.start();await s.unlock("os");assert.deepEqual(await s.bootstrap("fixture"),{mode:"E2EE"});
 assert.deepEqual(w.lists().tasks.map(x=>x.title),["X","mine"]);assert.equal(w.vault.activity({now:w.clock}).items.length,1);await w.settle();
});

test("after a restart connections, records and undo are there again",{timeout:60000},async t=>{
 const w=await workspace(t);w.vault.putConnection(row());
 const made=await w.change("create_tasks",{tasks:[{title:"A",memo:"메모",subtasks:["a","b"]}]},{request:"r1"}),tid=made.reply.tasks[0].task_id;await w.settle();
 const edited=await w.change("update_tasks",{tasks:[{task_id:tid,title:"B"}]});await w.settle();w.ask("get_task",{task_id:tid});
 const before=w.vault.activity({now:w.clock}),used=w.vault.used(ID);w.s.reset();
 w.start();await w.s.unlock("os");assert.deepEqual(await w.s.bootstrap("fixture"),{mode:"E2EE"});await w.s.syncEncrypted();await w.settle();
 assert.deepEqual(w.vault.connections(),[row()]);assert.deepEqual(w.vault.activity({now:w.clock}),before);assert.equal(w.vault.used(ID),used);assert.equal(w.vault.applied(ID,"r1"),made.change);
 assert.deepEqual((await w.vault.undo([edited.change],{now:w.clock})).changes.map(x=>[x.id,x.state]),[[edited.change,"undone"]]);await w.settle();
 assert.equal(w.lists().tasks[0].title,"A");assert.equal(w.pending(),0);
 // The number of the next record goes on after the stored ones.
 await w.change("update_tasks",{tasks:[{task_id:tid,title:"C"}]});assert.deepEqual(w.agentRows().filter(x=>/^change\/\d+$/.test(x.id)).map(x=>x.value.seq),[1,2,3]);
});

test("undo of several: the newest first, all of them or none, with what was skipped and why",{timeout:60000},async t=>{
 const w=await workspace(t),{vault}=w;vault.putConnection(row());vault.putConnection(row({id:OTHER,name:"Codex",app:"codex"}));
 const make=await w.change("create_tasks",{tasks:[{title:"A",subtasks:["a"]},{title:"B"}]});await w.settle();const [a,b]=make.reply.tasks.map(x=>x.task_id);
 const name=await w.change("update_tasks",{tasks:[{task_id:a,title:"A2"}]},{id:OTHER});await w.settle();
 const gone=await w.change("delete_tasks",{task_ids:[a]});await w.settle();const memo=await w.change("update_tasks",{tasks:[{task_id:b,memo:"m"}]});await w.settle();
 assert.equal(undoable(vault,w.clock),4);
 // Locked by the later ones: the first to take back is named.
 let done=await vault.undo([make.change,"no-such-change"],{now:w.clock+=1000});
 assert.deepEqual(done,{changes:[],skipped:[{id:make.change,code:"CHANGE_LOCKED",first:[memo.change,gone.change]},{id:"no-such-change",code:"CHANGE_NOT_FOUND"}]});
 const runs=w.runs.length;await wait(40);assert.equal(w.pending(),0);
 // All at once, whatever the order they are given in. The deleted task came back and went again.
 done=await vault.undo([make.change,memo.change,gone.change,name.change],{now:w.clock+=1000});
 assert.deepEqual(done.skipped,[]);assert.deepEqual(done.changes.map(x=>[x.kind,x.id,x.state,x.undone.by]),[memo,gone,name,make].map(x=>["change",x.change,"undone",null]));
 assert.equal(w.runs.length,runs+1);await w.settle();assert.deepEqual([w.lists().tasks.length,w.lists().subtasks.length,w.pending()],[0,0,0]);
 // The task that was only there in between was never queued: every object of the server is known here.
 assert.equal(w.accepted.flatMap(({record})=>p.decode(Buffer.from(record,"base64")).body.operations).filter(op=>op.deleted&&op.baseVersion==="0").length,0);
 assert.equal(undoable(vault,w.clock),0);
 assert.deepEqual((await vault.undo([make.change],{now:w.clock})).skipped,[{id:make.change,code:"CHANGE_UNDONE"}]);
 // What the user wrote over is left alone and says so.
 const third=await w.change("create_category",{name:"일"});await w.edit("category/updateCategoryTitle",third.reply.category.category_id,"내 것");
 assert.deepEqual((await vault.undo([third.change],{now:w.clock})).skipped,[{id:third.change,code:"CHANGE_FINISHED"}]);
 for(const bad of [[],null,"x",[1]])await assert.rejects(vault.undo(bad,{now:w.clock}),code("INVALID_AGENT_INPUT"));
});

test("an undo that would show secret tasks asks first and changes nothing until then",{timeout:60000},async t=>{
 const w=await workspace(t),{vault}=w;
 await w.edit("category/createCategory",{cid:"S",title:"Diary",secret:true,locked:true});for(const tid of ["x","y"])await w.edit("task/addTask",{tid,title:"Private "+tid});await w.settle();
 vault.putConnection(row({grants:["S"]}));
 const changes=[];for(const tid of ["x","y"]){changes.push((await w.change("update_tasks",{tasks:[{task_id:tid,add_category_ids:["S"]}]})).change);await w.settle();}
 assert.ok(JSON.stringify(w.ask("list_tasks")).includes("Private x"));
 const before=w.use(store=>JSON.stringify([store.entries("visible","",256),store.entries("agent","",256)]));
 await assert.rejects(vault.undo(changes,{now:w.clock}),error=>error.message==="CHANGE_REVEALS"&&error.count===2);
 assert.equal(w.use(store=>JSON.stringify([store.entries("visible","",256),store.entries("agent","",256)])),before);assert.equal(w.pending(),0);
 const done=await vault.undo(changes,{now:w.clock,reveal:true});
 assert.deepEqual(done.changes.map(x=>[x.id,x.state]),changes.reverse().map(id=>[id,"undone"]));
 assert.deepEqual(w.lists().relations.filter(x=>x.cid==="S"),[]);
 // Taken back in part, while the tasks are secret: the names only with the lock open.
 vault.putConnection(row({grants:["S"]}));const edited=(await w.change("update_tasks",{tasks:[{task_id:"x",add_category_ids:["S"]},{task_id:"y",memo:"m"}]})).change;await w.settle();
 await w.edit("task/addTaskCategory","y","S");const other=(await w.change("update_tasks",{tasks:[{task_id:"y",memo:"m2"}]})).change;
 assert.ok(!JSON.stringify(await vault.undo([other],{now:w.clock})).includes("Private"));await w.settle();
 assert.ok(JSON.stringify(await vault.undo([edited],{now:w.clock,reveal:true,secretOpen:true})).includes("Private y"));
});

test("grants: only for categories that are secret now, and gone with the first moment one is not",{timeout:60000},async t=>{
 const w=await workspace(t),{vault}=w;
 for(const cid of ["S","T"])await w.edit("category/createCategory",{cid,title:"Secret "+cid,secret:true,locked:true});await w.edit("category/createCategory",{cid:"N",title:"Normal"});
 await w.edit("task/addTask",{tid:"s",title:"In S",memo:"memo",categories:["S"]});await w.settle();
 assert.deepEqual(vault.putConnection(row({grants:["S","T","N","missing","S"]})).grants,["S","T"]);
 assert.equal(w.ask("get_task",{task_id:"s"}).title,"In S");assert.equal(vault.keepGrants(),false);assert.equal(w.fell,0);
 // The user's edit: published, so the grant goes at once.
 await w.edit("category/updateCategorySecret","S",false);assert.equal(w.fell,1);assert.deepEqual(vault.connection(ID).grants,["T"]);
 await w.edit("category/updateCategorySecret","S",true);assert.throws(()=>w.ask("get_task",{task_id:"s"}),refusal("not_found"));
 await w.edit("category/deleteCategoryInUse","T");assert.deepEqual(vault.connection(ID).grants,[]);
 // Without any publish: both sides of a change in one turn.
 vault.putConnection(row({grants:["S"]}));w.s.agentService=undefined;
 const edit=(topic,...args)=>routing.withAdapter(w.s,w.s.active,adapter=>adapter.mutate(topic,args));
 edit("category/updateCategorySecret","S",false);edit("category/updateCategorySecret","S",true);
 assert.deepEqual(vault.connection(ID).grants,[]);assert.equal(vault.keepGrants(),true);assert.equal(vault.keepGrants(),false);
 // A call right after a change that was not published looks at the rows itself; a refused one keeps the loss.
 vault.putConnection(row({grants:["S"]}));edit("category/deleteCategoryInUse","S");
 await assert.rejects(w.change("update_tasks",{tasks:[{task_id:"nope",title:"x"}]}),refusal("not_found"));assert.deepEqual(vault.connection(ID).grants,[]);
 // A failing listener of the AI side does not stop the lists of the window.
 w.s.agentService=()=>({rowsChanged(){throw Error("boom");}});w.events.length=0;await w.edit("task/updateTaskTitle","s","still sent");assert.ok(w.events.some(event=>event[0]==="sync-v2/state"));
});

// A workspace around one device of two: a sync brings the other's changes.
function around(device){
 const entry={uid:"fixture",unlocked:true,applicationActive:true,abort:new AbortController(),controller:{use:work=>work(device.store)},sync:{engine:device.engine}};
 const s={active:entry,busy:false,runtime:()=>({getAccount:()=>"fixture"}),group:{ipcService:{sender:()=>{}}},syncEncrypted:async()=>{}};
 return {s,entry,vault:new AgentVault(s)};
}
test("grants: a category another device made normal and secret again within one sync must be allowed again",async t=>{
 const {a,b,settle}=await twoDevices(t);
 a.edit("category/createCategory",{cid:"S",title:"Diary",secret:true,locked:true});a.edit("category/createCategory",{cid:"T",title:"Other",secret:true,locked:true});a.edit("task/addTask",{tid:"s",title:"In S",categories:["S"]});await settle();
 const {s,entry,vault}=around(a);vault.putConnection(row({grants:["S","T"]}));
 b.edit("category/updateCategoryTitle","T","Renamed");b.edit("category/updateCategorySecret","S",false);b.edit("category/updateCategorySecret","S",true);await b.sync();
 // As after a start: the sync begins before anybody asked for the AI side.
 routing.publishStatus(s,entry);await a.sync();
 assert.equal(a.lists().categories.find(x=>x.cid==="S").secret,true);
 assert.deepEqual(vault.connection(ID).grants,["T"]);assert.equal(vault.keepGrants(),true);
 assert.throws(()=>vault.read(ID,"get_task",{task_id:"s"},NOW),refusal("not_found"));
 // Deleted there while a task here is still in it: it is listed on, and stays allowed (secretCategories.js).
 vault.putConnection(row({grants:["S"]}));a.edit("task/addTask",{tid:"late",title:"Late",categories:["S"]});b.edit("category/deleteCategoryInUse","S");await b.sync();await a.sync();vault.keepGrants();
 assert.equal(a.lists().categories.some(x=>x.cid==="S"),true);assert.deepEqual(vault.connection(ID).grants,["S"]);assert.equal(vault.read(ID,"get_task",{task_id:"late"},NOW).reply.title,"Late");
 vault.putConnection(row({grants:[]}));assert.throws(()=>vault.read(ID,"get_task",{task_id:"late"},NOW),refusal("not_found"));
});

// A sync as syncEncrypted runs it, with what the window hears before and after.
const syncOf=(device,s,entry)=>async()=>{routing.publishStatus(s,entry);try{return await device.sync();}finally{routing.publish(s,entry);}};
test("grants: the same while an edit of that category waits here to be sent, but not for this device's own edits",async t=>{
 const {a,b,settle}=await twoDevices(t);
 a.edit("category/createCategory",{cid:"S",title:"Diary",secret:true,locked:true});a.edit("task/addTask",{tid:"s",title:"In S",categories:["S"]});await settle();
 const {s,entry,vault}=around(a),run=syncOf(a,s,entry);vault.putConnection(row({grants:["S"]}));await run();
 // Another device's edits that keep it secret change nothing.
 a.edit("category/updateCategoryTitle","S","Diary 2");routing.publish(s,entry);b.edit("category/updateCategoryTitle","S","Theirs");await b.sync();await run();await settle();
 assert.deepEqual(vault.connection(ID).grants,["S"]);
 // Both changes arrive in one sync, and the rename that waits keeps them from the visible row.
 a.edit("category/updateCategoryTitle","S","Diary 3");routing.publish(s,entry);
 b.edit("category/updateCategorySecret","S",false);b.edit("category/updateCategorySecret","S",true);await b.sync();await run();
 assert.deepEqual(a.lists().categories.map(x=>[x.title,x.secret]),[["Diary 3",true]]);
 assert.deepEqual(vault.connection(ID).grants,[]);assert.throws(()=>vault.read(ID,"get_task",{task_id:"s"},NOW),refusal("not_found"));
 // Made normal, secret again and only then allowed, all of it here and not sent: the drafts coming back
 // from the server are no news.
 a.edit("category/updateCategorySecret","S",false);a.edit("category/updateCategorySecret","S",true);vault.putConnection(row({grants:["S"]}));
 await run();await settle();assert.deepEqual(vault.connection(ID).grants,["S"]);assert.equal(vault.read(ID,"get_task",{task_id:"s"},NOW).reply.title,"In S");
});

test("a category another device has made secret is hidden at once, also while an edit of it waits here to be sent",async t=>{
 const {server,a,b,settle}=await twoDevices(t);
 a.edit("category/createCategory",{cid:"N",title:"Plans"});a.edit("task/addTask",{tid:"n",title:"In N",categories:["N"]});a.edit("task/addTask",{tid:"free",title:"Free"});await settle();
 const {s,entry,vault}=around(a),run=syncOf(a,s,entry),titles=()=>vault.read(ID,"list_tasks",{},NOW).reply.tasks.map(x=>x.title);vault.putConnection(row());await run();
 a.edit("task/updateTaskMemo","free","first");a.edit("category/updateCategoryTitle","N","Plans 2");assert.deepEqual(titles(),["Free","In N"]);
 // The pull gets through, sending does not, and the rename has another edit in front of it.
 b.edit("category/updateCategorySecret","N",true);await b.sync();server.onPush=()=>{throw Error("NETWORK_ERROR");};await assert.rejects(run(),/NETWORK_ERROR/);
 assert.equal(a.lists().categories[0].secret,false,"the visible row is still this device's own");
 assert.deepEqual(titles(),["Free"]);assert.deepEqual(vault.read(ID,"list_categories",{},NOW).reply.categories,[]);assert.throws(()=>vault.read(ID,"get_task",{task_id:"n"},NOW),refusal("not_found"));
 const edit=(task_id,memo)=>vault.change(ID,"update_tasks",{tasks:[{task_id,memo}]},{now:NOW});
 await assert.rejects(edit("n","x"),refusal("not_found"));const waiting=a.replica.status().pending;assert.ok((await edit("free","by the AI app")).change);
 assert.equal(a.replica.status().pending,waiting+1);assert.equal(a.replica.pending().at(-1).value.changes.length,1,"the category is not queued along");
 server.onPush=null;await run();await settle();
 assert.deepEqual(b.lists().categories.map(x=>[x.title,x.secret]),[["Plans 2",true]]);assert.deepEqual(titles(),["Free"]);
 // The other way round it waits until that is through, and what was allowed is gone at once.
 vault.putConnection(row({grants:["N"]}));assert.deepEqual(titles(),["Free","In N"]);
 a.edit("category/updateCategorySecret","N",false);assert.deepEqual(vault.connection(ID).grants,[]);assert.deepEqual(titles(),["Free"]);await run();assert.deepEqual(titles(),["Free","In N"]);
});

test("a category made normal here and not sent stays normal when the first new category ranks the old ones",async t=>{
 const {a,b,settle}=await twoDevices(t);for(const cid of ["S","T"])a.edit("category/createCategory",{cid,title:cid,secret:true});await settle();
 // As a version before #102 left them.
 for(const {objectId,row} of a.confirmed()){const {sort_rank,...fields}=row.fields;a.replica.enqueue([{objectId,baseVersion:a.store.get("confirmed",objectId).version,deleted:false,fields:[{slot:0,value:{...row,fields}}]}]);}await settle();
 const {vault}=around(a),secret=device=>device.lists().categories.map(x=>[x.title,x.secret]);vault.putConnection(row());
 a.edit("category/updateCategorySecret","S",false);assert.deepEqual(vault.read(ID,"list_categories",{},NOW).reply.categories,[]);
 await vault.change(ID,"create_category",{name:"New"},{now:NOW});assert.ok(a.lists().categories.every(x=>x.sort_rank));
 assert.deepEqual(secret(a),[["S",false],["T",true],["New",false]]);await settle();assert.deepEqual(secret(b),secret(a));
});

test("a device that may only read changes nothing, with a sync session, offline and right after the start",async t=>{
 const {a}=await twoDevices(t),{entry,vault}=around(a),engine={deviceId:"a",history:{current:{devices:new Map([["a",{role:"read"}]])}}};
 vault.putConnection(row());const add=v=>v.change(ID,"create_tasks",{tasks:[{title:"X"}]},{now:NOW});
 entry.sync={engine};await assert.rejects(add(vault),code("AGENT_READONLY"));await assert.rejects(vault.undo(["x"],{now:NOW}),code("AGENT_READONLY"));
 engine.history.current.devices.clear();await assert.rejects(add(vault),code("AGENT_READONLY"),"removed from the list");
 assert.equal(vault.read(ID,"list_tasks",{},NOW).reply.total,0);
 // No session: the first device writes, a paired one as it was approved.
 entry.sync=null;assert.ok((await add(vault)).change);
 const pair=require("@thread/e2ee/src/pairing"),{MembershipHistory}=require("../public/electron/e2ee/readProtocol");assert.ok(MembershipHistory);
 for(const [role,allowed] of [["read",false],["write",true]]){
  const {a:device}=await twoDevices(t),{entry:other,vault:v}=around(device),keys=await p.createDevice();other.sync=null;v.putConnection(row());
  const request=await pair.createRequest({vaultId:"vault",genesisFingerprint:"a".repeat(64),device:keys,role});
  device.store.put("recovery","$pair-recipient-"+request.body.requestId,{device:keys,request,phase:"PAIRED"});device.store.put("recovery","$paired-device",{requestId:request.body.requestId,device:keys,deviceId:request.body.device.id});
  if(allowed)assert.ok((await add(v)).change);else await assert.rejects(add(v),code("AGENT_READONLY"));
 }
});

test("the activity list: changes, a day's reading and grants, with names only for who may see them",{timeout:60000},async t=>{
 const w=await workspace(t),{vault}=w;
 await w.edit("category/createCategory",{cid:"S",title:"Diary",secret:true,locked:true});await w.edit("task/addTask",{tid:"s",title:"Private",memo:"x",categories:["S"]});await w.edit("task/addTask",{tid:"n",title:"Open",memo:"y"});await w.settle();
 vault.putConnection(row({grants:["S"]}));vault.addGrant(ID,["S"],w.clock+=1000);
 w.ask("list_tasks");w.ask("get_task",{task_id:"s"});w.ask("get_task",{task_id:"n"});w.ask("list_categories");
 const made=await w.change("create_tasks",{tasks:[{title:"By AI"}]});await w.settle();const tid=made.reply.tasks[0].task_id;w.ask("list_tasks",{query:"By"});
 vault.putConnection({...vault.connection(ID),name:"My AI"});
 const closed=vault.activity({now:w.clock}),open=vault.activity({now:w.clock,secretOpen:true}),by={id:ID,name:"My AI"};
 assert.deepEqual(closed.items.map(x=>x.kind),["read","change","grant"]);assert.equal(closed.more,0);
 const {id,at,...read}=closed.items[0];assert.equal(id,"read/2026-12-28/"+ID);assert.equal(at,w.clock);
 assert.deepEqual(read,{kind:"read",by,count:3,memos:2,secrets:1,items:[{id:"s",title:null,memo:true,hidden:true},{id:"n",title:"Open",memo:true},{id:tid,title:"By AI",memo:false}],more:0});
 assert.deepEqual(open.items[0].items[0],{id:"s",title:"Private",memo:true,secret:true});
 const {id:grantId,...grant}=closed.items[2];assert.match(grantId,/^grant\/\d{13}-[0-9a-f]{8}$/);assert.deepEqual(grant,{kind:"grant",at:NOW+1000,by,count:1,categories:[{id:"S",title:null,hidden:true}]});
 assert.deepEqual(open.items[2].categories,[{id:"S",title:"Diary"}]);assert.deepEqual([closed.items[1].id,closed.items[1].by,closed.items[1].items[0].title],[made.change,by,"By AI"]);
 assert.ok(!/Private|Diary/.test(JSON.stringify(closed)));assert.ok(!/Private|Diary|Open|By AI/.test(JSON.stringify(w.agentRows().filter(x=>/^(read|grant)\//.test(x.id)))),"no titles in the records");
 assert.equal(closed.undoable,1);assert.deepEqual(vault.activity({now:w.clock,limit:1}),{items:closed.items.slice(0,1),more:2,undoable:1});assert.deepEqual(vault.activity({now:w.clock,ids:[made.change,"x"]}),{items:[closed.items[1]],more:0});
 // Without the lines of reading (#121), which are left out before the cut.
 assert.deepEqual(vault.activity({now:w.clock,changesOnly:true,limit:1}),{items:[closed.items[1]],more:1,undoable:1,hidden:1});assert.deepEqual(vault.activity({now:w.clock,changesOnly:true}).items,closed.items.slice(1));
 // Not secret any more: what was read as a secret stays hidden while the lock is closed. A deleted task has no name.
 await w.edit("category/updateCategorySecret","S",false);await w.edit("task/deleteTask","n");
 assert.deepEqual(vault.activity({now:w.clock}).items[0].items.slice(0,2),[{id:"s",title:null,memo:true,hidden:true},{id:"n",title:null,memo:true,gone:true}]);
 // One line a day; the same list again only moves its time, at most once a minute.
 const rows=()=>w.agentRows().filter(x=>x.id.startsWith("read/"));let count=w.use(store=>store.revision("agent"));w.ask("list_tasks",{query:"By"});assert.equal(w.use(store=>store.revision("agent")),count);
 w.clock+=DAY;w.ask("list_tasks",{query:"By"});assert.deepEqual(rows().map(x=>[x.id.slice(5,15),x.value.tasks.length]),[["2026-12-28",3],["2026-12-29",1]]);
 vault.removeConnection(ID);assert.equal(vault.activity({now:w.clock}).items[0].by.name,"My AI");
 assert.equal(undoable(vault,w.clock),1);vault.clear();assert.deepEqual([vault.activity({now:w.clock}),w.agentRows(),vault.used(ID)],[{items:[],more:0,undoable:0},[],0]);
 assert.throws(()=>vault.addGrant(ID,["S"],w.clock),code("AGENT_NOT_FOUND"));
});

test("a day of reading more tasks than a record holds is still counted",async t=>{
 const {a}=await twoDevices(t),{vault}=around(a);vault.putConnection(row());a.edit("task/addTask",{tid:"one",title:"One"});a.edit("task/addTask",{tid:"two",title:"Two"});
 a.store.put("agent","read/2026-12-28/"+ID,{at:NOW,by:{id:ID,name:"x"},tasks:Array.from({length:8000},(_,i)=>["x".repeat(95)+String(i).padStart(5,"0"),3]),rest:0});
 vault.read(ID,"list_tasks",{},NOW+1000);const [item]=vault.activity({now:NOW+1000}).items;assert.deepEqual([item.count,item.items.length,item.more],[8002,100,7902]);
});

test("records go after 14 days, a full connection says so, and heads read before are not used again",async t=>{
 const {a}=await twoDevices(t),{vault}=around(a);vault.putConnection(row());vault.putConnection(row({id:OTHER,name:"Codex",app:"codex"}));
 a.edit("category/createCategory",{cid:"S",title:"Diary",secret:true});
 const add=(now,id=ID,title="t")=>vault.change(id,"create_tasks",{tasks:[{title,memo:"m"}]},{now}).then(x=>x.change);
 const days=[];for(let day=0;day<4;day++){const now=NOW+day*DAY;days.push(await add(now));vault.read(ID,"list_tasks",{},now);vault.addGrant(ID,["S"],now);}
 const ids=now=>vault.activity({now}).items.filter(x=>x.kind==="change").map(x=>x.id).reverse(),kinds=()=>a.store.entries("agent","",256).map(x=>x.id.split("/")[0]);
 assert.deepEqual(ids(NOW+3*DAY),days);
 vault.expire(NOW+13*DAY);assert.equal(kinds().length,2+4*2+4+4);
 // Not listed any more even before they are dropped.
 const later=NOW+15*DAY;assert.deepEqual(ids(later),days.slice(2));assert.equal(vault.activity({now:later}).items.length,2+3+2);assert.equal(undoable(vault,later),2);
 vault.expire(later);assert.deepEqual(kinds().filter(kind=>kind==="change").length,2*2);assert.equal(kinds().filter(kind=>kind==="read").length,3);assert.equal(kinds().filter(kind=>kind==="grant").length,2);assert.deepEqual(ids(later),days.slice(2));
 const next=await add(later);assert.deepEqual(ids(later),[...days.slice(2),next]);
 // Another one writes in between, and a transaction that fails: the next number is still new.
 const other=await add(later+1000,OTHER);assert.throws(()=>a.store.transaction(db=>{db.put("agent","change/000000000099",{seq:99});throw Error("x");}),/x/);
 const last=await add(later+2000);assert.deepEqual(a.store.entries("agent","change/",256).filter(x=>/^change\/\d+$/.test(x.id)).map(x=>[x.value.seq,x.value.id]),[[3,days[2]],[4,days[3]],[5,next],[6,other],[7,last]]);
 // 50 MB of one connection.
 assert.equal(vault.full(ID),false);const head=a.store.get("agent","change/000000000007");a.store.put("agent","change/000000000007",{...head,bytes:agent.HISTORY_BYTES-vault.used(ID)+head.bytes-100});
 // A question to the user finds it out as well, before the change does (AgentHost.askRight).
 const one=agent.check("create_tasks",{tasks:[{title:"One"}]});
 assert.equal(vault.full(ID),false);assert.throws(()=>vault.preview(ID,"create_tasks",one,["write"],later+3000),refusal("history_full"));assert.equal(vault.full(ID),true);
 vault.clear();assert.equal(vault.full(ID),false);await add(later+2500);const newest=a.store.entries("agent","change/",256).filter(x=>/^change\/\d+$/.test(x.id)).at(-1);a.store.put("agent",newest.id,{...newest.value,bytes:agent.HISTORY_BYTES-vault.used(ID)+newest.value.bytes-90});
 assert.equal(vault.full(ID),false);await assert.rejects(add(later+3000),refusal("history_full"));assert.equal(vault.full(ID),true);assert.equal(vault.full(OTHER),false);
 assert.ok(await add(later+3000,OTHER));assert.equal(vault.full(ID),true);vault.clear();assert.equal(vault.full(ID),false);assert.ok(await add(later+4000));
 assert.deepEqual(vault.connections().length,2);
});

test("a history too large to keep in memory gives the same list, and an undo has the whole texts",async t=>{
 const {a}=await twoDevices(t),{vault}=around(a),long="아주 긴 메모 ".repeat(40),title="긴 제목 ".repeat(20);vault.putConnection(row());let now=NOW;
 const change=(tool,args)=>vault.change(ID,tool,agent.check(tool,args),{now:now+=1000});
 const made=await change("create_tasks",{tasks:[{title,memo:long+"1"},{title:"B",memo:long+"1",subtasks:["b"]},{title:"C"}]}),[x,y,z]=made.reply.tasks.map(task=>task.task_id);
 const {category}=(await change("create_category",{name:"일"})).reply;
 const memo=await change("update_tasks",{tasks:[{task_id:x,memo:long+"2",title:title+"2"},{task_id:y,memo:long+"2"}]});await change("update_tasks",{tasks:[{task_id:z,memo:long+"3",add_category_ids:[category.category_id]}]});
 await change("delete_tasks",{task_ids:[z]});a.edit("task/updateTaskMemo",y,long+"mine");
 const seen=()=>JSON.stringify(vault.activity({now,secretOpen:true})),before=seen();assert.equal(JSON.parse(before).undoable,5);
 // The first one grows to 17 MB by its own count.
 const [first]=a.store.entries("agent","change/",1),reads=[],{entries}=a.store;a.store.put("agent",first.id,{...first.value,bytes:17*1048576});
 assert.equal(seen(),before);
 // Kept: another edit of the user reads no record again, and the list still follows it.
 a.store.entries=function(bucket,...rest){if(bucket==="agent"&&String(rest[0]).startsWith("change/"))reads.push(rest[0]);return entries.call(this,bucket,...rest);};
 a.edit("task/updateTaskMemo",x,long+"mine");a.edit("task/updateTaskTitle",x,"mine");const after=JSON.parse(seen());assert.deepEqual(reads,[]);delete a.store.entries;
 assert.deepEqual([after.undoable,after.items.map(item=>item.state)],[4,["open","locked","finished","locked","locked"]]);
 a.edit("task/updateTaskMemo",x,long+"2");assert.equal(undoable(vault,now),5);
 // The AI app's own list says the same of each, and no text but titles.
 const own=vault.read(ID,"list_changes",{},now).reply;assert.deepEqual(own.changes.map(c=>[c.change_id,c.undo]),JSON.parse(seen()).items.filter(item=>item.kind==="change").map(item=>[item.id,{open:"ok",locked:"locked",finished:"nothing_left"}[item.state]]));assert.doesNotMatch(JSON.stringify(own),/메모|\\u0000/);
 assert.equal((await vault.undo([memo.change],{now})).changes[0].state,"undone");assert.equal(a.lists().tasks.find(task=>task.tid===x).memo,long+"1");assert.equal(a.lists().tasks.find(task=>task.tid===y).memo,long+"mine");
});

test("6,000 tasks and 2,000 records: a list, a change and the activity stay quick",{timeout:120000},async t=>{
 const {a}=await twoDevices(t),{vault}=around(a),uuid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");let n=0;
 const put=value=>{const objectId=String(n++).padStart(32,"0");a.store.put("visible",objectId,{objectId,version:"1",deleted:false,pending:false,fields:[{slot:0,value:{operation:"upsert",version:"0",...value}}]});};
 a.store.transaction(()=>{
  for(let i=0;i<10;i++)put({entityType:"category",entityId:"c"+i,fields:{title:"분류 "+i,secret:i===0,locked:false,color:"",created_at:NOW,updated_at:NOW,sort_rank:String((i+1)*1000)}});
  for(let i=0;i<6000;i++){
   put({entityType:"task",entityId:uuid(i),fields:{title:"할 일 "+i,memo:"메모 ".repeat(10),done:i%3===0,done_at:i%3?0:NOW,due_date:NOW+i*1000,repeat_period:"",repeat_start_at:0,recurrence_generation:"0",sort_rank:String((i+1)*4294967296),created_at:NOW+i,updated_at:NOW}});
   put({entityType:"taskCategory",entityId:"c"+i%10,parentId:uuid(i),fields:{present:true,updated_at:NOW}});
  }
  for(let seq=1;seq<=2000;seq++){
   const parts=Array.from({length:3},(_,k)=>uuid((seq*7+k)%6000)).map(id=>({type:"task",id,secret:[],rows:[{type:"task",id,kind:"changed",cells:{title:["전 "+seq,"후 "+seq],memo:["가".repeat(200),"나".repeat(200)]}}]}));
   for(const {id,value} of agent.toRows({id:uuid(900000+seq),seq,at:NOW-seq,by:{id:ID,name:"Claude Code"},tool:"update_tasks",request:"r"+seq,bytes:3000,undone:null,parts}))a.store.put("agent",id,value);
  }
 });
 vault.putConnection(row({grants:["c0"]}));
 const times={},measure=async(name,work)=>{let best=Infinity;for(let i=0;i<4;i++){const at=performance.now();await work(i);best=Math.min(best,performance.now()-at);}times[name]=Math.round(best);};
 await measure("list_tasks",i=>vault.read(ID,"list_tasks",{limit:100},NOW+i));await measure("change",i=>vault.change(ID,"update_tasks",{tasks:[{task_id:uuid(i+1),title:"x"+i}]},{now:NOW+i}));
 await measure("refused",i=>vault.change(ID,"update_tasks",{tasks:[{task_id:"no",title:"x"}]},{now:NOW+i}).catch(()=>{}));await measure("activity",()=>vault.activity({now:NOW}));await measure("list_changes",()=>vault.read(ID,"list_changes",{limit:50},NOW));
 await measure("applied",()=>vault.applied(ID,"none"));
 t.diagnostic(JSON.stringify(times)+" ms");
 for(const [name,most] of [["list_tasks",500],["change",1500],["refused",500],["activity",1500],["list_changes",1500],["applied",50]])assert.ok(times[name]<most,name+" "+times[name]);
});
