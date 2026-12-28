const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs");
const {restoreCopies}=require("../public/electron/e2ee/backupCopies"),{planReminders}=require("@thread/e2ee/src/model/reminders");

// One device deletes a task or a category while the other, offline, adds a subtask to that task or
// puts the category on a task. The server sees unrelated objects and takes both, so the added row
// stays without its task or category. The PC list then stopped updating for good (MISSING_PARENT,
// MISSING_CATEGORY), and the category could not be deleted nor the repeating task completed any
// more, on any device. Synthetic vaults, keys and server only.
const DAY=86400000,due=Date.parse("2026-10-21T14:59:00Z");
const whole=lists=>{
 const tasks=new Set(lists.tasks.map(row=>row.tid)),categories=new Set(lists.categories.map(row=>row.cid));
 assert.deepEqual(lists.subtasks.filter(row=>!tasks.has(row.tid)),[]);
 assert.deepEqual(lists.relations.filter(row=>!tasks.has(row.tid)||!categories.has(row.cid)),[]);
};
// The stored subtasks and categories on tasks that miss their task or category.
function leftovers(device){
 const rows=device.confirmed().map(item=>item.row),has=(type,id)=>rows.some(row=>row.entityType===type&&row.entityId===id);
 return rows.filter(row=>row.entityType==="subtask"?!has("task",row.parentId):
  row.entityType==="taskCategory"&&row.fields.present&&(!has("task",row.parentId)||!has("category",row.entityId))).map(row=>row.entityId).sort();
}
const same=f=>{assert.deepEqual(f.a.lists(),f.b.lists());whole(f.a.lists());};
// t: a repeating task with a subtask and no category; u: another task; categories c, k.
async function start(t){
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});f.a.edit("category/createCategory",{cid:"k",title:"K"});
 f.a.edit("task/addTask",{tid:"t",title:"T",memo:"memo",due_date:due,repeat_period:"day",categories:["k"]});
 f.a.edit("task/createSubtask",{sid:"own",title:"own"},"t");f.a.edit("task/addTask",{tid:"u",title:"U"});
 await f.settle();return f;
}
// What one device does (a) while the other (b) does not know, and the row it leaves.
const cases=[
 ["a subtask on a deleted task",f=>{f.a.edit("task/deleteTask","t");f.b.edit("task/createSubtask",{sid:"s",title:"S"},"t");},"s"],
 ["a category on a deleted task",f=>{f.a.edit("task/deleteTask","t");f.b.edit("task/addTaskCategory","t","c");},"c"],
 ["a deleted category on a task",f=>{f.a.edit("category/deleteCategory","c");f.b.edit("task/addTaskCategory","t","c");},"c"],
];
for(const [name,act,left] of cases)for(const order of ["ab","ba"])test(name+": every list goes on, nothing else is lost ("+order+")",async t=>{
 const f=await start(t),[first,second]=order==="ab"?[f.a,f.b]:[f.b,f.a];
 act(f);await f.settle(first,second,first);
 assert.deepEqual(leftovers(f.a),[left]);
 same(f);
 const task=name.startsWith("a deleted category");
 assert.deepEqual(f.a.lists().tasks.map(row=>row.tid),task?["t","u"]:["u"]);
 assert.deepEqual(f.a.lists().subtasks.map(row=>row.sid),task?["own"]:[]);
 assert.deepEqual(f.a.lists().relations,task?[{tid:"t",cid:"k"}]:[]);
 assert.ok(planReminders(f.a.lists(),{enabled:true},{now:due-DAY,limit:10}));
});

test("a task made in a category another device deletes stays, without it",async t=>{
 const f=await start(t);
 f.a.edit("category/deleteCategory","c");f.b.edit("task/addTask",{tid:"n",title:"N",categories:["c","k"]});
 await f.settle();same(f);
 assert.ok(f.a.lists().tasks.some(row=>row.tid==="n"));
 assert.deepEqual(f.a.lists().relations.filter(row=>row.tid==="n"),[{tid:"n",cid:"k"}]);
});

