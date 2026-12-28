// Task photos in the desktop main process (#114): the IPC API the renderer uses (see
// .local/issues/270/photo-ipc.md), the upload queue, the copy folder and the sweeps, for the
// open vault. The renderer never gets a photo key or a blob id; images reach it as data: URLs
// (the renderer CSP allows data: images, so it needs no blob: source). Secret tasks' photos are
// not given to the renderer while the secret categories are locked (photo/secretSession).
const fs=require("node:fs"),path=require("node:path"),{randomBytes,randomUUID}=require("node:crypto");
const blob=require("./photoBlob"),{PhotoStore}=require("./photoStore"),uploads=require("./photoUploads");
const copies=require("./photoCopies"),sweep=require("./photoSweep"),{createBlobClient}=require("./photoClient");
const {preparedImage,FULL_SIDE,PREVIEW_SIDE}=require("./photoImage");
const model=require("@thread/e2ee/src/model/photos");
// Codes the renderer may see; anything else is PHOTO_ACTION_FAILED.
const CODES=new Set(["INVALID_PHOTO","INVALID_PHOTO_ACTION","PHOTO_LIMIT","PHOTO_TOO_LARGE","PHOTO_UNSUPPORTED","PHOTO_NOT_FOUND","PHOTO_EXPIRED",
 "PHOTO_READ_ONLY","SECRET_LOCKED","SECRET_VERIFY_REQUIRED","ENTITY_DELETED","VAULT_LOCKED","VAULT_BUSY","VAULT_SESSION_CHANGED","SYNC_REQUIRED",
 "SYNC_UNAVAILABLE","BLOB_UNAVAILABLE","BLOB_NOT_FOUND","STORAGE_QUOTA_EXCEEDED","COPY_FOLDER_UNAVAILABLE","INVALID_SETTINGS","PHOTO_BLOB_AUTH",
 "UNAUTHORIZED","DEVICE_FORBIDDEN","E2EE_APPLICATION_REQUIRED"]);
// A secret unlock is taken only right after the user was confirmed (vault/verifyUser).
const SECRET_PROOF=2*60000,HEX=/^[0-9a-f]{32}$/;
// A deleted photo's blobs go from the server once its undo is over: when the renderer says the
// undo notice left (photo/purge), when the vault locks, the window reloads or the app restarts, or
// at the latest UNDO_FALLBACK after the delete.
const UNDO_FALLBACK=60000;
const newEpoch=()=>randomBytes(6).toString("hex");
const sleep=ms=>new Promise(resolve=>{const t=setTimeout(resolve,ms);t.unref?.();});
const photoId=value=>{if(typeof value!=="string"||!HEX.test(value))throw Error("INVALID_PHOTO");return value;};
const dataURL=(mime,bytes)=>"data:"+mime+";base64,"+bytes.toString("base64");
// The preview's size for a full image (fit in PREVIEW_SIDE), as the renderer made it.
function previewSize(width,height){const scale=Math.min(1,PREVIEW_SIDE/Math.max(width,height));return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};}
// A name with the extension of what is stored.
function storedName(raw,mime){
 const ext=mime==="image/png"?".png":".jpg",clean=model.cleanPhotoName(raw),dot=clean.lastIndexOf(".");
 return model.cleanPhotoName((dot>0?clean.slice(0,dot):clean)+ext);
}
class PhotoService{
 constructor(workspace){this.workspace=workspace;this.session=randomBytes(8).toString("hex");}
 runtime(){return this.workspace.runtime();}
 state(entry){return entry.photos||(entry.photos={known:new Map(),secret:false,running:false,again:false,timer:null,copyTimer:null,copying:false,sweeping:null,progress:new Map(),started:false,copyError:null,removed:new Map(),removedSeq:0,
  epoch:newEpoch(),purging:null,purgeTimer:null,purgePending:false,taskSecret:new Map(),photoSecret:new Map(),lastBlobs:null,pulledAt:0});}
 active(entry){const w=this.workspace;return !!entry&&w.active===entry&&entry.unlocked&&!!entry.applicationActive&&entry.uid===w.runtime().getAccount();}
 ready(entry){if(!this.active(entry))throw Error("VAULT_SESSION_CHANGED");entry.controller.use(()=>{});}
 current(){const entry=this.workspace.active;if(!this.active(entry))throw Error("VAULT_LOCKED");return entry;}
 storeFor(entry){return new PhotoStore({directory:entry.vault.photoDirectory(),use:operation=>entry.controller.use(operation)});}
 // The open vault's lists with the photo keys (main only).
 lists(entry){
  return entry.controller.use(store=>{
   const meta=store.get("confirmed","$sync-state");if(!meta)throw Error("SYNC_REQUIRED");
   const {ApplicationAdapter}=require("./applicationAdapter"),{EncryptedReplica}=require("./replica");
   return new ApplicationAdapter(new EncryptedReplica(store,meta.scope,{initialize:false})).lists();
  });
 }
 client(entry){
  if(!entry.sync)throw Error("SYNC_REQUIRED");
  return createBlobClient({engine:()=>{if(!entry.sync||!this.active(entry))throw Error("SYNC_REQUIRED");return entry.sync.engine;},
   transport:this.workspace.transportFor(entry),signal:entry.abort.signal,resync:()=>this.resync(entry)});
 }
 // A fresh membership for a proof the server called stale: a sync refreshes it.
 async resync(entry){
  for(let i=0;this.workspace.busy&&i<300;i++)await sleep(100);
  this.ready(entry);await this.workspace.syncEncrypted();
 }
 mutate(entry,topic,args,commit){return require("./applicationRouting").mutateInternal(this.workspace,entry,topic,args,commit);}
 settings(){return this.runtime().photoSettings?.()??require("../modules/appSettings").getSettings();}
 defaultFolder(){
  const d=this.runtime(),pictures=d.picturesDirectory||require("electron").app.getPath("pictures");
  return path.join(pictures,"Thread");
 }
 folder(){return this.settings().photoFolder||this.defaultFolder();}
 // Upload states to the main window; progress at most every 2%. A secret task's upload shows no
 // file name while the secret categories are locked.
 emit(view){
  const st=this.workspace.active?.photos;
  // A secret task's upload is not announced at all while the secret categories are locked.
  if(view.taskId&&st&&!st.secret&&st.taskSecret?.get(view.taskId)===true)return;
  if(view.progress!=null){
   const last=st?.progress.get(view.photoId);
   if(last!=null&&view.progress<1&&Math.abs(view.progress-last)<0.02)return;
   st?.progress.set(view.photoId,view.progress);
  }else st?.progress.delete(view.photoId);
  try{
   const window=this.runtime().getWindow?.();
   if(window&&!window.isDestroyed?.())window.webContents.send("photo/state",null,{success:true,data:view});
  }catch{}
 }
 canWrite(entry){
  const engine=entry.sync?.engine;
  return !!engine&&engine.history.current.devices.get(engine.deviceId)?.role==="write";
 }
 requireWrite(entry){if(entry.sync&&!this.canWrite(entry))throw Error("PHOTO_READ_ONLY");}
 secretUnlocked(entry){return this.state(entry).secret===true;}

