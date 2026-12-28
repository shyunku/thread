const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
const p=require("../public/electron/e2ee/protocol"),sync=require("../public/electron/e2ee/syncProtocol");
const {rebaseChange}=require("../public/electron/e2ee/rebase");
const {createReadRequest}=require("../public/electron/e2ee/readProtocol");
const photos=require("@thread/e2ee/src/model/photos");
const {occurrenceID}=require("../public/electron/e2ee/recurrence");

// Task photos in the row (#114): the field, its commands, the merge and the size it may reach.
// Synthetic local vaults and ids only.
function adapter(t,now){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-photo-model-"));
 const store=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,3),scope:{environment:"development",accountId:"fixture",vaultId:"vault"},create:true});
 t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
 return new ApplicationAdapter(new EncryptedReplica(store,{vaultId:"vault",epoch:"1",deviceId:"owner"}),now?{now}:{});
}
const hex=n=>n.toString(16).padStart(32,"0");
function photo(n,extra={}){
 return {id:hex(n),full:hex(1000+n),preview:hex(2000+n),key:"k".repeat(43),mime:"image/jpeg",width:2560,height:1920,size:500000+n,name:"사진 "+n+".jpg",added_at:1700000000000+n,...extra};
}
const task=(app,tid)=>app.lists().tasks.find(row=>row.tid===tid);
const ids=list=>(list||[]).map(item=>item.id);

test("addTask takes checked photos; the photo commands add, remove, expire and replace a blob",t=>{
 const app=adapter(t);
 app.mutate("task/addTask",[{tid:"a",title:"A",photos:[photo(1)]}]);
 assert.deepEqual(task(app,"a").photos,[photo(1)]);
 assert.throws(()=>app.mutate("task/addTask",[{tid:"b",title:"B",photos:[{...photo(2),key:"bad"}]}]),/INVALID_PHOTO/);
 assert.throws(()=>app.mutate("task/addTask",[{tid:"b",title:"B",photos:[photo(2),photo(2)]}]),/INVALID_PHOTO/);
 assert.throws(()=>app.mutate("task/addTask",[{tid:"b",title:"B",photos:[{...photo(2),width:1.5}]}]),/INVALID_PHOTO/);
 app.mutate("task/addTaskPhotos",["a",[photo(2),photo(3)]]);
 assert.deepEqual(ids(task(app,"a").photos),[hex(1),hex(2),hex(3)]);
 // A retry after the change was made queues nothing.
 assert.throws(()=>app.mutate("task/addTaskPhotos",["a",[photo(2)]]),/PHOTO_EXISTS/);
 // New photos must be exactly the known keys with a short name.
 assert.throws(()=>app.mutate("task/addTaskPhotos",["a",[{...photo(4),extra:"x"}]]),/INVALID_PHOTO/);
 assert.throws(()=>app.mutate("task/addTaskPhotos",["a",[{...photo(4),name:"가".repeat(30)+".jpg"}]]),/INVALID_PHOTO/);
 app.mutate("task/removeTaskPhoto",["a",hex(2)]);
 assert.deepEqual(ids(task(app,"a").photos),[hex(1),hex(3)]);
 assert.throws(()=>app.mutate("task/removeTaskPhoto",["a",hex(2)]),/PHOTO_NOT_FOUND/);
 app.mutate("task/expireTaskPhotos",["a",[hex(1)],1800000000000]);
 assert.equal(task(app,"a").photos[0].expired_at,1800000000000);
 assert.throws(()=>app.mutate("task/expireTaskPhotos",["a",[hex(1)],1800000000001]),/PHOTO_UNCHANGED/);
 // Uploaded again under a new id: the expiry goes; only while the row still lists the old id.
 assert.throws(()=>app.mutate("task/replaceTaskPhotoBlob",["a",hex(1),{from:hex(9999),to:hex(5555)}]),/PHOTO_UNCHANGED/);
 app.mutate("task/replaceTaskPhotoBlob",["a",hex(1),{from:hex(1001),to:hex(5555)}]);
 assert.deepEqual(task(app,"a").photos[0],{...photo(1),full:hex(5555)});
 // Edits that do not touch photos keep them (as PC 2.6.x and phone 2.x do).
 app.mutate("task/updateTaskTitle",["a","A2"]);
 assert.deepEqual(ids(task(app,"a").photos),[hex(1),hex(3)]);
 assert.throws(()=>app.mutate("task/addTaskPhotos",["gone",[photo(7)]]),/ENTITY_DELETED/);
});

