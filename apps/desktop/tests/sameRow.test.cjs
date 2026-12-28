const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs");
const {occurrenceID}=require("@thread/e2ee/src/recurrence"),{identity}=require("@thread/e2ee/src/model/optimistic");

// The same row made on two devices before they sync (#117.5): both complete one occurrence of a
// repeating task, or both put a category on a task. Each device names the server object at random,
// so the server sees two objects for one row; every list on both devices then failed with
// CANONICAL_ID_COLLISION and every edit was refused. Synthetic vaults, keys and server only.
const DAY=86400000,due=Date.parse("2026-10-21T14:59:00Z");
const copyId=occurrenceID("fixture","d","0","task");
const onlyOnce=device=>{const keys=device.confirmed().map(item=>identity(item.row));assert.equal(new Set(keys).size,keys.length,"one object for each row");};
const same=f=>assert.deepEqual(f.a.lists(),f.b.lists());
async function daily(t){
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});
 f.a.edit("task/addTask",{tid:"d",title:"daily",memo:"memo",due_date:due,repeat_period:"day",categories:["c"]});
 f.a.edit("task/createSubtask",{sid:"s1",title:"one"},"d");f.a.edit("task/createSubtask",{sid:"s2",title:"two"},"d");
 f.a.edit("task/updateSubtaskDone","d","s1",true);
 await f.settle();return f;
}
// What a released version leaves on the server: a second object for a row that is there already.
function secondObject(device,row,objectId){device.replica.enqueue([{objectId,baseVersion:"0",deleted:false,fields:[{slot:0,value:{...row,version:"0"}}]}]);}

test("two devices completing the same occurrence before a sync end with one done copy",async t=>{
 const f=await daily(t);
 f.a.edit("task/updateTaskDone","d",true);f.b.edit("task/updateTaskDone","d",true);
 await f.settle();
 for(const one of [f.a,f.b]){
  const {tasks,subtasks,relations}=one.lists();
  assert.deepEqual(tasks.map(task=>[task.tid,task.done,task.due_date]),[[copyId,true,due],["d",false,due+DAY]]);
  assert.deepEqual(subtasks.filter(item=>item.tid===copyId).map(item=>[item.title,item.done]).sort(),[["one",true],["two",false]]);
  assert.deepEqual(relations.map(item=>item.tid).sort(),["d",copyId].sort());
  onlyOnce(one);
 }
 same(f);
 // Either device goes on with it.
 f.b.edit("task/updateTaskTitle",copyId,"renamed");f.a.edit("task/addTask",{tid:"new",title:"new"});
 await f.settle(f.b,f.a,f.b);same(f);assert.equal(f.a.lists().tasks.length,3);
});

test("the device that syncs second keeps what it did after its completion",async t=>{
 const f=await daily(t);
 f.a.edit("task/updateTaskDone","d",true);
 f.b.edit("task/updateTaskDone","d",true);f.b.edit("task/updateTaskMemo",copyId,"written on b");f.b.edit("task/updateTaskTitle","d","still daily");
 await f.settle();same(f);onlyOnce(f.a);
 assert.deepEqual(f.a.lists().tasks.map(task=>[task.title,task.memo,task.done]),[["daily","written on b",true],["still daily","memo",false]]);
 // Completed on both again; taken back on one before the sync: the occurrence is open again on both.
 f.a.edit("task/updateTaskDone","d",true);
 f.b.edit("task/updateTaskDone","d",true);f.b.edit("task/undoRecurringCompletion","d",{due_date:due+DAY});
 await f.settle();same(f);onlyOnce(f.a);
 assert.deepEqual(f.a.lists().tasks.map(task=>[task.title,task.due_date]),[["daily",due],["still daily",due+DAY]]);
});

test("the same category put on many tasks on both devices is one relation each, in one sync",async t=>{
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});
 for(let i=0;i<8;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 await f.settle();
 for(const one of [f.a,f.b])for(let i=0;i<8;i++)one.edit("task/addTaskCategory","t"+i,"c");
 f.b.edit("task/deleteTaskCategory","t0","c");f.b.edit("task/updateTaskTitle","t1","after them");
 await f.settle(f.a,f.b,f.a);
 same(f);onlyOnce(f.a);
 assert.deepEqual(f.a.lists().relations.map(item=>item.tid).sort(),["t1","t2","t3","t4","t5","t6","t7"]);
 // One took it off again before the other put it on: it is on.
 f.a.edit("task/addTask",{tid:"x",title:"X"});await f.settle();
 f.a.edit("task/addTaskCategory","x","c");f.a.edit("task/deleteTaskCategory","x","c");f.b.edit("task/addTaskCategory","x","c");
 await f.settle();same(f);onlyOnce(f.b);
 assert.ok(f.a.lists().relations.some(item=>item.tid==="x"));
});

