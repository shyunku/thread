// The photo upload queue (#114). A queued photo is already encrypted into this PC's blob cache
// (photoStore) with its record holding the key; it is uploaded preview first, then the full
// image, and only then written into its task row (task/addTaskPhotos), so a row never lists a
// blob the server does not have. The queue survives restarts and offline time.
//
// Answers from the server (v3-api.md "Encrypted photo blobs"):
//   201/200            stored (200: the same bytes were already there, a retry after a cut)
//   BLOB_CONFLICT      the id holds other bytes: encrypt again under a new id
//   507 quota          the vault is full: the photo stays on this PC only ("quota"), no retry
//   MEMBERSHIP_CONFLICT  handled by the client (refresh, sign again)
//   network / 5xx      retry later with the same id and the same bytes (backoff below)
// State per item: queued, uploading, ready (staged and uploaded, waiting for its task),
// deferred (staged, not uploaded yet), failed, quota, limit. Events add done and removed.
const blob=require("./photoBlob");
const BACKOFF=[1000,4000,15000,60000],RETRY_FAILED=10*60000;
const RETRYABLE=new Set(["SYNC_UNAVAILABLE","BLOB_UNAVAILABLE","INVALID_SIGNED_RECORD","E2EE_NOT_ACTIVE","UNAUTHORIZED","AUTH_REQUIRED",
 "MEMBERSHIP_CONFLICT","SYNC_REQUIRED","VAULT_BUSY","INVALID_SYNC_RESPONSE","SYNC_RESPONSE_TOO_LARGE","USER_REQUIRED","UPDATE_REQUIRED","SYNC_CANCELLED"]);
// Errors that mean the vault closed under us: stop, keep the item as it is.
const STOP=new Set(["VAULT_LOCKED","VAULT_SESSION_CHANGED"]);
// The row entry of an uploaded item.
function photoEntry(item){
 return {id:item.photoId,full:item.full.blobId,preview:item.preview.blobId,key:item.key,mime:item.meta.mime,width:item.meta.width,
  height:item.meta.height,size:item.meta.size,name:item.meta.name,added_at:item.meta.added_at};
}
// What the renderer may know about an item (no key, no blob ids).
function itemView(item,progress){
 const owner=item.owner?.task?{taskId:item.owner.task}:{stageId:item.owner?.stage??null};
 const view={photoId:item.photoId,...owner,state:item.state,code:item.code??null,attempts:item.attempts||0,
  photo:{id:item.photoId,mime:item.meta.mime,width:item.meta.width,height:item.meta.height,size:item.meta.size,name:item.meta.name,added_at:item.meta.added_at}};
 if(progress!=null)view.progress=progress;
 return view;
}
// Due now: waiting or cut short, or failed with a later try set (a code that waiting cannot fix
// has none; those wait for photo/retry).
const due=(item,now)=>(["queued","uploading"].includes(item.state)&&(item.nextAt==null||item.nextAt<=now))||
 (item.state==="failed"&&item.nextAt!=null&&item.nextAt<=now);