 /* ---------------- hooks from the vault workspace ---------------- */
 // The lists main sends to the renderer: photos without keys or blob ids; a secret task's photos
 // reduced to their ids while the secret categories are locked.
 rendererLists(entry,lists){
  const hidden=this.secretUnlocked(entry)?new Set():copies.secretTasks(lists);
  return {...lists,tasks:(lists.tasks||[]).map(task=>{
   if(!("photos" in task))return task;
   const {photos,...rest}=task;
   return Array.isArray(photos)?{...rest,photos:model.rowPhotos(task).map(photo=>model.photoView(photo,hidden.has(task.tid)))}:rest;
  })};
 }
 // Every publish (the lists changed): remember the photos (a restore names them by id), then
 // the copy folder and the queue follow.
 observe(entry,lists){
  const st=this.state(entry);
  for(const task of lists.tasks||[])for(const photo of model.rowPhotos(task))st.known.set(photo.id,photo);
  st.secretTasks=copies.secretTasks(lists);
  // The last-seen secret state of every task and photo, overwritten on each publish (a task or
  // photo that left keeps its last one): a locked renderer cannot copy a secret photo out by id,
  // and a deleted secret task's uploads stay hidden.
  for(const task of lists.tasks||[])st.taskSecret.set(task.tid,st.secretTasks.has(task.tid));
  for(const [id,ref] of copies.photoRefs(lists))st.photoSecret.set(id,ref.secret);
  try{this.noteVanished(entry,lists);}catch{}
  try{this.parkOrphans(entry,lists);}catch{}
  if(!st.started){
   st.started=true;try{this.dropStale(entry);}catch{}
   // Deletes whose undo an earlier run (or a lock) ended: their blobs go now.
   st.purgePending=true;void this.runPurges(entry).catch(()=>{});
  }
  this.scheduleCopies(entry);this.kick(entry);
 }
 // After every successful sync: uploads go on, deleted photos' blobs that could not go yet are
 // tried again, and the daily sweep runs when it is due.
 synced(entry){
  // This sync pulled after it started: deletes whose undo ended before that can be judged on it.
  const st=this.state(entry);
  if(Number.isSafeInteger(entry.syncStartedAt))st.pulledAt=Math.max(st.pulledAt||0,entry.syncStartedAt);
  this.kick(entry);
  if(this.state(entry).purgePending)void this.runPurges(entry).catch(()=>{});
  void this.maybeSweep(entry)?.catch(()=>{});
 }
 // The window (re)loaded and starts locked: so do the secret categories' photos. Its undo notices
 // are gone, so the deletes they could take back are final now.
 windowReady(entry){
  const st=entry.photos;if(!st)return;
  st.secret=false;this.endUndo(st);
  void this.runPurges(entry).catch(()=>{});
 }
 // The vault locked: the secret unlock ends, timers stop (the work resumes after the next sync);
 // no delete can be taken back any more (their blobs go after the next unlock).
 locked(entry){
  const st=entry.photos;if(!st)return;
  st.secret=false;clearTimeout(st.timer);clearTimeout(st.copyTimer);st.timer=null;st.copyTimer=null;
  this.endUndo(st);
 }
 endUndo(st){st.removed.clear();st.epoch=newEpoch();clearTimeout(st.purgeTimer);st.purgeTimer=null;}
 // A renderer task/addTask or task/restoreTask names photos by id ({id}: a photo the vault lists
 // or listed in this session, e.g. a deleted task's) or by quick-add stage ({stage}). The full
 // entries go into the new row; staged photos still uploading are attached when they finish.
 // Returns null when there is nothing to do, else {args, commit} (commit after the change).
 prepare(entry,topic,args){
  if(topic!=="task/addTask"&&topic!=="task/restoreTask")return null;
  const raw=args[0];
  if(!raw||typeof raw!=="object"||(raw.photos==null&&!(topic==="task/restoreTask"&&raw.restoredFrom)))return null;
  if(raw.photos!=null&&(!Array.isArray(raw.photos)||raw.photos.length>model.PHOTO_ROW_MAX))throw Error("INVALID_PHOTO");
  const st=this.state(entry),entries=[],ready=[],later=[],seen=new Set();
  let store=null;
  for(const item of raw.photos||[]){
   if(item&&typeof item.stage==="string"&&HEX.test(item.stage)&&topic==="task/addTask"){
    store=store||this.storeFor(entry);
    const queued=store.getQueue(item.stage);
    if(!queued?.owner?.stage||seen.has(queued.photoId))continue;
    seen.add(queued.photoId);
    if(queued.state==="ready"&&queued.uploaded?.preview&&queued.uploaded?.full){ready.push(queued);entries.push(uploads.photoEntry(queued));}
    else later.push(queued);
   }else if(item&&typeof item.id==="string"&&st.known.has(item.id)&&!seen.has(item.id)){
    if(!st.secret&&st.photoSecret.get(item.id)===true)throw Error("SECRET_LOCKED");
    seen.add(item.id);entries.push(st.known.get(item.id));
   }
  }
  // A deleted task's undo (task/restoreTask with restoredFrom: the deleted task's id) takes back
  // its uploads that had not reached the row yet (parked when the task went).
  if(topic==="task/restoreTask"&&typeof raw.restoredFrom==="string"&&raw.restoredFrom){
   store=store||this.storeFor(entry);
   for(const item of store.queue()){
    if(item.state!=="parked"||item.owner?.deleted!==true||item.owner.parked!==raw.restoredFrom||seen.has(item.photoId))continue;
    if(!st.secret&&st.taskSecret.get(raw.restoredFrom)===true)throw Error("SECRET_LOCKED");
    seen.add(item.photoId);later.push(item);
   }
  }
  if(topic==="task/addTask"&&entries.length+later.length>model.PHOTO_LIMIT)throw Error("PHOTO_LIMIT");
  const tid=typeof raw.tid==="string"&&raw.tid?raw.tid:randomUUID();
  const next=[{...raw,tid,photos:entries},...args.slice(1)];
  return {args:next,commit:()=>{
   for(const item of ready){store.deleteQueue(item.photoId);this.emit({...uploads.itemView(item),taskId:tid,state:"done"});}
   for(const old of later){
    const item=store.getQueue(old.photoId);if(!item)continue;
    let moved;
    if(item.state==="parked"){
     if(item.owner?.parked!==old.owner?.parked)continue;
     // Both blobs go up again (an upload cut by the delete freed what it had stored).
     moved={...item,owner:{task:tid},state:["failed","quota","limit"].includes(item.owner.state)?item.owner.state:"queued",nextAt:null,attempts:0,
      uploaded:{preview:false,full:false}};
    }else moved={...item,owner:{task:tid},state:item.state==="deferred"||item.state==="ready"?"queued":item.state};
    store.putQueue(moved);this.emit(uploads.itemView(moved));
   }
   if(later.length)this.kick(entry);
  }};
 }

