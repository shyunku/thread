const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs"),group=require("../public/electron/e2ee/groupConflict");
const {leftoverRows}=require("@thread/e2ee/src/model/entities");

// "Keep this device's version" for everything pending queued up to 100 objects as one draft, which
// was refused whole when it was too large. Synthetic vaults, keys and server only.
const MEMO="가".repeat(10000);
const authority=device=>device.store.put("recovery","$last-sync-authority",{epoch:"1",keyGeneration:1,cursor:device.replica.cursor(),head:"synthetic"});
const keepLocal=device=>{authority(device);const {revision,canResolve}=group.review(device.replica);assert.equal(canResolve,true);const request={confirmed:true,choice:"local",expectedRevision:revision};return {request,result:group.resolve(device.replica,request)};};

// Sends what a has queued; after each part the other device lists only these tasks outside a secret
// category, and no row without its task or category reaches it (released versions stop on one).
async function partByPart(f,open){
 let parts=0;
 f.server.onPush=async(record,accept)=>{
  const result=accept();parts++;await f.b.sync();
  const lists=f.b.lists(),secret=new Set(lists.categories.filter(row=>row.secret).map(row=>row.cid));
  const hidden=new Set(lists.relations.filter(row=>secret.has(row.cid)).map(row=>row.tid));
  assert.deepEqual(lists.tasks.filter(row=>!hidden.has(row.tid)).map(row=>row.tid),open,"tasks that show after part "+parts);
  assert.equal(leftoverRows(f.b.confirmed().map(item=>item.row)).size,0,"rows without their task or category after part "+parts);
  return result;
 };
 await f.a.sync();f.server.onPush=null;assert.ok(parts>1);
}

test("keeping the local version of many large edits queues them in parts that can be sent",async t=>{
 const f=await twoDevices(t);
 for(let i=0;i<30;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 await f.settle();for(let i=0;i<30;i++)f.a.edit("task/updateTaskMemo","t"+i,MEMO+i);
 const originals=f.a.replica.pending(),local=f.a.lists(),{request,result}=keepLocal(f.a),queued=f.a.replica.pending();
 assert.equal(result.archived,30);assert.ok(queued.length>1&&queued.some(row=>row.id===result.newId));
 for(const row of originals)assert.deepEqual(f.a.store.get("recovery","$resolved-group-"+request.expectedRevision+"-"+row.id),row.value);
 // Asked again (a lost answer): the same answer, nothing queued twice.
 assert.deepEqual(group.resolve(f.a.replica,request),result);assert.equal(f.a.replica.pending().length,queued.length);
 assert.deepEqual(f.a.lists().tasks.map(row=>row.memo),local.tasks.map(row=>row.memo));
 await f.settle();assert.deepEqual(f.a.lists(),f.b.lists());assert.deepEqual(f.b.lists().tasks.map(row=>row.memo),local.tasks.map(row=>row.memo));
});

test("each part is right on its own: a deleted secret category goes after its tasks",async t=>{
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C",secret:true});
 for(let i=0;i<45;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i,memo:MEMO,categories:["c"]});
 f.a.edit("task/addTask",{tid:"open",title:"open"});await f.settle();
 // The category is the first object touched and the last one deleted.
 f.a.edit("category/updateCategoryTitle","c","renamed");f.a.edit("category/deleteCategoryWithTasks","c");
 keepLocal(f.a);assert.ok(f.a.replica.pending().length>1);
 await partByPart(f,["open"]);
 await f.settle();assert.deepEqual(f.b.lists().tasks.map(row=>row.tid),["open"]);assert.deepEqual(f.b.lists().categories,[]);
});

test("each part is right on its own: tasks go with their secret category, before their subtasks",async t=>{
 const f=await twoDevices(t);f.a.edit("category/createCategory",{cid:"s",title:"S",secret:true});
 f.a.edit("task/addTask",{tid:"open",title:"open"});f.a.edit("task/addTask",{tid:"moved",title:"moved",categories:["s"]});await f.settle();
 for(let i=0;i<31;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i,memo:MEMO});
 f.a.edit("task/createSubtask",{sid:"sub",title:"Sub"},"t30");
 // Made and put on the tasks only after them. "moved" is in it before its old category turns normal.
 f.a.edit("category/createCategory",{cid:"c",title:"C",secret:true});for(let i=0;i<31;i++)f.a.edit("task/addTaskCategory","t"+i,"c");
 f.a.edit("category/updateCategoryTitle","s","S2");f.a.edit("task/addTaskCategory","moved","c");f.a.edit("category/updateCategorySecret","s",false);
 const local=f.a.lists();keepLocal(f.a);assert.deepEqual(f.a.lists(),local);
 await partByPart(f,["open"]);await f.settle();assert.deepEqual(f.b.lists(),local);
});

test("one row too large to send still refuses the whole choice and changes nothing",async t=>{
 const f=await twoDevices(t);for(let i=0;i<3;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 await f.settle();for(let i=0;i<3;i++)f.a.edit("task/updateTaskMemo","t"+i,"m"+i);
 // Queued by an older version, which did not measure it.
 const row=f.a.replica.pending()[1],changes=row.value.changes.map(change=>({...change,fields:[{slot:0,value:{...change.fields[0].value,fields:{...change.fields[0].value.fields,memo:"x".repeat(600000)}}}]}));
 f.a.store.put("outbox",row.id,{...row.value,changes,bases:[]});authority(f.a);
 const before=f.a.store.entries("outbox"),{revision}=group.review(f.a.replica);
 assert.throws(()=>group.resolve(f.a.replica,{confirmed:true,choice:"local",expectedRevision:revision}),/ENCODING_SIZE/);
 assert.deepEqual(f.a.store.entries("outbox"),before);
});

test("the choice is not refused on an account that has a row without its task",async t=>{
 const f=await twoDevices(t);f.a.edit("task/addTask",{tid:"t",title:"T"});f.a.edit("task/addTask",{tid:"u",title:"U"});await f.settle();
 f.a.edit("task/deleteTask","t");f.b.edit("task/createSubtask",{sid:"s",title:"S"},"t");await f.settle();
 f.b.replica.enqueue(f.b.confirmed().filter(item=>item.row.entityId==="u").map(({objectId,row})=>({objectId,baseVersion:"1",deleted:false,fields:[{slot:0,value:{...row,fields:{...row.fields,title:"kept"}}}]})));
 assert.equal(keepLocal(f.b).result.phase,"QUEUED");await f.settle(f.b,f.a,f.b);
 assert.deepEqual(f.a.lists().tasks.map(row=>row.title),["kept"]);
});