test("a task takes at most PHOTO_LIMIT photos; a newer app's extra keys are kept on copies",t=>{
 const app=adapter(t);
 assert.equal(photos.PHOTO_LIMIT,8);
 app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 app.mutate("task/addTaskPhotos",["a",Array.from({length:photos.PHOTO_LIMIT},(_,i)=>photo(i+1))]);
 assert.throws(()=>app.mutate("task/addTaskPhotos",["a",[photo(99)]]),/PHOTO_LIMIT/);
 assert.throws(()=>app.mutate("task/addTask",[{tid:"b",title:"B",photos:Array.from({length:photos.PHOTO_ROW_MAX+1},(_,i)=>photo(i+1))}]),/PHOTO_LIMIT/);
 const newer={...photo(50),caption:"future field",rotation:90};
 app.mutate("task/addTask",[{tid:"c",title:"C",photos:[newer]}]);
 app.mutate("task/duplicateTask",["c",{tid:"c2"}]);
 assert.deepEqual(task(app,"c2").photos,[newer]);
});

test("duplicate and restore carry photos; a recurring completion's copy lists the same blobs",t=>{
 const clock=Date.parse("2026-12-02T00:00:00Z"),app=adapter(t,()=>clock);
 app.mutate("task/addTask",[{tid:"a",title:"A",photos:[photo(1),photo(2)]}]);
 app.mutate("task/duplicateTask",["a",{tid:"copy"}]);
 assert.deepEqual(task(app,"copy").photos,[photo(1),photo(2)]);
 // A broken entry (another app's bug) is left behind by a copy instead of failing it.
 const {expand}=require("@thread/e2ee/src/model/entities");
 const view={rows:app.view().rows.map(row=>row.entityId==="a"?{...row,fields:{...row.fields,photos:[photo(1),{id:"broken"}]}}:row)};
 assert.deepEqual(expand("task/duplicateTask",["a",{tid:"x"}],view,clock)[0][1][0].photos,[photo(1)]);
 app.mutate("task/deleteTask",["a"]);
 app.mutate("task/restoreTask",[{tid:"back",title:"A",photos:[photo(1)]}]);
 assert.deepEqual(task(app,"back").photos,[photo(1)]);
 app.mutate("task/restoreTask",[{tid:"plain",title:"B"}]);
 assert.equal(task(app,"plain").photos,undefined);
 // The recurring completion copies every field (recurrence.js): both rows list the blobs.
 const due=Date.parse("2026-12-01T14:59:00Z");
 app.mutate("task/addTask",[{tid:"r",title:"R",due_date:due,repeat_period:"day",photos:[photo(3)]}]);
 app.mutate("task/updateTaskDone",["r",true]);
 const clone=task(app,occurrenceID("fixture","r","0","task",due));
 assert.equal(clone.done,true);
 assert.deepEqual(clone.photos,[photo(3)]);
 assert.deepEqual(task(app,"r").photos,[photo(3)]);
});

test("rebase merges a task's photos by id: both sides' additions stay, removals apply",()=>{
 const row=list=>({entityType:"task",entityId:"t",operation:"upsert",version:"1",fields:{title:"T",updated_at:1,...(list?{photos:list}:{})}});
 const object=(list,version)=>({objectId:"o1",version,deleted:false,fields:[{slot:0,value:row(list)}]});
 const merge=(base,local,current)=>{
  const change={objectId:"o1",baseVersion:"1",deleted:false,fields:[{slot:0,value:row(local)}]};
  // null: nothing left to send, the server's version stands.
  const next=rebaseChange(object(base,"1"),change,object(current,"2"));
  return next?next.fields[0].value.fields.photos:current;
 };
 const A=photo(1),B=photo(2),C=photo(3);
 // Two devices each added a photo.
 assert.deepEqual(ids(merge([A],[A,B],[A,C])),[hex(1),hex(3),hex(2)]);
 // Removed here, added there.
 assert.deepEqual(ids(merge([A,B],[B],[A,B,C])),[hex(2),hex(3)]);
 // Removed there, kept here: stays removed.
 assert.equal(merge([A,B],[A,B,C],[A]).length,2);
 assert.deepEqual(ids(merge([A,B],[A,B,C],[A])),[hex(1),hex(3)]);
 // Changed here only (expired), unchanged there: this side's.
 assert.equal(merge([A],[{...A,expired_at:5}],[A,C])[0].expired_at,5);
 // Changed on both sides: the version that reached the server first.
 assert.equal(merge([A],[{...A,expired_at:5}],[{...A,full:hex(7777)}])[0].full,hex(7777));
 // Removed here but changed there: kept as changed there.
 assert.deepEqual(merge([A],[],[{...A,expired_at:9}]),[{...A,expired_at:9}]);
 // The first photo on both sides.
 assert.deepEqual(ids(merge(undefined,[A],[B])),[hex(2),hex(1)]);
 // A row of an older app without the field: this device's photos stay.
 assert.deepEqual(ids(merge(undefined,[A],undefined)),[hex(1)]);
 assert.equal(photos.mergePhotos([A],[A],undefined,(x,y)=>JSON.stringify(x)===JSON.stringify(y)),undefined);
});