 /* ---------------- uploads ---------------- */
 kick(entry){
  const st=this.state(entry);
  if(st.running){st.again=true;return;}
  if(!this.active(entry)||!entry.sync)return;
  st.running=true;
  void this.runQueue(entry).finally(()=>{st.running=false;if(st.again){st.again=false;this.kick(entry);}});
 }
 async runQueue(entry){
  const st=this.state(entry);let store;
  clearTimeout(st.timer);st.timer=null;
  try{
   store=this.storeFor(entry);
   for(let round=0;round<100;round++){
    if(!this.active(entry)||!entry.sync)return;
    const now=Date.now(),items=store.queue().filter(item=>uploads.due(item,now)).sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
    if(!items.length)break;
    const client=this.client(entry);
    for(const item of items){
     this.ready(entry);
     const fresh=store.getQueue(item.photoId);
     if(!fresh||!uploads.due(fresh,Date.now()))continue;
     await uploads.processItem(fresh,{store,client,mutate:(topic,args)=>this.mutate(entry,topic,args),emit:view=>this.emit(view),now:Date.now,
      onDeleted:item=>this.parkDeleted(entry,store,item)});
    }
   }
  }catch{return;}
  // The next retry.
  try{
   const next=store.queue().filter(item=>item.nextAt!=null&&["queued","uploading","failed"].includes(item.state)).map(item=>item.nextAt).sort((a,b)=>a-b)[0];
   if(next!=null){st.timer=setTimeout(()=>this.kick(entry),Math.max(1000,next-Date.now()));st.timer.unref?.();}
  }catch{}
 }
 // Quick-add photos from an earlier run of the app were never added: they go with runPurges, like
 // deleted uploads parked for an undo, which also frees what they stored on the server.
 dropStale(entry){
  const store=this.storeFor(entry);
  for(const item of store.queue())if(item.owner?.stage&&item.owner.session!==this.session)
   store.putQueue({...item,owner:{parked:"",stale:true,session:item.owner.session,state:item.state,epoch:"",purgeAfter:0},state:"parked",nextAt:null});
 }
 // The uploads of a task that is gone (deleted here or on another device, or an upload that
 // finished after its task went) wait parked for the delete's undo (task/restoreTask names the
 // old task: restoredFrom), then go with runPurges. They no longer count as this task's photos.
 parkDeleted(entry,store,item){
  const st=this.state(entry),now=Date.now();
  if(!item?.owner?.task)return;
  const view=uploads.itemView(item);
  store.putQueue({...item,owner:{parked:item.owner.task,deleted:true,session:this.session,state:["failed","quota","limit"].includes(item.state)?item.state:"queued",
   epoch:st.epoch,purgeAfter:now+UNDO_FALLBACK},state:"parked",nextAt:null});
  this.emit({...view,state:"removed"});
  this.schedulePurge(entry);
 }
 parkOrphans(entry,lists){
  const tids=new Set((lists.tasks||[]).map(task=>task.tid)),store=this.storeFor(entry);
  for(const item of store.queue())if(item.owner?.task&&!tids.has(item.owner.task))this.parkDeleted(entry,store,item);
 }
 // Blobs a publish no longer lists (a task deleted on any device, a photo taken off) are recorded
 // as unreferenced from now: this PC keeps their cached files for the 30 days the sweep waits, so
 // an undo or another device's row that still lists them never loses an expired photo's only
 // original, and the sweep can put a blob back on the server from here.
 noteVanished(entry,lists){
  const st=this.state(entry),now=Date.now(),blobs=new Set();
  for(const task of lists.tasks||[])for(const photo of model.rowPhotos(task)){blobs.add(photo.full);blobs.add(photo.preview);}
  const last=st.lastBlobs;st.lastBlobs=blobs;
  if(!last)return;
  let store=null,recorded=null;
  for(const id of last){
   if(blobs.has(id))continue;
   store=store||this.storeFor(entry);recorded=recorded||new Set(store.unreferenced().map(rec=>rec.blobId));
   if(!recorded.has(id)){store.putUnreferenced({blobId:id,firstSeen:now});recorded.add(id);}
  }
 }
 // Checks and encrypts prepared images; nothing is stored until all of them are sealed.
 async seal(images,owner){
  if(!Array.isArray(images)||!images.length)throw Error("INVALID_PHOTO");
  const sealed=[];
  for(const image of images){
   if(!image||typeof image!=="object")throw Error("INVALID_PHOTO");
   const full=preparedImage(image.full,FULL_SIDE,blob.MAX_FULL),preview=preparedImage(image.preview,PREVIEW_SIDE,blob.MAX_PREVIEW,["image/jpeg"]);
   const id=blob.newBlobId(),key=blob.newPhotoKey(),previewId=blob.newBlobId(),fullId=blob.newBlobId();
   const previewBytes=await blob.encryptPhotoBlob({key,blobId:previewId,kind:"preview",plaintext:preview.bytes});
   const fullBytes=await blob.encryptPhotoBlob({key,blobId:fullId,kind:"full",plaintext:full.bytes});
   const item={photoId:id,owner,key,createdAt:Date.now()+sealed.length,state:owner.defer?"deferred":"queued",attempts:0,nextAt:null,code:null,
    meta:{mime:full.mime,width:full.width,height:full.height,size:full.bytes.length,name:storedName(image.name,full.mime),added_at:Date.now()},
    preview:{blobId:previewId,size:previewBytes.length},full:{blobId:fullId,size:fullBytes.length},uploaded:{preview:false,full:false}};
   model.newPhoto(uploads.photoEntry(item));
   sealed.push({item,previewBytes,fullBytes});
   full.bytes.fill(0);preview.bytes.fill(0);
  }
  return sealed;
 }
 // Writes sealed images to the cache and the queue in one synchronous step (a sweep never sees
 // their files without their records).
 enqueue(entry,sealed){
  const store=this.storeFor(entry);this.ready(entry);
  for(const {item,previewBytes,fullBytes} of sealed){store.writeBlob(item.preview.blobId,previewBytes);store.writeBlob(item.full.blobId,fullBytes);store.putQueue(item);}
  const views=sealed.map(({item})=>uploads.itemView(item));
  for(const view of views)this.emit(view);
  this.kick(entry);
  return views;
 }
 taskInfo(entry,taskId){
  if(typeof taskId!=="string"||!taskId)throw Error("INVALID_PHOTO");
  const lists=this.lists(entry),task=lists.tasks.find(row=>row.tid===taskId);
  if(!task)throw Error("ENTITY_DELETED");
  return {lists,task,secret:copies.secretTasks(lists).has(taskId)};
 }
 // photo/add: pasted images onto an existing task (the detail memo).
 async add(entry,taskId,images){
  this.requireWrite(entry);
  const {task,secret}=this.taskInfo(entry,taskId);
  if(secret&&!this.secretUnlocked(entry))throw Error("SECRET_LOCKED");
  const store=this.storeFor(entry),queued=store.queue().filter(item=>item.owner?.task===taskId).length;
  if(!Array.isArray(images)||model.rowPhotos(task).length+queued+images.length>model.PHOTO_LIMIT)throw Error(Array.isArray(images)?"PHOTO_LIMIT":"INVALID_PHOTO");
  const sealed=await this.seal(images,{task:taskId});
  this.taskInfo(entry,taskId);
  return this.enqueue(entry,sealed);
 }
 // photo/stage: images pasted into the quick add before the task exists. defer: do not upload
 // yet (AI mode reads them; they are uploaded only if attached).
 async stage(entry,images,options={}){
  this.requireWrite(entry);
  if(!Array.isArray(images)||images.length>model.PHOTO_LIMIT)throw Error("PHOTO_LIMIT");
  const sealed=await this.seal(images,{stage:"",session:this.session,...(options?.defer===true?{defer:true}:{})});
  for(const {item} of sealed){item.owner={stage:item.photoId,session:this.session};if(options?.defer===true)item.state="deferred";}
  return this.enqueue(entry,sealed);
 }
 // photo/attach: staged photos onto a task made without them (the AI flow, several tasks).
 attach(entry,taskId,stageIds){
  const {task}=this.taskInfo(entry,taskId),store=this.storeFor(entry);
  if(!Array.isArray(stageIds)||!stageIds.length)throw Error("INVALID_PHOTO");
  const items=stageIds.map(id=>store.getQueue(photoId(id))).filter(item=>item?.owner?.stage);
  const queued=store.queue().filter(item=>item.owner?.task===taskId).length;
  if(model.rowPhotos(task).length+queued+items.length>model.PHOTO_LIMIT)throw Error("PHOTO_LIMIT");
  const views=[];
  for(const item of items){
   const moved={...item,owner:{task:taskId},state:["deferred","ready"].includes(item.state)?"queued":item.state};
   store.putQueue(moved);views.push(uploads.itemView(moved));this.emit(views.at(-1));
  }
  this.kick(entry);
  return views;
 }
 // photo/discard: staged photos the quick add dropped.
 async discard(entry,stageIds){
  if(!Array.isArray(stageIds))throw Error("INVALID_PHOTO");
  const store=this.storeFor(entry);let client=null;
  try{client=this.client(entry);}catch{}
  for(const id of stageIds){
   const item=store.getQueue(photoId(id));if(!item?.owner?.stage)continue;
   await uploads.discard(item,{store,client:client||{del:async()=>{}}});
   this.emit({...uploads.itemView(item),state:"removed"});
  }
  return true;
 }
 // photo/remove: a photo off a task, uploaded or not. What it takes off is kept for this run so
 // photo/restore (the undo notice) can put it back: a listed photo's entry and its neighbours (its
 // blobs stay on the server until no task has listed them for 30 days, the sweep), an upload
 // parked in the queue as it is (dropped at the next start).
 async remove(entry,taskId,id){
  photoId(id);
  const st=this.state(entry),store=this.storeFor(entry),item=store.getQueue(id);
  if(item&&item.owner?.task===taskId){
   if(!st.secret&&(st.taskSecret.get(taskId)===true||copies.secretTasks(this.lists(entry)).has(taskId)))throw Error("SECRET_LOCKED");
   store.putQueue({...item,owner:{parked:taskId,session:this.session,state:item.state,epoch:st.epoch,purgeAfter:Date.now()+UNDO_FALLBACK},state:"parked",nextAt:null});
   st.removed.set(taskId+"/"+id,{seq:++st.removedSeq,taskId,photoId:id,queued:true});
   this.emit({...uploads.itemView(item),state:"removed"});
   this.schedulePurge(entry);
   return true;
  }
  const {task,secret}=this.taskInfo(entry,taskId);
  if(secret&&!this.secretUnlocked(entry))throw Error("SECRET_LOCKED");
  const list=model.rowPhotos(task),index=list.findIndex(p=>p.id===id);
  await this.mutate(entry,"task/removeTaskPhoto",[taskId,id],()=>{
   if(index<0)return;
   const photo=list[index],now=Date.now();
   st.removed.set(taskId+"/"+id,{seq:++st.removedSeq,taskId,photoId:id,photo,index,after:list[index-1]?.id??null,before:list[index+1]?.id??null});
   // Its blobs, to free once the undo is over (only if no task lists them then).
   for(const blobId of [photo.full,photo.preview])
    store.putUnreferenced({blobId,firstSeen:now,purge:true,epoch:st.epoch,purgeAfter:now+UNDO_FALLBACK,taskId,photoId:id});
   st.purgePending=true;this.schedulePurge(entry);
  });
  return true;
 }
 schedulePurge(entry){
  const st=this.state(entry);
  clearTimeout(st.purgeTimer);
  st.purgeTimer=setTimeout(()=>{st.purgeTimer=null;void this.runPurges(entry).catch(()=>{});},UNDO_FALLBACK+100);
  st.purgeTimer.unref?.();
 }
 // photo/purge: the undo notice of these deletes left without an undo ([{taskId, photoId}]): their
 // blobs go from the server now, the ones no task lists any more. Answers {deleted, pending}.
 async purge(entry,items){
  if(!Array.isArray(items)||items.length>256)throw Error("INVALID_PHOTO");
  const st=this.state(entry),store=this.storeFor(entry);
  for(const raw of items){
   if(!raw||typeof raw.taskId!=="string")throw Error("INVALID_PHOTO");
   const id=photoId(raw.photoId),key=raw.taskId+"/"+id,rec=st.removed.get(key);
   if(!rec)continue;
   st.removed.delete(key);
   if(rec.queued){
    const item=store.getQueue(id);
    if(item?.owner?.parked===rec.taskId)store.putQueue({...item,owner:{...item.owner,purgeAfter:0,dueAt:Date.now()}});
    continue;
   }
   for(const blobId of [rec.photo.full,rec.photo.preview]){
    const old=store.unreferenced().find(r=>r.blobId===blobId);
    if(old?.purge)store.putUnreferenced({...old,purgeAfter:0,dueAt:Date.now()});
   }
  }
  return this.runPurges(entry);
 }
 // Frees what deletes left once their undo is over: parked uploads (record, cache, what reached the
 // server) and the server copies of deleted photos' blobs that no task lists or queue holds any
 // more (a recurring task's copies or another task sharing them keep them). Those are judged only
 // on lists pulled after the undo ended (one sync first when needed): a row another device wrote
 // meanwhile still counts. Their cached files and records stay until the sweep's 30-day mark, so
 // its repair step can upload them again if a row elsewhere turns out to list them. A delete the
 // server refused for now (offline) stays marked and is tried again after the next sync.
 runPurges(entry){
  const st=this.state(entry);
  if(st.purging){st.purgeAgain=true;return st.purging;}
  st.purging=this.purgeNow(entry).finally(()=>{
   st.purging=null;
   if(st.purgeAgain){st.purgeAgain=false;void this.runPurges(entry).catch(()=>{});}
  });
  return st.purging;
 }
 async purgeNow(entry){
  const st=this.state(entry),result={deleted:0,pending:0};
  if(!this.active(entry))return result;
  const store=this.storeFor(entry),now=Date.now(),over=rec=>rec.epoch!==st.epoch||(rec.purgeAfter??0)<=now;
  let client=null;try{client=this.client(entry);}catch{}
  const canDelete=!!client&&client.canWrite?.()!==false;
  for(const item of store.queue()){
   if(item.state!=="parked"||!over(item.owner||{}))continue;
   // What reached the server waits for a write session to delete it.
   if(!canDelete&&(item.uploaded?.preview||item.uploaded?.full)){result.pending++;continue;}
   st.removed.delete(item.owner.parked+"/"+item.photoId);
   this.ready(entry);
   await uploads.discard(item,{store,client:canDelete?client:{del:async()=>{}}});
   result.deleted++;
  }
  const recs=store.unreferenced().filter(rec=>rec.purge===true&&over(rec));
  if(recs.length){
   // When each undo ended: the photo/purge call, the fallback time, or now for a lock or restart.
   for(const rec of recs)if(!Number.isSafeInteger(rec.dueAt)){
    rec.dueAt=rec.epoch!==st.epoch?now:Math.min(rec.purgeAfter??now,now);store.putUnreferenced(rec);
   }
   if(canDelete&&!recs.every(rec=>st.pulledAt>=rec.dueAt)){
    const started=Date.now();
    try{await this.syncFirst(entry);st.pulledAt=Math.max(st.pulledAt||0,started);}catch{}
   }
   const keep=sweep.kept(this.lists(entry),store.queue());
   for(const rec of recs){
    this.ready(entry);
    if(rec.taskId&&rec.photoId)st.removed.delete(rec.taskId+"/"+rec.photoId);
    // Listed again (an undo, another task sharing it): it stays.
    if(keep.has(rec.blobId)){store.deleteUnreferenced(rec.blobId);continue;}
    if(!canDelete||!(st.pulledAt>=rec.dueAt)){result.pending++;continue;}
    try{await client.del(rec.blobId);}
    catch(error){if(error.message!=="BLOB_NOT_FOUND"){result.pending++;continue;}}
    store.putUnreferenced({...rec,purge:false,purged:Date.now()});result.deleted++;
   }
  }
  st.purgePending=result.pending>0||store.unreferenced().some(rec=>rec.purge===true);
  return result;
 }
 // One sync before judging what no row lists (waits for a running vault action first).
 async syncFirst(entry){
  for(let i=0;this.workspace.busy&&i<300;i++)await sleep(100);
  this.ready(entry);
  await this.workspace.syncEncrypted();
 }
 // photo/restore: [{taskId, photoId}] removed in this run (photo/remove) back into their tasks,
 // where they were (the latest removal first, so several from one task land in their old order).
 // Answers {restored, failed:[{taskId, photoId, code}]}; refused as a whole when none came back.
 async restore(entry,items){
  this.requireWrite(entry);
  if(!Array.isArray(items)||!items.length||items.length>256)throw Error("INVALID_PHOTO");
  const st=this.state(entry),store=this.storeFor(entry),restored=[],failed=[],byTask=new Map(),recs=[];
  const fail=(rec,code)=>failed.push({taskId:rec.taskId,photoId:rec.photoId,code:CODES.has(code)?code:"PHOTO_ACTION_FAILED"});
  for(const raw of items){
   if(!raw||typeof raw.taskId!=="string")throw Error("INVALID_PHOTO");
   const id=photoId(raw.photoId),rec=st.removed.get(raw.taskId+"/"+id);
   if(rec)recs.push(rec);else fail({taskId:raw.taskId,photoId:id},"PHOTO_NOT_FOUND");
  }
  recs.sort((a,b)=>b.seq-a.seq);
  let queued=false;
  for(const rec of recs){
   let info;
   try{info=this.taskInfo(entry,rec.taskId);}catch(error){fail(rec,error.message);continue;}
   if(info.secret&&!this.secretUnlocked(entry)){fail(rec,"SECRET_LOCKED");continue;}
   if(!rec.queued){if(!byTask.has(rec.taskId))byTask.set(rec.taskId,[]);byTask.get(rec.taskId).push(rec);continue;}
   const item=store.getQueue(rec.photoId);
   if(item?.owner?.parked!==rec.taskId){fail(rec,"PHOTO_NOT_FOUND");continue;}
   const state=["failed","quota","limit"].includes(item.owner.state)?item.owner.state:"queued";
   // Both blobs go up again (an upload cut by the removal freed what it had stored).
   const back={...item,owner:{task:rec.taskId},state,nextAt:null,attempts:0,uploaded:{preview:false,full:false}};
   store.putQueue(back);this.emit(uploads.itemView(back));
   st.removed.delete(rec.taskId+"/"+rec.photoId);restored.push({taskId:rec.taskId,photoId:rec.photoId});queued=true;
  }
  for(const [taskId,list] of byTask){
   try{await this.mutate(entry,"task/restoreTaskPhotos",[taskId,list.map(r=>({photo:r.photo,after:r.after,before:r.before,index:r.index}))]);}
   catch(error){if(error.message!=="PHOTO_EXISTS"){for(const rec of list)fail(rec,error.message);continue;}}
   for(const rec of list){
    st.removed.delete(rec.taskId+"/"+rec.photoId);restored.push({taskId:rec.taskId,photoId:rec.photoId});
    // Listed again: nothing to free.
    for(const blobId of [rec.photo.full,rec.photo.preview])try{store.deleteUnreferenced(blobId);}catch{}
   }
  }
  if(queued)this.kick(entry);
  if(!restored.length&&failed.length)throw Error(failed[0].code);
  return {restored,failed};
 }
 // photo/retry: failed, over-quota or over-limit photos (one, or all) try again now.
 retry(entry,id){
  const store=this.storeFor(entry);
  for(const item of store.queue()){
   if(id!=null&&item.photoId!==id)continue;
   if(!["failed","quota","limit","queued"].includes(item.state))continue;
   // Both blobs go up again (the same bytes answer 200): one stored long ago may have been swept
   // as unreferenced by another device meanwhile.
   const next={...item,state:"queued",attempts:0,nextAt:null,code:null,uploaded:{preview:false,full:false}};
   store.putQueue(next);this.emit(uploads.itemView(next));
  }
  this.kick(entry);
  return true;
 }
 states(entry){
  const lists=this.lists(entry),hidden=this.secretUnlocked(entry)?new Set():copies.secretTasks(lists);
  return this.storeFor(entry).queue().filter(item=>item.state!=="parked"&&!hidden.has(item.owner?.task)).map(item=>uploads.itemView(item));
 }