test("a repeating task left with a deleted category can still be completed",async t=>{
 const f=await start(t);cases[2][1](f);await f.settle();
 f.b.edit("task/updateTaskDone","t",true);await f.settle(f.b,f.a,f.b);same(f);
 const [copy,task]=f.a.lists().tasks;
 assert.deepEqual([copy.title,copy.done,task.tid,task.due_date],["T",true,"t",due+DAY]);
 assert.deepEqual(f.a.lists().relations.map(row=>row.cid),["k","k"]);
});

for(const topic of ["category/deleteCategory","category/deleteCategoryInUse","category/deleteCategoryWithTasks"])
 test("a category left on a deleted task can still be deleted: "+topic,async t=>{
  const f=await start(t);cases[1][1](f);await f.settle();
  f.a.edit(topic,"c");await f.settle();same(f);
  assert.deepEqual(f.b.lists().categories.map(row=>row.cid),["k"]);assert.deepEqual(f.b.lists().tasks.map(row=>row.tid),["u"]);
  // A category a live task has is still refused by the plain delete.
  f.a.edit("task/addTaskCategory","u","k");assert.throws(()=>f.a.edit("category/deleteCategory","k"),/CATEGORY_IN_USE/);
 });

test("undo of the task delete brings the task back as it was on that device; the other's subtask stays out",async t=>{
 const f=await start(t);cases[0][1](f);await f.settle();
 f.a.edit("task/restoreTask",{tid:"t2",restoredFrom:"t",title:"T",memo:"memo",due_date:due,repeat_period:"day",categories:["k","c"],subtasks:[{title:"own"}],nextId:"u"});
 await f.settle();same(f);
 assert.deepEqual(f.b.lists().tasks.map(row=>[row.tid,row.title,row.memo,row.due_date]),[["t2","T","memo",due],["u","U","",0]]);
 assert.deepEqual(f.b.lists().subtasks.map(row=>[row.tid,row.title]),[["t2","own"]]);
 assert.deepEqual(f.b.lists().relations.map(row=>row.cid).sort(),["c","k"]);
});

// Released versions still stop on such a row, so the next edit deletes it on the server.
for(const [name,act] of cases)for(const editor of ["a","b"])test(name+" is removed by the next edit of either device ("+editor+")",async t=>{
 const f=await start(t);act(f);await f.settle();
 assert.equal(leftovers(f.b).length,1);const before=f[editor].lists();
 f[editor].edit("task/updateTaskTitle","u","U2");
 await f.settle(f[editor],f.a,f.b,f.a);
 assert.deepEqual([leftovers(f.a),leftovers(f.b)],[[],[]]);same(f);
 assert.deepEqual(f.a.lists().tasks.map(row=>row.tid),before.tasks.map(row=>row.tid));
 assert.deepEqual([f.a.lists().subtasks,f.a.lists().relations],[before.subtasks,before.relations]);
});

test("both devices removing the same leftover at once settle",async t=>{
 const f=await start(t);cases[0][1](f);await f.settle();
 f.a.edit("task/updateTaskTitle","u","A");f.b.edit("task/updateTaskMemo","u","B");
 await f.settle(f.a,f.b,f.a);same(f);
 assert.deepEqual(leftovers(f.a),[]);assert.deepEqual([f.a.lists().tasks[0].title,f.a.lists().tasks[0].memo],["A","B"]);
});