test("row size: a task at the photo limit keeps a 100-row draft (re-encryption) under 1 MiB",async()=>{
 const device=await p.createDevice(),key=Buffer.alloc(32,1),deviceId="d".repeat(32);
 const state={vaultId:"v".repeat(64),revision:100000,keyGeneration:100,devices:new Map([[deviceId,{role:"write",signingKey:device.signing.publicKey}]])};
 // Worst case: the longest 64-byte names, every time and period field at its widest, expired.
 const name="가".repeat(19)+".jpeg",big=n=>({...photo(n),width:16384,height:16384,size:8388608,name,added_at:253402300799999,expired_at:253402300799999});
 const row=(n,memo="")=>({entityType:"task",entityId:"8f1c2d3e-4b5a-4c6d-8e7f-901a2b3c4d5e",operation:"upsert",version:"18446744073709551614",
  fields:{title:"가".repeat(100),memo,created_at:253402300799999,done:true,done_at:253402300799999,due_date:253402300799999,repeat_period:"month",
   repeat_start_at:253402300799999,recurrence_generation:"18446744073709551614",sort_rank:"18446744073709551614000",updated_at:253402300799999,
   important:true,start_offset:253402300799,alert_start:"off",alert_end:"off",photos:Array.from({length:n},(_,i)=>big(i))}});
 photos.photoList(row(photos.PHOTO_LIMIT).fields.photos);
 assert.equal(p.encode(big(0)).length<=340,true);
 async function entry(rows){
  const changes=rows.map((r,i)=>({objectId:hex(i),baseVersion:"18446744073709551613",deleted:false,fields:[{slot:0,value:r}]}));
  const bases=rows.map((r,i)=>({objectId:hex(i),value:{objectId:hex(i),version:"18446744073709551613",deleted:false,fields:[{slot:0,value:r}],pending:true}}));
  const record=await sync.createBatch({state,epoch:"e".repeat(36),deviceId,device,counter:"18446744073709551614",mutationId:"f".repeat(32),key,changes});
  return p.encode({status:"prepared",counter:"18446744073709551614",changes,bases,record:p.encode(record)}).length;
 }
 const atLimit=p.encode(row(photos.PHOTO_LIMIT)).length,without=p.encode(row(0)).length;
 assert.equal(atLimit-without<=photos.PHOTO_LIMIT*340,true);
 const draft=await entry(Array.from({length:100},()=>row(photos.PHOTO_LIMIT)));
 assert.equal(draft<p.MAX_BYTES,true,"100 rows at the limit: "+draft);
 await assert.rejects(entry(Array.from({length:100},()=>row(photos.PHOTO_LIMIT+1))),/ENCODING_SIZE/);
 // One edit of a row at the merge maximum with the longest memo stays far below 1 MiB.
 assert.equal(await entry([row(photos.PHOTO_ROW_MAX,"가".repeat(10000))])<200*1024,true);
});

test("blob request proofs: the five operations and their exact parameters",async()=>{
 const device=await p.createDevice(),deviceId="device1";
 const state={vaultId:"vault",revision:3,keyGeneration:1,devices:new Map([[deviceId,{role:"write",signingKey:device.signing.publicKey}]])};
 const make=(operation,parameters)=>createReadRequest({state,epoch:"epoch",deviceId,device,operation,parameters});
 const sha=Buffer.alloc(32,9);
 const put=await make("blob-put",{blobId:hex(1),size:10,sha256:sha});
 assert.equal(put.body.operation,"blob-put");assert.deepEqual(put.body.parameters,{blobId:hex(1),size:10,sha256:sha});
 assert.equal(put.body.expiresAt-Date.now()<=5*60000,true);
 await p.verify(device.signing.publicKey,"request",put.body,put.signature);
 for(const [operation,parameters] of [["blob-get",{blobId:hex(1)}],["blob-delete",{blobId:hex(1)}],["blob-list",{after:""}],["blob-list",{after:hex(3)}],["blob-usage",{}]])
  assert.equal((await make(operation,parameters)).body.operation,operation);
 for(const [operation,parameters] of [["blob-put",{blobId:hex(1),size:0,sha256:sha}],["blob-put",{blobId:hex(1),size:8388609,sha256:sha}],
  ["blob-put",{blobId:hex(1),size:1,sha256:Buffer.alloc(31)}],["blob-put",{blobId:"G".repeat(32),size:1,sha256:sha}],["blob-put",{blobId:hex(1),size:1,sha256:sha,extra:1}],
  ["blob-get",{blobId:hex(0xabc).toUpperCase()}],["blob-delete",{}],["blob-list",{after:"x"}],["blob-usage",{after:""}],["blob-copy",{}]])
  await assert.rejects(make(operation,parameters),/INVALID_SYNC_READ/);
 // The header value stays within the server's 4096 characters.
 assert.equal(p.encode(put).toString("base64").length<4096,true);
});

