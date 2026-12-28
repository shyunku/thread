const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs");
const {planReminders}=require("@thread/e2ee/src/model/reminders"),{restoreCopies}=require("../public/electron/e2ee/backupCopies");

// A task in a secret category is never listed as an ordinary one (#117.5), whatever another device did
// to the category meanwhile and whichever part of an edit has arrived. Synthetic data only.
const due=Date.parse("2026-10-21T14:59:00Z"),now=due-86400000;
// The tasks a list would show with the lock closed, and the titles a reminder would.
function shown(device){
 const lists=device.lists(),secret=new Set(lists.categories.filter(item=>item.secret).map(item=>item.cid));
 const hidden=new Set(lists.relations.filter(item=>secret.has(item.cid)).map(item=>item.tid));
 return [lists.tasks.filter(task=>!hidden.has(task.tid)).map(task=>task.title),planReminders(lists,{enabled:true,before:true,minutes:10},{now}).map(item=>item.title).filter(Boolean)];
}
const offline=async(f,device)=>{f.server.onPush=()=>{throw Error("SYNC_UNAVAILABLE");};await assert.rejects(device.sync(),/SYNC_UNAVAILABLE/);f.server.onPush=null;};
async function start(t){
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"s",title:"Diary",secret:true,locked:true,color:"#123456"});
 f.a.edit("task/addTask",{tid:"old",title:"old secret",categories:["s"]});f.a.edit("task/addTask",{tid:"u",title:"groceries"});
 await f.settle();return f;
}

for(const order of ["ab","ba"])for(const editor of ["a","b"])test(`a task put in a secret category another device deletes stays secret (${order}, next edit on ${editor})`,async t=>{
 const f=await start(t),[first,second]=order==="ab"?[f.a,f.b]:[f.b,f.a];
 f.a.edit("category/deleteCategoryWithTasks","s");
 f.b.edit("task/addTask",{tid:"t",title:"doctor",due_date:due-3600000,categories:["s"]});
 await f.settle(first,second,first);
 const listed=()=>{for(const one of [f.a,f.b]){
  assert.deepEqual(shown(one),[["groceries"],[]]);
  assert.deepEqual(one.lists().categories.map(item=>[item.cid,item.title,item.secret,item.color]),[["s","Diary",true,"#123456"]]);
  assert.deepEqual(one.lists().relations,[{tid:"t",cid:"s"}]);
 }};
 listed();
 // The next edit sends the category again, so versions that do not know it get it back too.
 f[editor].edit("task/updateTaskTitle","u","groceries");f[editor].edit("task/updateTaskMemo","u","x");
 await f.settle(f[editor],f.a,f.b,f.a);listed();
 assert.equal(f.b.confirmed().filter(item=>item.row.entityType==="category").length,1);
 assert.deepEqual(f.a.lists(),f.b.lists());
 // It is an ordinary category from then on: deleting it with its tasks ends it.
 f.b.edit("category/deleteCategoryWithTasks","s");await f.settle();
 assert.deepEqual([f.a.lists().categories,f.a.lists().tasks.map(task=>task.tid)],[[],["u"]]);
 f.a.edit("task/updateTaskMemo","u","y");await f.settle();
 assert.deepEqual([f.b.lists().categories,f.b.confirmed().some(item=>item.row.entityType==="category")],[[],false]);
});

test("both devices sending the category again at once end with one",async t=>{
 const f=await start(t);f.a.edit("category/deleteCategoryWithTasks","s");f.b.edit("task/addTaskCategory","u","s");await f.settle();
 f.a.edit("task/addTask",{tid:"n1",title:"n1"});f.b.edit("task/addTask",{tid:"n2",title:"n2"});
 await f.settle(f.a,f.b,f.a);
 assert.deepEqual(f.a.lists(),f.b.lists());assert.deepEqual(shown(f.a)[0].sort(),["n1","n2"]);
 assert.equal(f.a.confirmed().filter(item=>item.row.entityType==="category").length,1);
});

test("what is done with the category itself: renamed, made ordinary, taken off its last task",async t=>{
 for(const [topic,args,left] of [
  ["category/updateCategoryTitle",["s","Notes"],[["Notes",true]]],
  ["category/updateCategorySecret",["s",false],[["Diary",false]]],
  ["task/deleteTaskCategory",["t","s"],[]],
  ["category/deleteCategoryInUse",["s"],[]],
  ["category/deleteCategoryWithTasks",["s"],[]],
 ]){
  const f=await start(t);f.a.edit("category/deleteCategoryWithTasks","s");f.b.edit("task/addTask",{tid:"t",title:"doctor",categories:["s"]});await f.settle();
  f.a.edit(topic,...args);await f.settle();
  assert.deepEqual(f.a.lists(),f.b.lists());
  assert.deepEqual(f.b.lists().categories.map(item=>[item.title,item.secret]),left,topic);
 }
});

test("an ordinary category that was deleted does not come back",async t=>{
 const f=await start(t);
 f.a.edit("category/updateCategorySecret","s",false);await f.settle();
 f.a.edit("category/deleteCategoryInUse","s");f.b.edit("task/addTaskCategory","u","s");await f.settle();
 assert.deepEqual(f.a.lists().categories,[]);assert.deepEqual(f.b.lists().relations,[]);
});