 /* ---------------- images ---------------- */
 // The photo by id: a queued one (not in a row yet) or one a live task lists.
 find(entry,id){
  photoId(id);
  const store=this.storeFor(entry),lists=this.lists(entry),secret=copies.secretTasks(lists),item=store.getQueue(id);
  if(item){
   // A parked upload keeps its task's secret state (the task may be gone: its last-seen state).
   const tid=item.owner?.task??item.owner?.parked,st=this.state(entry);
   return {photo:uploads.photoEntry(item),item,secret:!!tid&&(secret.has(tid)||st.taskSecret.get(tid)===true),task:lists.tasks.find(t=>t.tid===item.owner?.task)||null};
  }
  const ref=copies.photoRefs(lists).get(id);
  if(!ref)throw Error("PHOTO_NOT_FOUND");
  return {photo:ref.photo,secret:ref.secret,task:ref.task,ref};
 }
 visible(entry,found){if(found.secret&&!this.secretUnlocked(entry))throw Error("SECRET_LOCKED");return found;}
 // Ciphertext of a blob: this PC's cache, else the server (checked with the key, then cached).
 async blobBytes(entry,store,photo,kind){
  const id=kind==="full"?photo.full:photo.preview;
  if(store.hasBlob(id))return store.readBlob(id);
  const bytes=await this.client(entry).get(id);this.ready(entry);
  (await blob.decryptPhotoBlob({key:photo.key,blobId:id,kind,bytes})).fill(0);
  store.writeBlob(id,bytes);
  return bytes;
 }
 async plain(entry,store,photo,kind){
  const id=kind==="full"?photo.full:photo.preview;
  return blob.decryptPhotoBlob({key:photo.key,blobId:id,kind,bytes:await this.blobBytes(entry,store,photo,kind)});
 }
 // The full image for the copy folder or a download; null when it cannot be had (expired with no
 // original here, gone from the server).
 async plainFull(entry,store,photo){
  if(!store.hasBlob(photo.full)&&(photo.expired_at||!entry.sync))return null;
  try{return await this.plain(entry,store,photo,"full");}
  catch(error){if(["BLOB_NOT_FOUND","PHOTO_BLOB_AUTH","SYNC_REQUIRED"].includes(error.message))return null;throw error;}
 }
 // photo/image: {url (data:), variant, mime, width, height, size, name, expired, hasLocalOriginal}.
 // variant "full" falls back to the preview when the full image is expired and not on this PC,
 // gone from the server (missing: true) or cannot be fetched now (offline: true).
 async image(entry,id,options={}){
  const found=this.visible(entry,this.find(entry,id)),photo=found.photo,store=this.storeFor(entry);
  const base={photoId:id,name:photo.name,size:photo.size,expired:!!photo.expired_at,hasLocalOriginal:store.hasBlob(photo.full)};
  if(options?.variant==="full"){
   let bytes=null;
   if(store.hasBlob(photo.full)||(!photo.expired_at&&entry.sync)){
    try{bytes=await this.plain(entry,store,photo,"full");}
    catch(error){
     if(error.message==="BLOB_NOT_FOUND")base.missing=true;
     else if(["SYNC_UNAVAILABLE","BLOB_UNAVAILABLE","SYNC_REQUIRED","UNAUTHORIZED","AUTH_REQUIRED"].includes(error.message))base.offline=true;
     else throw error;
    }
   }else if(!photo.expired_at)base.offline=true;
   if(bytes)try{return {...base,variant:"full",mime:photo.mime,width:photo.width,height:photo.height,url:dataURL(photo.mime,bytes),
    hasLocalOriginal:store.hasBlob(photo.full)};}finally{bytes.fill(0);}
  }
  const bytes=await this.plain(entry,store,photo,"preview");
  try{return {...base,variant:"preview",mime:"image/jpeg",...previewSize(photo.width,photo.height),url:dataURL("image/jpeg",bytes)};}
  finally{bytes.fill(0);}
 }
 // photo/download: the original (or, for an expired photo with no original here, "미리보기
 // 내려받기") through a save dialog.
 async download(entry,id,options={}){
  const found=this.visible(entry,this.find(entry,id)),photo=found.photo,store=this.storeFor(entry);
  const preview=options?.variant==="preview";
  let bytes=preview?await this.plain(entry,store,photo,"preview"):await this.plainFull(entry,store,photo);
  if(!bytes)throw Error(photo.expired_at?"PHOTO_EXPIRED":"PHOTO_NOT_FOUND");
  try{
   const dot=photo.name.lastIndexOf("."),stem=dot>0?photo.name.slice(0,dot):photo.name;
   const name=preview?stem+" 미리보기.jpg":photo.name,ext=preview||photo.mime==="image/jpeg"?"jpg":"png";
   const dialog=this.runtime().dialog||require("electron").dialog;
   const result=await dialog.showSaveDialog(this.runtime().getWindow?.(),{defaultPath:name,filters:[{name:"이미지",extensions:[ext]}]});
   this.ready(entry);
   if(result.canceled||!result.filePath)return {saved:false};
   fs.writeFileSync(result.filePath,bytes);
   return {saved:true};
  }finally{bytes.fill(0);}
 }
 // photo/gallery: every photo, newest first (a photo several tasks list once, under its main
 // task; taskIds names every task that lists it). While the secret categories are locked a secret
 // task's photo is only a locked place ({photoId, secret, locked, addedAt, size, expired}): no
 // task, name or image.
 gallery(entry){
  const lists=this.lists(entry),store=this.storeFor(entry),secret=copies.secretTasks(lists),open=this.secretUnlocked(entry),out=[];
  const view=(photo,task,extra)=>({photoId:photo.id,taskId:task.tid,title:task.title??"",done:task.done===true,addedAt:photo.added_at,
   mime:photo.mime,width:photo.width,height:photo.height,size:photo.size,name:photo.name,expired:!!photo.expired_at,...extra});
  for(const [,ref] of copies.photoRefs(lists)){
   if(ref.secret&&!open){
    out.push({photoId:ref.photo.id,secret:true,locked:true,addedAt:ref.photo.added_at,size:ref.photo.size,expired:!!ref.photo.expired_at});
    continue;
   }
   out.push(view(ref.photo,ref.task,{secret:ref.secret,hasLocalOriginal:store.hasBlob(ref.photo.full),state:"synced",tasks:ref.tasks.length,
    taskIds:ref.tasks.map(t=>t.tid)}));
  }
  for(const item of store.queue()){
   const task=item.owner?.task&&lists.tasks.find(t=>t.tid===item.owner.task);
   if(!task||(secret.has(task.tid)&&!open))continue;
   out.push(view(uploads.photoEntry(item),task,{secret:secret.has(task.tid),hasLocalOriginal:true,state:item.state,tasks:1,taskIds:[task.tid]}));
  }
  out.sort((a,b)=>b.addedAt-a.addedAt||(a.photoId<b.photoId?-1:1));
  return {photos:out};
 }
 // photo/usage: {used, limit, blobCount} from the server (null offline) and this vault's counts.
 async usage(entry){
  const lists=this.lists(entry),refs=copies.photoRefs(lists),store=this.storeFor(entry);
  let expiredCount=0;for(const ref of refs.values())if(ref.photo.expired_at)expiredCount++;
  const queued=store.queue().filter(item=>item.owner?.task);
  let server=null;
  try{server=await this.client(entry).usage();}catch{}
  return {used:Number.isSafeInteger(server?.used)?server.used:null,limit:Number.isSafeInteger(server?.limit)?server.limit:null,
   blobCount:Number.isSafeInteger(server?.count)?server.count:null,count:refs.size+queued.length,expiredCount,
   localOnly:queued.filter(item=>item.state==="quota").length,offline:!server};
 }

