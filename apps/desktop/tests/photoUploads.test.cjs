const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
const {PhotoStore}=require("../public/electron/e2ee/photoStore");
const uploads=require("../public/electron/e2ee/photoUploads");
const blob=require("../public/electron/e2ee/photoBlob");

// The photo upload queue (#114) against a fake blob server: idempotent retries, conflicts,
// quota, a deleted task. Synthetic images, keys and vaults only.
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-photo-upload-"));
 const db=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,4),scope:{environment:"development",accountId:"fixture",vaultId:"vault"},create:true});
 t.after(()=>{db.close();fs.rmSync(dir,{recursive:true,force:true});});
 const app=new ApplicationAdapter(new EncryptedReplica(db,{vaultId:"vault",epoch:"1",deviceId:"owner"}));
 const store=new PhotoStore({directory:path.join(dir,"photos"),use:operation=>operation(db)});
 const server=fakeServer();
 const mutate=async(topic,args)=>app.mutate(topic,args);
 const events=[],emit=view=>events.push(view);
 let clock=1_000_000;const now=()=>clock;
 return {dir,db,app,store,server,mutate,events,emit,now,tick:ms=>{clock+=ms;},deps:()=>({store,client:server.client,mutate,emit,now})};
}
// The server side of v3-api.md "Encrypted photo blobs", in memory.
function fakeServer({quota=1024*1024*1024}={}){
 const blobs=new Map(),failures=[],calls=[];
 const server={blobs,failures,calls,quota,
  client:{
   async put(id,bytes,onProgress){
    calls.push(["put",id]);
    const fail=failures.shift();if(fail)throw Error(fail);
    onProgress?.(bytes.length,bytes.length);
    const prior=blobs.get(id);
    if(prior){if(prior.equals(bytes))return {status:200};throw Error("BLOB_CONFLICT");}
    const used=[...blobs.values()].reduce((sum,b)=>sum+b.length,0);
    if(used+bytes.length>server.quota)throw Error("STORAGE_QUOTA_EXCEEDED");
    blobs.set(id,Buffer.from(bytes));return {status:201};
   },
   async get(id){calls.push(["get",id]);if(!blobs.has(id))throw Error("BLOB_NOT_FOUND");return Buffer.from(blobs.get(id));},
   async del(id){calls.push(["del",id]);blobs.delete(id);return null;},
   async listAll(){return new Map([...blobs].map(([id,b])=>[id,{size:b.length,createdAt:0}]));},
   async usage(){return {used:[...blobs.values()].reduce((sum,b)=>sum+b.length,0),limit:server.quota,count:blobs.size};},
   canWrite:()=>true,
  }};
 return server;
}
const image=n=>Buffer.from("SYNTHETIC_FULL_IMAGE_"+n+"_".repeat(2000));
const previewImage=n=>Buffer.from("SYNTHETIC_PREVIEW_"+n);
// A queued item as photoService.enqueue writes it.
async function queued(f,owner,n=1){
 const key=blob.newPhotoKey(),item={photoId:blob.newBlobId(),owner,key,createdAt:f.now()+n,state:"queued",attempts:0,nextAt:null,code:null,
  meta:{mime:"image/jpeg",width:2000,height:1500,size:image(n).length,name:"사진 "+n+".jpg",added_at:1700000000000+n},
  preview:{blobId:blob.newBlobId()},full:{blobId:blob.newBlobId()},uploaded:{preview:false,full:false}};
 const p=await blob.encryptPhotoBlob({key,blobId:item.preview.blobId,kind:"preview",plaintext:previewImage(n)});
 const full=await blob.encryptPhotoBlob({key,blobId:item.full.blobId,kind:"full",plaintext:image(n)});
 item.preview.size=p.length;item.full.size=full.length;
 f.store.writeBlob(item.preview.blobId,p);f.store.writeBlob(item.full.blobId,full);f.store.putQueue(item);
 return item;
}
const row=(f,tid)=>f.app.lists().tasks.find(t=>t.tid===tid);