test("a row whose task is only still to come is kept and shows up with it",async t=>{
 const f=await start(t);
 const put=(row,n)=>f.a.replica.enqueue([{objectId:String(n).repeat(32),baseVersion:"0",deleted:false,fields:[{slot:0,value:{operation:"upsert",version:"0",...row}}]}]);
 put({entityType:"subtask",entityId:"early",parentId:"later",fields:{title:"early",done:false,done_at:0,due_date:0,created_at:1}},7);
 await f.settle();same(f);
 for(const one of [f.a,f.b]){one.edit("task/updateTaskTitle","u","edit "+(one===f.a));await f.settle();}
 assert.deepEqual(leftovers(f.b),["early"]);
 put({entityType:"task",entityId:"later",fields:{title:"later",memo:"",done:false,done_at:0,due_date:0,repeat_period:"",repeat_start_at:0,recurrence_generation:"0",sort_rank:"1",created_at:1}},8);
 await f.settle();same(f);
 assert.deepEqual(f.b.lists().subtasks.filter(row=>row.tid==="later").map(row=>row.sid),["early"]);
});

test("a leftover this device has not sent yet is not touched before it is through",async t=>{
 const f=await start(t);f.a.edit("task/deleteTask","t");await f.a.sync();
 f.b.edit("task/createSubtask",{sid:"s",title:"S"},"t");
 // The delete arrives, the create does not get out.
 f.server.onPush=()=>{throw Error("SYNC_UNAVAILABLE");};
 await assert.rejects(f.b.sync(),/SYNC_UNAVAILABLE/);f.server.onPush=null;
 whole(f.b.lists());f.b.edit("task/updateTaskTitle","u","U2");
 await f.settle(f.b,f.a,f.b);same(f);
 f.b.edit("task/updateTaskTitle","u","U3");await f.settle(f.b,f.a,f.b);assert.deepEqual(leftovers(f.a),[]);
});

test("a delete the server has not taken yet removes nothing of the other device: it can still be taken back",async t=>{
 const f=await start(t),group=require("../public/electron/e2ee/groupConflict");
 f.b.edit("task/createSubtask",{sid:"s",title:"S"},"t");f.b.edit("task/addTaskCategory","t","c");await f.b.sync();
 f.a.edit("task/deleteTask","t");
 // What the other device added arrives; the delete does not get out.
 f.server.onPush=()=>{throw Error("SYNC_UNAVAILABLE");};await assert.rejects(f.a.sync(),/SYNC_UNAVAILABLE/);f.server.onPush=null;
 whole(f.a.lists());f.a.edit("task/updateTaskTitle","u","U2");
 const gone=new Set(f.a.replica.pending().flatMap(row=>row.value.changes).filter(change=>change.deleted).map(change=>change.objectId));
 assert.deepEqual(f.a.confirmed().filter(item=>gone.has(item.objectId)).map(item=>item.row.entityId).sort(),["own","t"]);
 // The server's version is kept after all: the task is back with what the other device added.
 f.a.store.put("recovery","$last-sync-authority",{epoch:"1",keyGeneration:2,cursor:f.a.replica.cursor(),head:"synthetic"});
 group.resolve(f.a.replica,{confirmed:true,choice:"current",expectedRevision:group.review(f.a.replica).revision});
 await f.settle();same(f);
 assert.deepEqual(f.a.lists().subtasks.map(row=>row.sid).sort(),["own","s"]);
 assert.deepEqual(f.a.lists().relations.map(row=>row.cid).sort(),["c","k"]);
});

test("a backup made while such rows are there can be restored, also into an account that has them",async t=>{
 const f=await start(t);cases[0][1](f);
 f.a.edit("category/deleteCategory","c");f.b.edit("task/addTaskCategory","u","c");await f.settle();
 assert.deepEqual(leftovers(f.a),["c","s"]);
 const records=f.a.store.entries("visible","",256).map(({value})=>({id:"backup-record-visible-"+value.objectId,value:{bucket:"visible",id:value.objectId,value}}));
 const source={entries:(bucket,after,limit)=>records.filter(row=>row.id>after).sort((x,y)=>x.id<y.id?-1:1).slice(0,limit)};
 assert.equal(restoreCopies(f.b.replica,source,"b1").phase,"COPIES_QUEUED");
 await f.settle(f.b,f.a,f.b);same(f);
 assert.deepEqual(f.a.lists().tasks.map(row=>row.title),["U","U"]);
});