 /* ---------------- copy folder ---------------- */
 scheduleCopies(entry,delay=1500){
  const st=this.state(entry);
  if(st.copyTimer)return;
  st.copyTimer=setTimeout(()=>{st.copyTimer=null;void this.runCopies(entry).catch(()=>{});},delay);
  st.copyTimer.unref?.();
 }
 async runCopies(entry){
  const st=this.state(entry);
  if(st.copying){st.copyAgain=true;return null;}
  if(!this.active(entry))return null;
  st.copying=true;
  try{
   const settings=this.settings(),store=this.storeFor(entry),lists=this.lists(entry),folder=this.folder();
   const plan=copies.planCopies({lists,copies:store.copies(),enabled:settings.photoCopy===true,folder});
   const result=plan.write.length||plan.remove.length||plan.forget.length?await copies.applyCopies(plan,{folder,store,
    plain:photo=>this.plainFull(entry,store,photo),ready:()=>this.ready(entry)}):{written:0,removed:0};
   // Every listed photo's preview is kept here (small): a backup holds it, also for photos added
   // on other devices and expired ones (all that is left of them).
   await this.ensurePreviews(entry,store,lists);
   // With copies on, secret tasks' photos are kept here too, only encrypted (the blob cache).
   if(settings.photoCopy===true&&entry.sync)for(const [,ref] of copies.photoRefs(lists)){
    if(!ref.secret||ref.photo.expired_at||store.hasBlob(ref.photo.full))continue;
    this.ready(entry);
    try{await this.blobBytes(entry,store,ref.photo,"full");}catch(error){if(!["BLOB_NOT_FOUND","PHOTO_BLOB_AUTH"].includes(error.message))break;}
   }
   st.copyError=null;
   return result;
  }catch(error){
   st.copyError=["COPY_FOLDER_UNAVAILABLE","COPY_NAME_EXHAUSTED"].includes(error.message)||error.code?"COPY_FOLDER_UNAVAILABLE":null;
   return null;
  }finally{
   st.copying=false;
   if(st.copyAgain){st.copyAgain=false;this.scheduleCopies(entry);}
  }
 }
 // Downloads the previews of listed photos this PC does not have (checked with their keys).
 async ensurePreviews(entry,store,lists){
  if(!entry.sync)return 0;
  let fetched=0;
  for(const [,ref] of copies.photoRefs(lists)){
   if(store.hasBlob(ref.photo.preview))continue;
   this.ready(entry);
   try{await this.blobBytes(entry,store,ref.photo,"preview");fetched++;}
   catch(error){if(["BLOB_NOT_FOUND","PHOTO_BLOB_AUTH"].includes(error.message))continue;break;}
  }
  return fetched;
 }
 // Before a backup: the previews it should hold (best effort; offline it holds what is here).
 async prepareBackup(entry){
  try{return await this.ensurePreviews(entry,this.storeFor(entry),this.lists(entry));}catch{return 0;}
 }
 settingsView(){
  const s=this.settings(),st=this.workspace.active?.photos;
  return {copy:s.photoCopy===true,folder:this.folder(),defaultFolder:this.defaultFolder(),customFolder:!!s.photoFolder,
   attachAi:s.photoAttachAi===true,copyError:st?.copyError??null};
 }
 // The settings changed (photo/settings or settings/set): the copy folder follows.
 settingsChanged(){const entry=this.workspace.active;if(this.active(entry))this.scheduleCopies(entry,0);}
 setSettings(patch){
  if(!patch||typeof patch!=="object"||Array.isArray(patch))throw Error("INVALID_SETTINGS");
  const names={copy:"photoCopy",folder:"photoFolder",attachAi:"photoAttachAi"},mapped={};
  for(const [key,value] of Object.entries(patch)){if(!names[key])throw Error("INVALID_SETTINGS");mapped[names[key]]=value;}
  const settings=require("../modules/appSettings");
  if(this.runtime().updatePhotoSettings)this.runtime().updatePhotoSettings(mapped);
  else try{settings.updateSettings(mapped);}catch{throw Error("INVALID_SETTINGS");}
  this.settingsChanged();
  return this.settingsView();
 }
 async folderAction(action){
  const folder=this.folder();
  if(action==="open"){
   // Only a real folder is opened: openPath runs a file, and Windows reads "x.cmd." as x.cmd.
   if(!require("../modules/appSettings").validFolder(folder))throw Error("COPY_FOLDER_UNAVAILABLE");
   try{
    fs.mkdirSync(folder,{recursive:true});
    const stat=fs.lstatSync(folder),real=fs.realpathSync.native(folder);
    const same=process.platform==="win32"?real.toLowerCase()===path.resolve(folder).toLowerCase():real===path.resolve(folder);
    if(!stat.isDirectory()||stat.isSymbolicLink()||!same)throw Error("COPY_FOLDER_UNAVAILABLE");
   }catch{throw Error("COPY_FOLDER_UNAVAILABLE");}
   const shell=this.runtime().shell||require("electron").shell;
   if(await shell.openPath(folder))throw Error("COPY_FOLDER_UNAVAILABLE");
   return this.settingsView();
  }
  if(action!=="choose")throw Error("INVALID_PHOTO_ACTION");
  const dialog=this.runtime().dialog||require("electron").dialog;
  const result=await dialog.showOpenDialog(this.runtime().getWindow?.(),{title:"사진 사본을 둘 폴더",defaultPath:folder,properties:["openDirectory","createDirectory"]});
  if(result.canceled||!result.filePaths?.[0])return {...this.settingsView(),changed:false};
  const chosen=path.normalize(result.filePaths[0]);
  if(!require("../modules/appSettings").validFolder(chosen))throw Error("COPY_FOLDER_UNAVAILABLE");
  return {...this.setSettings({folder:chosen===this.defaultFolder()?"":chosen}),changed:true};
 }