test("an account that already has two objects for one row opens, reads the same one everywhere and is cleaned by the next edit",async t=>{
 const f=await daily(t);
 f.a.edit("task/updateTaskDone","d",true);await f.settle();
 const kept=f.a.confirmed().filter(item=>item.row.entityId===copyId||item.row.parentId===copyId);
 assert.equal(kept.length,4);
 // Second objects, some with a smaller id than the first and some with a larger one.
 kept.forEach(({row},i)=>secondObject(f.b,row.entityType==="task"?{...row,fields:{...row.fields,title:"second"}}:row,(i%2?"f":"0").repeat(31)+i));
 // Pushed without the check of this version, as a released one does.
 const twins=f.b.replica.prepare;f.b.replica.prepare=async function(id,context){
  const draft=this.store.get("outbox",id),record=await require("@thread/e2ee/src/syncProtocol").createBatch({...context,counter:draft.counter,mutationId:id,changes:draft.changes});
  this.store.put("outbox",id,{...draft,status:"prepared",record:require("@thread/e2ee/src/protocol").encode(record)});return record;
 };
 await f.settle(f.b,f.a);f.b.replica.prepare=twins;
 assert.equal(f.a.confirmed().filter(item=>item.row.entityId===copyId).length,2);
 same(f);
 const shown=f.a.lists();
 assert.equal(shown.tasks.length,2);assert.equal(shown.subtasks.length,4);assert.equal(shown.relations.length,2);
 // An edit goes to the row that is shown and takes the others off the server, for released versions too.
 f.a.edit("task/updateTaskMemo",copyId,"edited");
 assert.equal(f.a.lists().tasks[0].memo,"edited");
 await f.settle();same(f);onlyOnce(f.a);onlyOnce(f.b);
 assert.deepEqual(f.b.lists().tasks.map(task=>[task.title,task.memo]),[[shown.tasks[0].title,"edited"],["daily","memo"]]);
});

test("deleting a row that is there twice deletes both; nothing comes back",async t=>{
 const f=await twoDevices(t);
 f.a.edit("task/addTask",{tid:"t",title:"T"});await f.settle();
 const [{objectId,row}]=f.a.confirmed();
 for(const id of ["0","f"])f.a.store.transaction(db=>{
  const object={objectId:id.repeat(32),baseVersion:"0",version:"1",deleted:false,fields:[{slot:0,value:row}]};
  for(const device of [f.a,f.b]){device.store.put("confirmed",object.objectId,object);device.store.put("visible",object.objectId,{...object,pending:false});}
  f.server.objects.set(object.objectId,{version:1n,deleted:false});
 });
 assert.equal(f.a.lists().tasks.length,1);
 f.a.edit("task/deleteTask","t");
 assert.deepEqual(f.a.lists().tasks,[]);
 await f.settle();
 assert.deepEqual([f.a.lists().tasks,f.b.lists().tasks],[[],[]]);
 assert.ok(["0".repeat(32),"f".repeat(32),objectId].every(id=>f.server.objects.get(id).deleted));
});

test("a row the other device sent while this one was offline is deleted with this one's own, not brought back",async t=>{
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});
 f.a.edit("task/addTask",{tid:"d",title:"daily",due_date:due,repeat_period:"day",categories:["c"]});await f.settle();
 f.a.edit("task/updateTaskDone","d",true);f.b.edit("task/updateTaskDone","d",true);
 await f.settle(f.a);
 // b gets a's copy but the connection goes before it can answer the conflict.
 const pull=f.b.engine.pull.bind(f.b.engine);let pulls=0;
 f.b.engine.pushPending=async()=>{throw Error("SYNC_UNAVAILABLE");};
 f.b.engine.pull=async until=>{pulls++;return pull(until);};
 await assert.rejects(f.b.sync(),/SYNC_UNAVAILABLE/);assert.equal(pulls,1);
 delete f.b.engine.pushPending;
 assert.equal(f.b.lists().tasks.length,2,"readable in between");
 f.b.edit("task/deleteTask",copyId);
 assert.deepEqual(f.b.lists().tasks.map(task=>task.tid),["d"]);
 await f.settle(f.b,f.a,f.b);same(f);
 assert.deepEqual(f.a.lists().tasks.map(task=>[task.tid,task.due_date]),[["d",due+DAY]]);
});

test("both sending at the same moment: two objects, still one row on both devices",async t=>{
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});f.a.edit("task/addTask",{tid:"t",title:"T"});await f.settle();
 f.a.edit("task/addTaskCategory","t","c");f.b.edit("task/addTaskCategory","t","c");
 // a's request is accepted after b's last pull and before b's own request.
 f.server.onPush=async(record,accept)=>{f.server.onPush=null;await f.a.sync();return accept();};
 await f.b.sync();await f.settle();
 same(f);assert.deepEqual(f.a.lists().relations,[{tid:"t",cid:"c"}]);
 f.b.edit("task/deleteTaskCategory","t","c");
 await f.settle();same(f);assert.deepEqual(f.a.lists().relations,[]);onlyOnce(f.a);
});

test("a backup made while a row is there twice can be restored",async t=>{
 const {restoreCopies}=require("../public/electron/e2ee/backupCopies"),f=await twoDevices(t),target=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});f.a.edit("task/addTask",{tid:"t",title:"T",categories:["c"]});await f.settle();
 const records=f.a.confirmed().map(({objectId,row})=>({id:"backup-record-"+objectId,value:{bucket:"confirmed",id:objectId,value:{objectId,version:"1",deleted:false,fields:[{slot:0,value:row}]}}}));
 for(const record of [...records]){
  const row=record.value.value.fields[0].value,id="0".repeat(31)+records.length;
  records.push({id:"backup-record-"+id,value:{...record.value,id,value:{...record.value.value,objectId:id,fields:[{slot:0,value:{...row,fields:{...row.fields,...(row.fields.title?{title:row.fields.title+" shown"}:{})}}}]}}});
 }
 const backup={entries:(bucket,from)=>records.filter(row=>row.id>from).sort((x,y)=>x.id<y.id?-1:1)};
 assert.equal(restoreCopies(target.a.replica,backup,"backup-1").count,2);
 const lists=target.a.lists();
 // The same one of the two as the app shows.
 assert.deepEqual([lists.tasks.map(task=>task.title),lists.categories.map(item=>item.title),lists.relations.length],[["T shown"],["C shown"],1]);
});
