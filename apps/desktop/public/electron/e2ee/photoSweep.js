// The photo sweeps (#114), run by PC 2.7.0+ at most once a day per vault (after a sync) and on
// demand. The server never decides what to delete; only a write device sweeps.
//  1. Expiry: a full image whose every listing task has been done for more than a year is
//     removed from the server after its rows are marked (task/expireTaskPhotos); the preview and
//     this PC's cached original stay. While a listing task is still done over a year it is never
//     uploaded again. When none is any more (undone, or done again recently) and this PC has the
//     original, it is uploaded as a new blob and the rows point to it (task/replaceTaskPhotoBlob).
//  2. Unreferenced blobs (no live task lists them, nothing queued here) are deleted 30 days after
//     this PC first saw them unreferenced (undo, another device's upload not synced yet).
//  3. Repair: a listed, not expired blob missing on the server is uploaded again from this PC's
//     cache with the same id and bytes (a restored backup, a blob swept while a device was away).
//  4. Local cache: blob files nothing lists or queues any more are removed.
// Deletions (1 and 2) trust this PC's clock only when it agrees with the server's (the Date of the
// list answer) within a day; otherwise this run deletes nothing and only repairs and tidies.
const {rowPhotos}=require("@thread/e2ee/src/model/photos");
const blob=require("./photoBlob");
const DAY=86400000,YEAR=365*DAY,UNREFERENCED=30*DAY,SWEEP_EVERY=DAY;
const doneOverYear=(task,now)=>task.done===true&&Number.isSafeInteger(task.done_at)&&task.done_at>0&&now-task.done_at>YEAR;
// Full-image groups: full blob id -> {rows:[{task, photo}], eligible, expired (every row marked)}.
function fullGroups(lists,now){
 const groups=new Map();
 for(const task of lists.tasks||[])for(const photo of rowPhotos(task)){
  let group=groups.get(photo.full);
  if(!group)groups.set(photo.full,group={full:photo.full,rows:[]});
  group.rows.push({task,photo});
 }
 for(const group of groups.values()){
  group.eligible=group.rows.every(({task})=>doneOverYear(task,now));
  group.expired=group.rows.every(({photo})=>!!photo.expired_at);
 }
 return groups;
}
// Blob ids that must stay on the server: every preview, every full image not expired, and
// everything queued on this PC.
function referenced(lists,queue){
 const ids=new Set();
 for(const task of lists.tasks||[])for(const photo of rowPhotos(task)){ids.add(photo.preview);if(!photo.expired_at)ids.add(photo.full);}
 for(const item of queue||[])for(const kind of ["preview","full"])if(item[kind]?.blobId)ids.add(item[kind].blobId);
 return ids;
}
// Blob files this PC keeps: the referenced ones, the originals of expired photos, and (recorded)
// the blobs recorded as unreferenced: deleted or purged photos keep their cached files until the
// 30-day mark, for an undo and for the repair step.
function kept(lists,queue,recorded=[]){
 const ids=referenced(lists,queue);
 for(const task of lists.tasks||[])for(const photo of rowPhotos(task))ids.add(photo.full);
 for(const id of recorded)ids.add(id);
 return ids;
}
const CLOCK_SKEW=DAY;
const sweepDue=(meta,now)=>!Number.isSafeInteger(meta?.lastSweepAt)||now-meta.lastSweepAt>=SWEEP_EVERY||meta.lastSweepAt>now;
// deps: {lists() -> current lists, queue() -> queued items, store (photoStore), client, mutate,
// now(), canWrite, ready() throws when the vault closed}. Returns counts.
async function runSweep({lists,queue,store,client,mutate,now=Date.now,canWrite,ready=()=>{}}){
 const at=now(),result={expired:0,deleted:0,reuploaded:0,repaired:0,cacheRemoved:0,tracked:0};
 const tryMutate=async(topic,args)=>{try{await mutate(topic,args);return true;}catch(error){if(["VAULT_LOCKED","VAULT_SESSION_CHANGED"].includes(error.message))throw error;return false;}};
 if(canWrite){
  const server=await client.listAll();ready();
  const serverNow=client.serverTime?.(),clockOk=Number.isFinite(serverNow)&&Math.abs(serverNow-at)<=CLOCK_SKEW;
  if(!clockOk)result.clockSkew=true;
  // 1. Expiry and its reverse.
  for(const group of fullGroups(lists(),at).values()){
   ready();
   if(group.eligible){
    if(!clockOk)continue;
    let marked=true;
    for(const {task,photo} of group.rows)if(!photo.expired_at){
     if(await tryMutate("task/expireTaskPhotos",[task.tid,[photo.id],at]))result.expired++;else marked=false;
    }
    if(marked&&server.has(group.full)){await client.del(group.full);server.delete(group.full);result.deleted++;}
    continue;
   }
   if(!group.rows.some(({photo})=>photo.expired_at))continue;
   // Not done over a year any more: upload the original again (new id), if this PC has it.
   const {photo}=group.rows.find(({photo})=>photo.expired_at);
   if(!store.hasBlob(group.full))continue;
   const plain=await blob.decryptPhotoBlob({key:photo.key,blobId:group.full,kind:"full",bytes:store.readBlob(group.full)});
   let next;
   try{
    const blobId=blob.newBlobId(),bytes=await blob.encryptPhotoBlob({key:photo.key,blobId,kind:"full",plaintext:plain});
    try{await client.put(blobId,bytes);}catch(error){if(error.message==="STORAGE_QUOTA_EXCEEDED")continue;throw error;}
    store.writeBlob(blobId,bytes);next=blobId;
   }finally{plain.fill(0);}
   ready();
   for(const row of group.rows)if(await tryMutate("task/replaceTaskPhotoBlob",[row.task.tid,row.photo.id,{from:group.full,to:next}]))result.reuploaded++;
  }
  // 2. Unreferenced blobs.
  const current=lists(),queued=queue(),refs=referenced(current,queued),expiredFull=new Set();
  for(const group of fullGroups(current,at).values())if(group.expired)expiredFull.add(group.full);
  const tracked=new Map(store.unreferenced().map(rec=>[rec.blobId,rec]));
  for(const [id] of server){
   ready();
   if(refs.has(id))continue;
   // A marked expired full image left on the server (its delete failed): remove it now.
   if(expiredFull.has(id)){if(clockOk){await client.del(id);server.delete(id);result.deleted++;}continue;}
   const rec=tracked.get(id);
   if(!rec){store.putUnreferenced({blobId:id,firstSeen:at});result.tracked++;continue;}
   if(clockOk&&at-rec.firstSeen>=UNREFERENCED){await client.del(id);server.delete(id);store.deleteUnreferenced(id);result.deleted++;}
  }
  // A record goes when its blob is listed again, or 30 days on when the server no longer has it
  // (its cached file goes with it below). A purge still waiting for its undo stays.
  for(const [id,rec] of tracked){
   if(refs.has(id))store.deleteUnreferenced(id);
   else if(clockOk&&!server.has(id)&&rec.purge!==true&&at-rec.firstSeen>=UNREFERENCED)store.deleteUnreferenced(id);
  }
  // 3. Repair what is listed but missing on the server.
  for(const id of refs){
   ready();
   if(server.has(id)||!store.hasBlob(id))continue;
   if(queued.some(item=>item.preview?.blobId===id||item.full?.blobId===id))continue;
   try{await client.put(id,store.readBlob(id));result.repaired++;}
   catch(error){if(error.message==="STORAGE_QUOTA_EXCEEDED")break;if(error.message!=="BLOB_CONFLICT")throw error;}
  }
 }
 // 4. Local cache.
 const keep=kept(lists(),queue(),store.unreferenced().map(rec=>rec.blobId));
 for(const id of store.blobIds())if(!keep.has(id)){store.removeBlob(id);result.cacheRemoved++;}
 store.cleanTemporary();
 store.setMeta({lastSweepAt:at});
 return result;
}
module.exports={DAY,YEAR,UNREFERENCED,SWEEP_EVERY,CLOCK_SKEW,doneOverYear,fullGroups,referenced,kept,sweepDue,runSweep};