 /* ---------------- secret categories ---------------- */
 // photo/secretSession: the renderer unlocked (right after vault/verifyUser) or locked them.
 secretSession(entry,unlocked){
  const st=this.state(entry);
  if(unlocked===true){
   if(!(Date.now()-(entry.verifiedAt||0)<=SECRET_PROOF))throw Error("SECRET_VERIFY_REQUIRED");
   st.secret=true;
  }else st.secret=false;
  // The lists carry secret tasks' photo names only while unlocked.
  try{require("./applicationRouting").publish(this.workspace,entry,{force:true});}catch{}
  return {unlocked:st.secret};
 }

 /* ---------------- sweeps ---------------- */
 maybeSweep(entry,force=false){
  const st=this.state(entry);
  if(st.sweeping)return st.sweeping;
  try{
   if(!this.active(entry)||!entry.sync)return null;
   if(!force&&!sweep.sweepDue(this.storeFor(entry).meta(),Date.now()))return null;
  }catch{return null;}
  st.sweeping=this.runSweep(entry).finally(()=>{st.sweeping=null;});
  return st.sweeping;
 }
 async runSweep(entry){
  const store=this.storeFor(entry),client=this.client(entry);
  const result=await sweep.runSweep({lists:()=>this.lists(entry),queue:()=>store.queue(),store,client,mutate:(topic,args)=>this.mutate(entry,topic,args),
   canWrite:client.canWrite(),ready:()=>this.ready(entry)});
  this.scheduleCopies(entry);
  return result;
 }