test("preview, then full, then the row: the task lists the photo only after both uploads",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 const item=await queued(f,{task:"a"});
 assert.equal(row(f,"a").photos,undefined);
 const result=await uploads.processItem(f.store.getQueue(item.photoId),f.deps());
 assert.equal(result,null);
 assert.deepEqual(f.server.calls.map(c=>c[1]),[item.preview.blobId,item.full.blobId]);
 assert.deepEqual(f.server.blobs.get(item.full.blobId),f.store.readBlob(item.full.blobId));
 const listed=row(f,"a").photos;
 assert.deepEqual(listed,[uploads.photoEntry(item)]);
 assert.equal(f.store.getQueue(item.photoId),null);
 assert.equal(f.events.at(-1).state,"done");
 assert.equal(f.events.some(e=>e.progress!=null),true);
 // The renderer's view of the item has no key or blob id.
 for(const e of f.events)assert.equal(JSON.stringify(e).includes(item.key)||JSON.stringify(e).includes(item.full.blobId),false);
 // The stored bytes are ciphertext.
 assert.equal(f.server.blobs.get(item.full.blobId).includes(Buffer.from("SYNTHETIC_FULL")),false);
});

test("network failures retry with backoff and the same id and bytes, across a restart",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 const item=await queued(f,{task:"a"});
 f.server.failures.push(undefined,"SYNC_UNAVAILABLE");
 let next=await uploads.processItem(f.store.getQueue(item.photoId),f.deps());
 assert.equal(next.state,"queued");assert.equal(next.attempts,1);assert.equal(next.nextAt,f.now()+uploads.BACKOFF[0]);
 assert.equal(next.uploaded.preview,true);assert.equal(next.uploaded.full,false);
 assert.equal(uploads.due(next,f.now()),false);f.tick(uploads.BACKOFF[0]);assert.equal(uploads.due(next,f.now()),true);
 // A restart: a new store object over the same vault reads the queue back.
 const again=new PhotoStore({directory:f.store.directory,use:f.store.use});
 assert.deepEqual(again.queue().map(q=>q.photoId),[item.photoId]);
 // The cut upload had reached the server: the same bytes answer 200 and it goes on.
 f.server.blobs.set(item.full.blobId,f.store.readBlob(item.full.blobId));
 f.server.calls.length=0;
 next=await uploads.processItem(again.getQueue(item.photoId),{...f.deps(),store:again});
 assert.equal(next,null);
 assert.deepEqual(f.server.calls.map(c=>c[1]),[item.full.blobId]);
 assert.equal(row(f,"a").photos[0].full,item.full.blobId);
});

test("after the backoff runs out an upload shows failed and is tried again later; retry is manual too",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 let item=await queued(f,{task:"a"});
 for(let i=0;i<uploads.BACKOFF.length;i++){
  f.server.failures.push("BLOB_UNAVAILABLE");
  item=await uploads.processItem(f.store.getQueue(item.photoId),f.deps());
  f.tick(120000);
 }
 assert.equal(item.state,"failed");assert.equal(item.code,"BLOB_UNAVAILABLE");
 assert.equal(item.nextAt,f.now()-120000+uploads.RETRY_FAILED);
 assert.equal(uploads.due(item,f.now()),false);
 f.tick(uploads.RETRY_FAILED);assert.equal(uploads.due(item,f.now()),true);
 // Errors that will not pass by waiting stop without a timer.
 const other=await queued(f,{task:"a"},2);f.server.failures.push("DEVICE_FORBIDDEN");
 const stopped=await uploads.processItem(f.store.getQueue(other.photoId),f.deps());
 assert.equal(stopped.state,"failed");assert.equal(stopped.nextAt,null);assert.equal(uploads.due(stopped,f.now()+1e9),false);
});

