const {ApplicationAdapter,mutationTopics:single,compositeTopics}=require("./applicationAdapter");
// Composite topics (duplicate, delete a category in use) are mutations too.
const mutationTopics={has:topic=>single.has(topic)||compositeTopics.has(topic)};
const reads={"task/getAllTaskList":"tasks","task/getAllSubtaskList":"subtasks","category/getCategoryList":"categories","tasks_categories/getTasksCategoriesList":"relations"};
// A mutation that arrives while a vault action holds the vault (a sync, a user check, pairing)
// waits for it, up to MUTATION_WAIT ms, and then applies in arrival order. The sync engine signs,
// pushes and settles outbox drafts across awaits, so a change must never land inside a run. Nothing
// that holds the vault waits for a mutation, so the wait cannot deadlock; a queued change is applied
// synchronously and the queue starts one sync after it drains.
const MUTATION_WAIT=10000,MUTATION_POLL=25;
function queueMutation(service,run){
 const queue=service.mutationQueue||(service.mutationQueue=[]);
 return new Promise((resolve,reject)=>{queue.push({run,resolve,reject,until:Date.now()+(service.mutationWait??MUTATION_WAIT)});scheduleDrain(service);});
}
function scheduleDrain(service){
 if(!service.mutationTimer)service.mutationTimer=setTimeout(()=>{service.mutationTimer=null;drainMutations(service);},MUTATION_POLL);
}
function drainMutations(service){
 const queue=service.mutationQueue||[];let applied=false;
 while(queue.length&&!service.busy){const item=queue.shift();try{const value=item.run();applied=true;item.resolve(value);}catch(error){item.reject(error);}}
 // Same wait for every item, so the oldest expires first.
 for(const now=Date.now();queue.length&&queue[0].until<=now;)queue.shift().reject(Error("VAULT_BUSY"));
 if(applied&&!service.busy)void service.syncEncrypted().catch(()=>{});
 if(queue.length)scheduleDrain(service);
}
// Applies one mutation and answers it; throws when it cannot (the caller answers the error).
function applyMutation(service,entry,topic,reqId,args){
 const result=applyOnly(service,entry,topic,args);
 service.group?.ipcService.sender(topic,reqId,true,result);
}
function applyOnly(service,entry,topic,args){
 if(service.active!==entry||entry.uid!==service.runtime().getAccount())throw Error("VAULT_SESSION_CHANGED");
 if(!entry.applicationActive)throw Error("VAULT_SESSION_CHANGED");
 const result=entry.controller.use(store=>{
  const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
  if(!meta)throw Error("SYNC_REQUIRED");
  return {syncV2Ack:true,clientChangeId:new ApplicationAdapter(new EncryptedReplica(store,meta.scope,{initialize:false})).mutate(topic,args)};
 });
 publish(service,entry);
 return result;
}
// A change main makes itself (photos, #114: an upload finished, a sweep), on the same path and in
// the same order as the renderer's: it waits while a vault action holds the vault. Resolves with
// the change id, rejects with the model's error code. commit: what main notes about the change, in
// the same turn as the change, so a lock right after it cannot come in between.
function mutateInternal(service,entry,topic,args,commit){
 const run=()=>{const result=applyOnly(service,entry,topic,args);commit?.();return result;};
 if(service.busy||service.mutationQueue?.length)return queueMutation(service,run);
 try{const result=run();void service.syncEncrypted().catch(()=>{});return Promise.resolve(result);}
 catch(error){return Promise.reject(error);}
}
async function intercept(service,topic,reqId,args){
 const entry=service.active,ipc=service.group?.ipcService;
 if(!entry?.applicationActive||entry.uid!==service.runtime().getAccount()||!ipc)return false;
 const supported=mutationTopics.has(topic)||reads[topic]||["auth/isDatabaseReady","socket/connect","system/stateListenReady","sync-v2/getStatus","sync-v2/retry"].includes(topic);
 const handled=supported||/^(task|category|tasks_categories)\//.test(topic);
 if(!handled)return false;
 try{
  if(!supported)throw Error("UNSUPPORTED_APPLICATION_ACTION");
  if(topic==="auth/isDatabaseReady"&&args[0]!==entry.uid)throw Error("ACCOUNT_MISMATCH");
  if(topic==="socket/connect"){await service.syncEncrypted();ipc.sender(topic,reqId,true);return true;}
  if(mutationTopics.has(topic)){
   // Photos named by id or quick-add stage (#114) become full entries in main.
   const prepared=service.photoService?.().prepare(entry,topic,args);
   const run=()=>{applyMutation(service,entry,topic,reqId,prepared?prepared.args:args);prepared?.commit();};
   if(service.busy||service.mutationQueue?.length)await queueMutation(service,run);
   else{run();void service.syncEncrypted().catch(()=>{});}
   return true;
  }
  if(topic==="sync-v2/retry"){await service.syncEncrypted();ipc.sender(topic,reqId,true,{ready:true});return true;}
  const result=entry.controller.use(store=>{
   const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
   if(!meta)throw Error("SYNC_REQUIRED");
   const replica=new EncryptedReplica(store,meta.scope,{initialize:false}),adapter=new ApplicationAdapter(replica);
   // Tasks go out without photo keys (#114).
   if(reads[topic])return (reads[topic]==="tasks"?rendererLists(service,entry,adapter.lists()):adapter.lists())[reads[topic]];
   if(topic==="sync-v2/getStatus")return statusOf(entry,replica.status());
   return true;
  });
  // Only a change (or the window asking for its state) sends the lists; reads already
  // return their data, and sending the whole list after every request was most of the
  // startup cost with many tasks (#98).
  if(topic==="system/stateListenReady"){
   // A (re)loaded window starts with the secret categories locked; main's photo unlock too (#114).
   try{service.photoService?.().windowReady(entry);}catch{}
   publish(service,entry,{force:true});
  }
  ipc.sender(topic,reqId,true,result);
 }catch(error){ipc.sender(topic,reqId,false,{syncV2Ack:mutationTopics.has(topic),code:error.message});}
 return true;
}
// The lists as the renderer gets them: photos without keys or blob ids (#114).
function rendererLists(service,entry,lists){
 const photos=service.photoService?.();
 return photos?photos.rendererLists(entry,lists):lists;
}
function statusOf(entry,status){
 return {uid:entry.uid,protocolVersion:3,ready:true,connected:!!entry.connected,syncing:!!entry.syncing,canSync:true,seq:status.cursor,pending:status.pending,recovery:status.conflicts,lastSyncedAt:entry.lastSyncedAt??null,error:null};
}
function replicaStatus(entry){
 return entry.controller.use(store=>{
  const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
  return meta?new EncryptedReplica(store,meta.scope,{initialize:false}).status():null;
 });
}
// Status only (no task lists): sent when a sync starts and when it ends without new data.
// Display-only, so a failure here must never break the sync that called it.
function publishStatus(service,entry){
 if(service.active!==entry||!entry.applicationActive||entry.uid!==service.runtime().getAccount())return;
 try{
  const status=replicaStatus(entry);
  if(status)service.group?.ipcService.sender("sync-v2/status",null,true,statusOf(entry,status));
 }catch{}
}
// Sends the lists only when the visible objects changed since the last send to this
// window (store write counter), or when forced (the window (re)loaded and asks for them).
function publish(service,entry,{force=false}={}){
 if(service.active!==entry||entry.uid!==service.runtime().getAccount())return;
 const next=entry.controller.use(store=>{
  const revision=typeof store.revision==="function"?store.revision("visible"):null;
  if(!force&&revision!==null&&entry.published?.store===store&&entry.published.revision===revision)return null;
  const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
  return {store,revision,lists:new ApplicationAdapter(new EncryptedReplica(store,meta.scope,{initialize:false})).lists()};
 });
 if(next){
  service.group?.ipcService.sender("sync-v2/state",null,true,{uid:entry.uid,...rendererLists(service,entry,next.lists)});
  // Photos (#114) follow the lists: the copy folder, the upload queue. Never breaks a publish.
  try{service.photoService?.().observe(entry,next.lists);}catch{}
  // Due reminders (#91) follow the lists while the vault is open.
  service.group?.remindersService?.update(next.lists);
  entry.published={store:next.store,revision:next.revision};
 }
 const status=entry.controller.use(store=>{
  const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
  return new EncryptedReplica(store,meta.scope,{initialize:false}).status();
 });
 service.group?.ipcService.sender("sync-v2/status",null,true,statusOf(entry,status));
}
// Device names (#77, written from 2.5.0): once per session, after a sync, a write PC adds its
// model as its own name when the vault has none for it. Returns true when a change was queued.
function ensureOwnName(service,entry){
 if(entry.ownNameChecked||!require("@thread/e2ee/src/model/deviceNames").writable())return false;
 if(service.active!==entry||!entry.applicationActive||!entry.sync)return false;
 entry.ownNameChecked=true;
 const {ownNameMutation}=require("@thread/e2ee/src/model/deviceNames"),{pcModel}=require("./rotationWorkspace");
 const engine=entry.sync.engine,deviceId=engine.deviceId,role=engine.history.current.devices.get(deviceId)?.role;
 try{
  const queued=entry.controller.use(store=>{
   const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
   if(!meta)return null;
   const adapter=new ApplicationAdapter(new EncryptedReplica(store,meta.scope,{initialize:false}));
   const next=ownNameMutation(adapter.lists().deviceNames,{deviceId,role,model:pcModel()});
   return next?adapter.mutate(...next):null;
  });
  if(queued)publish(service,entry);
  return !!queued;
 }catch{return false;}
}
module.exports={intercept,publish,publishStatus,ensureOwnName,mutateInternal};