 /* ---------------- AI (#114.5) ---------------- */
 // A staged photo's prepared full image (or its preview, for a company that takes smaller
 // images) for the AI request (main only; never logged).
 async stagedImage(stageId,variant="full"){
  const entry=this.current(),store=this.storeFor(entry),item=store.getQueue(photoId(stageId));
  if(!item?.owner?.stage)throw Error("PHOTO_NOT_FOUND");
  const photo=uploads.photoEntry(item),preview=variant==="preview";
  const size=preview?previewSize(photo.width,photo.height):{width:photo.width,height:photo.height};
  return {bytes:await this.plain(entry,store,photo,preview?"preview":"full"),mime:preview?"image/jpeg":photo.mime,...size,name:photo.name};
 }
 // A backup's photo blobs (backupWorkspace export).
 backupSource(entry){
  try{return require("./photoBackup").backupPhotos(this.lists(entry),this.storeFor(entry));}catch{return null;}
 }

 /* ---------------- IPC ---------------- */
 // One photo/* request. Answers {success, data} with data a result or {code}.
 async request(action,args){
  try{
   const data=await this.dispatch(action,Array.isArray(args)?args:[]);
   return {success:true,data:data===undefined?null:data};
  }catch(error){
   return {success:false,data:{code:CODES.has(error?.message)?error.message:"PHOTO_ACTION_FAILED"}};
  }
 }
 async dispatch(action,args){
  const [a,b]=args;
  if(action==="settings")return a==="set"?this.setSettings(b):this.settingsView();
  if(action==="folder")return this.folderAction(a);
  const entry=this.current();
  switch(action){
   case "add":return this.add(entry,a,b);
   case "stage":return this.stage(entry,a,b);
   case "attach":return this.attach(entry,a,b);
   case "discard":return this.discard(entry,a);
   case "remove":return this.remove(entry,a,b);
   case "restore":return this.restore(entry,a);
   case "purge":return this.purge(entry,a);
   case "retry":return this.retry(entry,a==null?null:photoId(a));
   case "states":return this.states(entry);
   case "image":return this.image(entry,a,b);
   case "download":return this.download(entry,a,b);
   case "gallery":return this.gallery(entry);
   case "usage":return this.usage(entry);
   case "secretSession":return this.secretSession(entry,a===true);
   case "sweep":{const run=this.maybeSweep(entry,true);if(!run)throw Error("SYNC_REQUIRED");return run;}
   default:throw Error("INVALID_PHOTO_ACTION");
  }
 }
}
const ACTIONS=["add","stage","attach","discard","remove","restore","purge","retry","states","image","download","gallery","usage","secretSession","sweep","settings","folder"];
module.exports={PhotoService,ACTIONS,CODES,storedName,previewSize};
