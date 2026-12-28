const {ApplicationAdapter,mutationTopics:single,compositeTopics}=require("./applicationAdapter");
// Composite topics (duplicate, delete a category in use) are mutations too.
const mutationTopics={has:topic=>single.has(topic)||compositeTopics.has(topic)};
const reads={"task/getAllTaskList":"tasks","task/getAllSubtaskList":"subtasks","category/getCategoryList":"categories","tasks_categories/getTasksCategoriesList":"relations"};
// A mutation that arrives while a vault action holds the vault (a sync, a user check, pairing)
// waits for it, up to MUTATION_WAIT ms, and then applies in arrival order. The sync engine signs,
// pushes and settles outbox drafts across awaits, so a change must never land inside a run. Nothing
// that holds the vault waits for a mutation, so the wait cannot deadlock; a queued change is applied
// synchronously and the queue starts one sync after it drains.
// A change of an AI app (#117, changeForAgent) waits in the same queue, longer (AGENT_WAIT) and
// behind every change of the user, those that come after it too. One that waits never makes a
// change of the user wait: usersWait, not the length of the queue, says whether a new one must.
const MUTATION_WAIT=10000,AGENT_WAIT=20000,MUTATION_POLL=25;
function queueMutation(service,run){
 const queue=service.mutationQueue||(service.mutationQueue=[]);
 return new Promise((resolve,reject)=>{queue.push({run,resolve,reject,until:Date.now()+(service.mutationWait??MUTATION_WAIT)});scheduleDrain(service);});
}
const usersWait=service=>!!service.mutationQueue?.some(item=>!item.agent);
function scheduleDrain(service){
 if(!service.mutationTimer)service.mutationTimer=setTimeout(()=>{service.mutationTimer=null;drainMutations(service);},MUTATION_POLL);
}
function drainMutations(service){
 const queue=service.mutationQueue||[];let applied=false;
 while(queue.length&&!service.busy){
  const item=queue.find(item=>!item.agent)||queue[0];queue.splice(queue.indexOf(item),1);
  let value;try{value=(item.agent||item.run)();}catch(error){item.reject(error);continue;}
  const changed=!item.agent||value.changed;applied=applied||changed;item.resolve(value);
  // The next change of an AI app waits for the sync that sends this one.
  if(item.agent&&changed)break;
 }
 // The waits differ, so any item can be the first to run out, whatever is in front of it.
 const now=Date.now();
 for(const item of queue.filter(item=>item.until<=now)){queue.splice(queue.indexOf(item),1);item.reject(Error("VAULT_BUSY"));}
 if(applied&&!service.busy)void service.syncEncrypted().catch(()=>{});
 if(queue.length)scheduleDrain(service);
}
// Applies one mutation and answers it; throws when it cannot (the caller answers the error).
function applyMutation(service,entry,topic,reqId,args){
 const result=applyOnly(service,entry,topic,args);
 service.group?.ipcService.sender(topic,reqId,true,result);
}
function applyOnly(service,entry,topic,args){
 const result=withAdapter(service,entry,adapter=>({syncV2Ack:true,clientChangeId:adapter.mutate(topic,args)}));
 publish(service,entry);
 return result;
}
// Runs work(adapter, store) on the open vault of this session.
function withAdapter(service,entry,work){
 if(service.active!==entry||entry.uid!==service.runtime().getAccount())throw Error("VAULT_SESSION_CHANGED");
 if(!entry.applicationActive)throw Error("VAULT_SESSION_CHANGED");
 return entry.controller.use(store=>{
  const {EncryptedReplica}=require("./replica"),meta=store.get("confirmed","$sync-state");
  if(!meta)throw Error("SYNC_REQUIRED");
  return work(new ApplicationAdapter(new EncryptedReplica(store,meta.scope,{initialize:false})),store);
 });
}
// A change main makes itself (photos, #114: an upload finished, a sweep), on the same path and in
// the same order as the renderer's: it waits while a vault action holds the vault. Resolves with
// the change id, rejects with the model's error code. commit: what main notes about the change, in
// the same turn as the change, so a lock right after it cannot come in between.
function mutateInternal(service,entry,topic,args,commit){
 return runForUser(service,()=>{const result=applyOnly(service,entry,topic,args);commit?.();return result;});
}
// Runs an edit of the user in main, now or after what holds the vault and the edits before it.
function runForUser(service,run){
 if(service.busy||usersWait(service))return queueMutation(service,run);
 try{const result=run();void service.syncEncrypted().catch(()=>{});return Promise.resolve(result);}
 catch(error){return Promise.reject(error);}
}
// An edit on plain rows (ApplicationAdapter.change) of the user (undoing what an AI app did) or, as
// changeForAgent, of an AI app: work(adapter, store) does all of it in one store transaction and
// answers {changed, ...}. Once that is stored nothing may turn the answer into a failure, so a
// failing publish is left to the next one, which the sync after it makes.
function applyWork(service,entry,work){
 const result=withAdapter(service,entry,work);
 if(result.changed)try{publish(service,entry);}catch{}
 return result;
}
const changeForUser=(service,entry,work)=>runForUser(service,()=>applyWork(service,entry,work));
// It waits as the comment at the top says, one at a time: the next one starts after the sync that
// sends this one. Rejects with VAULT_BUSY when the wait is over, AGENT_CANCELLED when `signal`
// aborts before it starts, VAULT_LOCKED when the vault locks meanwhile, also if it is open again
// by the time its turn comes.
function changeForAgent(service,entry,work,{signal}={}){
 const session=entry.abort.signal,agent=()=>{
  if(session.aborted||service.active!==entry||entry.uid!==service.runtime().getAccount())throw Error("VAULT_LOCKED");
  return applyWork(service,entry,work);
 };
 if(signal?.aborted)return Promise.reject(Error("AGENT_CANCELLED"));
 if(!service.busy&&!service.mutationQueue?.length)try{
  const result=agent();if(result.changed)void service.syncEncrypted().catch(()=>{});return Promise.resolve(result);
 }catch(error){return Promise.reject(error);}
 const queue=service.mutationQueue||(service.mutationQueue=[]);
 return new Promise((resolve,reject)=>{
  const leave=code=>()=>{const at=queue.indexOf(item);if(at>=0){queue.splice(at,1);item.reject(Error(code));}};
  const cancelled=leave("AGENT_CANCELLED"),locked=leave("VAULT_LOCKED");
  const end=settle=>value=>{signal?.removeEventListener("abort",cancelled);session.removeEventListener("abort",locked);settle(value);};
  // run is what quitting and signing out call (workspaceService applyWaiting) to save what waits. A
  // change of the user goes in then; this one never does: its caller hears that nothing was changed.
  const item={agent,run:()=>{throw Error("VAULT_LOCKED");},resolve:end(resolve),reject:end(reject),until:Date.now()+(service.agentWait??AGENT_WAIT)};
  signal?.addEventListener("abort",cancelled);session.addEventListener("abort",locked);
  queue.push(item);scheduleDrain(service);
 });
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
   if(service.busy||usersWait(service))await queueMutation(service,run);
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
 // A sync brings rows of other devices one change after the other, and publish sees only the last:
 // a grant (#117) must fall away at any of them.
 try{entry.controller.use(store=>require("../agent/agentVault").watchGrants(store));}catch{}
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
  // AI apps (#117) first: a category that is not secret any more loses its grants. Never breaks a publish.
  try{service.agentService?.().rowsChanged?.(entry);}catch{}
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
module.exports={intercept,publish,publishStatus,ensureOwnName,mutateInternal,withAdapter,changeForUser,changeForAgent};