test("BLOB_CONFLICT: the image is encrypted again under a new id; the other bytes stay",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 const item=await queued(f,{task:"a"});
 const foreign=Buffer.from("OTHER_BYTES_UNDER_THE_SAME_ID");
 f.server.blobs.set(item.full.blobId,foreign);
 assert.equal(await uploads.processItem(f.store.getQueue(item.photoId),f.deps()),null);
 const listed=row(f,"a").photos[0];
 assert.notEqual(listed.full,item.full.blobId);
 assert.equal(f.server.blobs.get(item.full.blobId),foreign);
 assert.equal(f.store.hasBlob(item.full.blobId),false);
 const plain=await blob.decryptPhotoBlob({key:listed.key,blobId:listed.full,kind:"full",bytes:f.server.blobs.get(listed.full)});
 assert.deepEqual(plain,image(1));
});

test("507: the photo stays on this PC only, out of the row, and is not retried by itself",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 f.server.quota=2000;
 const item=await queued(f,{task:"a"});
 const next=await uploads.processItem(f.store.getQueue(item.photoId),f.deps());
 assert.equal(next.state,"quota");assert.equal(next.code,"STORAGE_QUOTA_EXCEEDED");assert.equal(next.nextAt,null);
 assert.equal(uploads.due(next,f.now()+1e12),false);
 assert.equal(row(f,"a").photos,undefined);
 assert.equal(f.store.hasBlob(item.full.blobId),true);
 assert.equal(uploads.itemView(next).state,"quota");
});

test("a staged photo waits uploaded; a deleted task's upload is dropped with its blobs; the limit holds",async t=>{
 const f=fixture(t);
 const staged=await queued(f,{stage:"x",session:"s"});
 const ready=await uploads.processItem(f.store.getQueue(staged.photoId),f.deps());
 assert.equal(ready.state,"ready");assert.equal(uploads.due(ready,f.now()),false);
 assert.equal(uploads.itemView(ready).stageId,"x");
 f.app.mutate("task/addTask",[{tid:"gone",title:"G"}]);
 const orphan=await queued(f,{task:"gone"},2);
 f.app.mutate("task/deleteTask",["gone"]);
 assert.equal(await uploads.processItem(f.store.getQueue(orphan.photoId),f.deps()),null);
 assert.equal(f.server.blobs.has(orphan.full.blobId),false);assert.equal(f.server.blobs.has(orphan.preview.blobId),false);
 assert.equal(f.store.hasBlob(orphan.full.blobId),false);assert.equal(f.store.getQueue(orphan.photoId),null);
 assert.equal(f.events.at(-1).state,"removed");
 f.app.mutate("task/addTask",[{tid:"full",title:"F"}]);
 const items=[];for(let i=0;i<8;i++)items.push(await queued(f,{task:"full"},10+i));
 for(const item of items)await uploads.processItem(f.store.getQueue(item.photoId),f.deps());
 const extra=await queued(f,{task:"full"},30);
 const limited=await uploads.processItem(f.store.getQueue(extra.photoId),f.deps());
 assert.equal(limited.state,"limit");
});

test("removed while uploading: the upload stops, nothing is listed and the stored blob is freed; a new owner is kept",async t=>{
 const f=fixture(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 const item=await queued(f,{task:"a"});
 let release;const hold=new Promise(resolve=>{release=resolve;}),put=f.server.client.put;
 f.server.client.put=async(...args)=>{await hold;return put(...args);};
 const running=uploads.processItem(f.store.getQueue(item.photoId),f.deps());
 f.store.deleteQueue(item.photoId);release();
 assert.equal(await running,null);
 assert.equal(row(f,"a").photos,undefined);
 assert.equal(f.server.blobs.size,0);
 // A staged photo given its task by the quick add while it uploads goes to that task.
 f.server.client.put=put;
 const staged=await queued(f,{stage:"s",session:"x"},2);
 let go;const wait=new Promise(resolve=>{go=resolve;});
 f.server.client.put=async(...args)=>{await wait;return put(...args);};
 const second=uploads.processItem(f.store.getQueue(staged.photoId),f.deps());
 f.store.putQueue({...f.store.getQueue(staged.photoId),owner:{task:"a"}});go();
 assert.equal(await second,null);
 assert.deepEqual(row(f,"a").photos.map(p=>p.id),[staged.photoId]);
});