test("a repeating task in it is completed inside it",async t=>{
 const f=await start(t);
 f.b.edit("task/addTask",{tid:"r",title:"daily",due_date:due,repeat_period:"day"});await f.settle();
 f.a.edit("category/deleteCategoryWithTasks","s");f.b.edit("task/addTaskCategory","r","s");await f.settle();
 f.a.edit("task/updateTaskDone","r",true);await f.settle();
 assert.deepEqual(shown(f.a)[0],["groceries"]);assert.deepEqual(shown(f.b)[0],["groceries"]);
 assert.equal(f.b.lists().relations.length,2);
});

test("a secret task deleted elsewhere is gone at once, also while this device has a change of it to send",async t=>{
 const f=await start(t);
 f.b.edit("task/updateTaskMemo","u","first");f.b.edit("task/updateTaskMemo","old","second");
 f.a.edit("category/deleteCategoryWithTasks","s");await f.settle(f.a);
 await offline(f,f.b);
 assert.deepEqual([f.b.lists().tasks.map(task=>task.tid),f.b.lists().categories],[["u"],[]]);
 await f.settle(f.b,f.a,f.b);assert.deepEqual(f.a.lists(),f.b.lists());assert.deepEqual(f.a.lists().tasks.map(task=>task.memo),["first"]);
});

test("a secret category with many tasks: every part of its delete is right on its own, also after conflicts",async t=>{
 const f=await start(t);
 for(let i=0;i<60;i++)f.a.edit("task/addTask",{tid:"m"+i,title:"m"+i,categories:["s"]});
 await f.settle();
 f.a.edit("category/deleteCategoryWithTasks","s");
 assert.ok(f.a.replica.pending().length>1);
 // The other device changes a task of the first part between this one's pull and its push, twice.
 let races=0;const seen=[];
 f.server.onPush=async(record,accept)=>{
  if(record.body.deviceId==="a"&&races<2){races++;f.b.edit("task/updateTaskTitle","m0","race "+races);await f.b.sync();}
  const answer=accept();
  if(record.body.deviceId==="a"){f.server.onPush=null;await f.b.sync();seen.push(shown(f.b)[0]);f.server.onPush=again;}
  return answer;
 };
 const again=f.server.onPush;
 await f.a.sync();f.server.onPush=null;await f.settle();
 assert.equal(races,2);assert.ok(seen.length>1);
 for(const list of seen)assert.deepEqual(list,["groceries"]);
 assert.deepEqual(f.b.lists().tasks.map(task=>task.tid),["u"]);assert.deepEqual(f.b.lists().categories,[]);
});

test("a new secret category goes before what was put in it when its create is sent again",async t=>{
 const f=await twoDevices(t);
 // A category from before the order feature: the first new one also gives it a rank.
 f.a.edit("category/createCategory",{cid:"w",title:"Work"});await f.settle();
 for(const one of [f.a,f.b])for(const bucket of ["confirmed","visible"])for(const {id,value} of one.store.entries(bucket,"",256))if(value.fields?.[0]?.value.entityId==="w"){
  const row=value.fields[0].value,{sort_rank,...fields}=row.fields;one.store.put(bucket,id,{...value,fields:[{slot:0,value:{...row,fields}}]});
 }
 f.b.edit("category/createCategory",{cid:"s",title:"Diary",secret:true});f.b.edit("task/addTask",{tid:"t",title:"doctor",categories:["s"]});
 f.a.edit("category/updateCategoryTitle","w","Job");await f.settle(f.a);
 const seen=[];
 f.server.onPush=async(record,accept)=>{const answer=accept();f.server.onPush=null;await f.a.sync();seen.push(shown(f.a)[0]);f.server.onPush=again;return answer;};
 const again=f.server.onPush;await f.b.sync();f.server.onPush=null;await f.settle();
 assert.ok(seen.length>1);for(const list of seen)assert.deepEqual(list,[]);
 assert.deepEqual(f.a.lists(),f.b.lists());assert.equal(f.a.lists().categories.length,2);
});

test("a backup made meanwhile brings the task back in its secret category",async t=>{
 const f=await start(t),target=await twoDevices(t);
 f.a.edit("category/deleteCategoryWithTasks","s");f.b.edit("task/addTask",{tid:"t",title:"doctor",categories:["s"]});await f.settle();
 const records=["confirmed","visible","recovery"].flatMap(bucket=>f.a.store.entries(bucket,"",256).map(({id,value})=>({id:"backup-record-"+bucket+id,value:{bucket,id,value}})));
 const source={entries:(bucket,after,limit)=>records.filter(row=>row.id>after).sort((x,y)=>x.id<y.id?-1:1).slice(0,limit)};
 restoreCopies(target.a.replica,source,"b1");
 assert.deepEqual(shown(target.a)[0],["groceries"]);assert.deepEqual(target.a.lists().categories.map(item=>[item.title,item.secret]),[["Diary",true]]);
});