test("conflict review texts show photos without keys or blob ids",t=>{
 const app=adapter(t),entry=photo(1);
 app.mutate("task/addTask",[{tid:"a",title:"A",photos:[entry]}]);
 const {outboxDetail,outboxReviews}=require("@thread/e2ee/src/outboxReview");
 const store=app.replica.store,draft=outboxReviews(store).items[0];
 const detail=outboxDetail(store,{id:draft.id,objectId:draft.objects[0].id});
 const text=JSON.stringify(detail);
 assert.equal(text.includes(entry.key),false);assert.equal(text.includes(entry.full),false);assert.equal(text.includes(entry.preview),false);
 assert.equal(text.includes(entry.id),true);
 const {review}=require("../public/electron/e2ee/groupConflict");
 assert.equal(typeof review,"function");
 assert.equal(JSON.stringify({photos:[entry]},photos.photoReplacer).includes(entry.key),false);
});

test("restoreTaskPhotos puts photos back after the one they followed, else before the next, else at their place",t=>{
 const app=adapter(t);
 app.mutate("task/addTask",[{tid:"a",title:"A",photos:[photo(1),photo(2),photo(3),photo(4)]}]);
 app.mutate("task/removeTaskPhoto",["a",hex(2)]);
 app.mutate("task/removeTaskPhoto",["a",hex(3)]);
 // The latest removal first: 3 (after 1, before 4), then 2 (after 1, before 3).
 app.mutate("task/restoreTaskPhotos",["a",[{photo:photo(3),after:hex(1),before:hex(4),index:1},{photo:photo(2),after:hex(1),before:hex(3),index:1}]]);
 assert.deepEqual(ids(task(app,"a").photos),[hex(1),hex(2),hex(3),hex(4)]);
 // Listed again: skipped; nothing to put back is an error the caller takes as done.
 assert.throws(()=>app.mutate("task/restoreTaskPhotos",["a",[{photo:photo(2),after:hex(1),index:1}]]),/PHOTO_EXISTS/);
 // Neighbours gone: its old place.
 app.mutate("task/removeTaskPhoto",["a",hex(3)]);
 app.mutate("task/removeTaskPhoto",["a",hex(2)]);
 app.mutate("task/removeTaskPhoto",["a",hex(4)]);
 app.mutate("task/restoreTaskPhotos",["a",[{photo:photo(3),after:hex(2),before:hex(4),index:2}]]);
 assert.deepEqual(ids(task(app,"a").photos),[hex(1),hex(3)]);
 // An expired photo keeps its mark; bad entries and deleted tasks are refused.
 app.mutate("task/restoreTaskPhotos",["a",[{photo:photo(9,{expired_at:1800000000000}),after:null,before:null,index:0}]]);
 assert.equal(task(app,"a").photos[0].expired_at,1800000000000);
 assert.throws(()=>app.mutate("task/restoreTaskPhotos",["a",[{photo:{...photo(8),key:"bad"}}]]),/INVALID_PHOTO/);
 assert.throws(()=>app.mutate("task/restoreTaskPhotos",["a",[]]),/INVALID_PHOTO/);
 assert.throws(()=>app.mutate("task/restoreTaskPhotos",["gone",[{photo:photo(8)}]]),/ENTITY_DELETED/);
 // Up to PHOTO_ROW_MAX, like restores.
 app.mutate("task/addTask",[{tid:"full",title:"F",photos:Array.from({length:photos.PHOTO_ROW_MAX},(_,i)=>photo(100+i))}]);
 assert.throws(()=>app.mutate("task/restoreTaskPhotos",["full",[{photo:photo(99)}]]),/PHOTO_LIMIT/);
});