// Encrypts the same image again under a new blob id (BLOB_CONFLICT: the id is taken).
async function rekey(item,kind,store){
 const old=item[kind].blobId,plain=await blob.decryptPhotoBlob({key:item.key,blobId:old,kind,bytes:store.readBlob(old)});
 try{
  const blobId=blob.newBlobId(),bytes=await blob.encryptPhotoBlob({key:item.key,blobId,kind,plaintext:plain});
  store.writeBlob(blobId,bytes);store.removeBlob(old);
  return {...item,[kind]:{blobId,size:bytes.length}};
 }finally{plain.fill(0);}
}
// Runs one item as far as it goes now. Returns the item as stored after (null when it left the
// queue). deps: {store, client, mutate(topic,args) -> Promise, emit(view), now()}.
async function processItem(item,{store,client,mutate,emit=()=>{},now=Date.now,onDeleted=null}){
 let current={...item,state:"uploading",uploaded:{preview:false,full:false,...item.uploaded}};
 // While an upload runs the user can remove the photo (its record goes, or is parked for the undo
 // notice) or a quick add can give it its task (the owner changes): the stored record wins after
 // every wait.
 const live=()=>{const stored=store.getQueue(current.photoId);if(!stored||stored.owner?.parked)return false;current={...current,owner:stored.owner};return true;};
 const save=next=>{if(!live())return null;next={...next,owner:current.owner};store.putQueue(next);emit(itemView(next));return next;};
 emit(itemView(current,0));
 try{
  for(const kind of ["preview","full"]){
   for(let conflicts=0;!current.uploaded[kind];){
    try{
     const bytes=store.readBlob(current[kind].blobId);
     await client.put(current[kind].blobId,bytes,(sent,total)=>emit(itemView(current,kind==="preview"?0.1*sent/total:0.1+0.9*sent/total)));
     // Removed meanwhile: this blob will not be listed, free it now.
     if(!live()){try{await client.del(current[kind].blobId);}catch{}return null;}
     current={...current,uploaded:{...current.uploaded,[kind]:true}};store.putQueue(current);
    }catch(error){
     if(error.message!=="BLOB_CONFLICT"||conflicts++>=3)throw error;
     current=await rekey(current,kind,store);if(!live())return null;store.putQueue(current);
    }
   }
  }
 }catch(error){
  const code=error.message;
  if(STOP.has(code))throw error;
  if(code==="STORAGE_QUOTA_EXCEEDED")return save({...current,state:"quota",code,nextAt:null});
  if(!RETRYABLE.has(code))return save({...current,state:"failed",code:code==="PHOTO_LOCAL_MISSING"?code:code||"PHOTO_UPLOAD_FAILED",nextAt:null});
  const attempts=(current.attempts||0)+1,failed=attempts>=BACKOFF.length;
  return save({...current,attempts,code,state:failed?"failed":"queued",nextAt:now()+(failed?RETRY_FAILED:BACKOFF[attempts-1])});
 }
 if(!live())return null;
 if(!current.owner?.task)return save({...current,state:"ready",code:null,attempts:0,nextAt:null});
 try{await mutate("task/addTaskPhotos",[current.owner.task,[photoEntry(current)]]);}
 catch(error){
  const code=error.message;
  if(STOP.has(code))throw error;
  if(code==="PHOTO_LIMIT")return save({...current,state:"limit",code,nextAt:null});
  // The task is gone. With onDeleted (photoService) the upload waits parked for the delete's undo
  // (the restored task takes it back); otherwise nothing will list these blobs: free them now.
  if(code==="ENTITY_DELETED"&&onDeleted){onDeleted(current);return null;}
  if(code==="ENTITY_DELETED"||code==="INVALID_PHOTO"){
   await discard(current,{store,client});
   emit({...itemView(current),state:"removed",code});
   return null;
  }
  if(code!=="PHOTO_EXISTS"){
   const attempts=(current.attempts||0)+1;
   return save({...current,attempts,code,state:attempts>=BACKOFF.length?"failed":"queued",nextAt:now()+BACKOFF[Math.min(attempts,BACKOFF.length)-1]});
  }
 }
 store.deleteQueue(current.photoId);
 emit({...itemView(current),state:"done",code:null});
 return null;
}
// Drops an item: its blobs on the server when they were stored (best effort), its cache files and
// its record. Never for a photo a row lists.
async function discard(item,{store,client}){
 for(const kind of ["preview","full"]){
  if(item.uploaded?.[kind])try{await client.del(item[kind].blobId);}catch{}
  store.removeBlob(item[kind].blobId);
 }
 store.deleteQueue(item.photoId);
}
module.exports={BACKOFF,RETRY_FAILED,photoEntry,itemView,due,processItem,discard,rekey};
