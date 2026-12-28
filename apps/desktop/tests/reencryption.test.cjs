const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs"),job=require("../public/electron/e2ee/reencryption");

// Re-encryption takes the vault in batches of up to 100 objects. A batch over the size of one edit
// was refused and the job paused for good; so did a batch with a deleted object (the server takes no
// write on one) or one another device changed meanwhile. Synthetic vaults, keys and server only.
const MEMO="가".repeat(10000);
const versions=device=>new Map(device.confirmed().map(item=>[item.objectId,device.store.get("confirmed",item.objectId).version]));
const authority=device=>device.store.put("recovery","$last-sync-authority",{epoch:"1",keyGeneration:1,cursor:device.replica.cursor(),head:"synthetic"});
// The app's order: a sync, its authority, then the next batch (workspaceService.syncEncrypted).
async function run(device,between){
 authority(device);if(!job.execute(device.replica,"status"))job.execute(device.replica,"start",{confirmed:true});
 for(let i=0;i<40;i++){
  job.advance(device.replica);const status=job.execute(device.replica,"status");
  if(["DONE","PAUSED"].includes(status.phase))return status;
  await between?.(i);await device.sync();authority(device);
 }
 assert.fail("the job goes on for ever");
}
// Every live object was written again.
function rewritten(device,before){for(const [id,version] of versions(device))if(before.has(id))assert.ok(BigInt(version)>BigInt(before.get(id)),"object "+id+" was left out");}

test("tasks with long memos are re-encrypted in batches that can be sent",async t=>{
 const f=await twoDevices(t);
 for(let i=0;i<45;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i,memo:MEMO});
 for(let i=0;i<130;i++)f.a.edit("task/createSubtask",{sid:"s"+i,title:"S"+i},"t0");
 await f.settle();const before=versions(f.a),lists=f.a.lists();
 const status=await run(f.a);
 assert.deepEqual([status.phase,status.count],["DONE",175]);
 rewritten(f.a,before);assert.deepEqual(f.a.lists(),lists);
 await f.settle();assert.deepEqual(f.b.lists(),lists);assert.equal(f.server.conflicts,0);
});

test("deleted objects are passed over, a hundred in a row too",async t=>{
 const f=await twoDevices(t);
 for(let i=0;i<8;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 f.a.edit("task/addTask",{tid:"gone",title:"gone"});for(let i=0;i<240;i++)f.a.edit("task/createSubtask",{sid:"s"+i,title:"S"+i},"gone");
 await f.settle();for(let i=0;i<240;i++)f.a.edit("task/deleteSubtask","gone","s"+i);f.a.edit("task/deleteTask","gone");
 await f.settle();const before=versions(f.a);
 const status=await run(f.a);
 assert.deepEqual([status.phase,status.count],["DONE",8]);rewritten(f.a,before);
 assert.equal(f.server.conflicts,0);
});

test("a batch another device changed first is taken again, and its change stays",async t=>{
 const f=await twoDevices(t);
 for(let i=0;i<8;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 await f.settle();const before=versions(f.a);
 const status=await run(f.a,async i=>{if(i===0){f.b.edit("task/updateTaskTitle","t3","from b");await f.b.sync();}});
 assert.equal(status.phase,"DONE");rewritten(f.a,before);
 await f.settle();assert.equal(f.b.lists().tasks[3].title,"from b");assert.deepEqual(f.a.lists(),f.b.lists());
});

test("a job an older version left stopped on such a batch goes on",async t=>{
 const f=await twoDevices(t);for(let i=0;i<8;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i});
 await f.settle();authority(f.a);const before=versions(f.a);
 f.a.store.put("recovery","$reencryption-job",{id:"0".repeat(32),phase:"PAUSED",reason:"REENCRYPTION_RECEIPT_REQUIRED",epoch:"1",generation:1,after:"",count:0,
  pending:"1".repeat(32),next:[...before.keys()].at(-1),batchCount:8,verified:false});
 assert.equal(job.execute(f.a.replica,"step",{confirmed:true}).phase,"WAITING");
 await f.a.sync();assert.equal((await run(f.a)).phase,"DONE");rewritten(f.a,before);
});
