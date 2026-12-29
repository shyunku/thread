const path=require("node:path"),{createHash}=require("node:crypto");
const {LocalVault}=require("./localVault"),{createVaultController}=require("./vaultController");
class VaultWorkspaceService{
 constructor(dependencies){this.dependencies=dependencies;this.active=null;this.generation=0;this.busy=false;this.verifying=false;this.startOpen=true;this.signedOut=new Set();this.leftAccount=null;}
 inject(group){
  this.group=group;
  // Main: power events count from app start (the open at start, #111). Tests call watchStart.
  if(!this.dependencies)try{this.watchStart(require("electron").powerMonitor);}catch{}
 }
 runtime(){
  if(this.dependencies)return this.dependencies;
  const {app,safeStorage,systemPreferences,powerMonitor}=require("electron");
  return this.dependencies={enabled:true,baseDirectory:path.join(require("../modules/filesystem").getUserDataPath(),"e2ee"),
   environment:app.isPackaged?"production":"development",protector:require("../modules/keyProtection").createKeyProtection({app,safeStorage}),
   osAuth:require("./osAuth").createOSAuth({app,systemPreferences}),powerMonitor,
   getWindow:()=>this.group.windowService.mainWindow,openWindow:(route,properties,role)=>this.group.windowService.invokeWindow(route,properties,null,null,role),getAccount:()=>this.group.userService.getCurrent(),
   notify:data=>{const w=this.group.windowService.mainWindow;if(w&&!w.isDestroyed())w.webContents.send("vault/status",null,{success:true,data});},
   // Main's own record of the signed-in account (tokens kept by auth/registerAuthInfoSync). Without
   // a uid: of any account, for AI apps (#117) that ask before the window has named one.
   signedIn:async uid=>{const db=await this.group.databaseService.getRootDatabaseContext();const [row]=await(uid==null?db.all("SELECT refresh_token FROM users WHERE refresh_token <> '' LIMIT 1;",[]):db.all("SELECT refresh_token FROM users WHERE uid = ?;",[uid]));return !!row?.refresh_token;}};
 }
 reset(){
  this.generation++;this.group?.remindersService?.lock();const old=this.active;this.active=null;
  try{old?.unwatch?.();}finally{old?.controller.dispose();}
 }
 vaultFor(uid){
  const d=this.runtime();
  const scope={environment:d.environment,accountId:uid,vaultId:createHash("sha256").update(JSON.stringify([d.environment,uid,"vault-v1"])).digest("hex")};
  return new LocalVault({baseDirectory:d.baseDirectory,scope,protector:d.protector});
 }
 context(){
  const d=this.runtime();if(!d.enabled)throw Error("VAULT_NOT_ENABLED");
  const uid=d.getAccount();if(typeof uid!=="string"||!uid)throw Error("AUTH_REQUIRED");
  if(this.active?.uid!==uid)this.reset();
  if(!this.active){
   const vault=this.vaultFor(uid);
   const entry={uid,vault,unlocked:false,abort:new AbortController()};
   entry.controller=createVaultController({vault,osAuth:d.osAuth,getWindow:d.getWindow,powerMonitor:d.powerMonitor,
    clearRenderer:()=>{this.dropStartOpen();entry.unlocked=false;this.group?.remindersService?.lock();this.photos?.locked(entry);this.agent?.locked();entry.verifiedAt=0;entry.abort.abort();entry.sync?.close();entry.sync=null;entry.connected=false;clearInterval(entry.poller);entry.poller=null;entry.events=null;entry.published=null;
     // Signing out goes on to the login screen: no emptied lists or "locked" warning on the way.
     if(entry.applicationActive&&!entry.leaving&&d.getAccount()===uid){
      this.group?.ipcService.sender("sync-v2/state",null,true,{uid,tasks:[],categories:[],subtasks:[],relations:[]});
      this.group?.ipcService.sender("sync-v2/status",null,true,{uid,ready:false,connected:false,error:"VAULT_LOCKED",pending:null});
     }
     this.generation++;d.notify?.({uid,phase:"LOCKED",generation:this.generation,...(entry.leaving?{signedOut:true}:{})});}});
   this.active=entry;
   const window=d.getWindow(),contents=window?.webContents,closed=()=>{if(this.active===entry)this.reset();},rendererGone=()=>entry.controller.lock();
   window?.once?.("closed",closed);contents?.on?.("render-process-gone",rendererGone);
   entry.unwatch=()=>{
    if(!window?.isDestroyed?.())window?.removeListener?.("closed",closed);
    if(!contents?.isDestroyed?.())contents?.removeListener?.("render-process-gone",rendererGone);
   };
  }
  return this.active;
 }
 async status(){
  if(!this.runtime().enabled)return {enabled:false};
  const entry=this.context(),generation=this.generation,osAvailable=await this.runtime().osAuth.availability();
  if(entry!==this.active||entry.uid!==this.runtime().getAccount()||generation!==this.generation)throw Error("VAULT_SESSION_CHANGED");
  const state=entry.vault.inspect();
  return {enabled:true,uid:entry.uid,...state,phase:entry.unlocked?"UNLOCKED":state.phase,osAvailable,generation:this.generation,serverEncrypted:null};
 }
 async create(password){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context();if(entry.vault.inspect().phase!=="ABSENT")throw Error("VAULT_ALREADY_EXISTS");
  this.busy=true;
  try{
   if(password?.method==="os"){
    if(!await this.runtime().osAuth.availability()||!await this.runtime().osAuth.verify(this.runtime().getWindow()))throw Error("OS_AUTH_FAILED");
    if(this.active!==entry||entry.uid!==this.runtime().getAccount())throw Error("VAULT_SESSION_CHANGED");
    entry.vault.create();
   }else await entry.vault.createWithPassword(password);
   if(this.active!==entry||entry.uid!==this.runtime().getAccount())throw Error("VAULT_SESSION_CHANGED");return this.publishStatus(await this.status());
  }
  finally{password=undefined;this.busy=false;}
 }
 // Lock already notifies; unlock/create must too, or open views keep showing LOCKED.
 publishStatus(value){
  if(value?.uid)this.runtime().notify?.({uid:value.uid,phase:value.phase,generation:value.generation,osAvailable:value.osAvailable});
  return value;
 }
 async unlock(method,password,remember){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context();this.busy=true;
  try{await entry.controller.unlock(method,password);if(entry!==this.active||entry.uid!==this.runtime().getAccount()){entry.controller.lock();throw Error("VAULT_SESSION_CHANGED");}
   entry.unlocked=true;entry.abort=new AbortController();
   // This vault was opened by the user: its lock by hand is over (#111).
   try{entry.vault.setMark("locked-by-user",false);}catch{}
   let skipLockFailed=false;
   if(remember===true)try{entry.vault.setMark("skip-lock",true);}catch{skipLockFailed=true;}
   const value=this.publishStatus(await this.status());
   return skipLockFailed?{...value,skipLockFailed:true}:value;
  }finally{password=undefined;this.busy=false;}
 }
 // 앱 잠금 / 지금 잠그기, always by hand: no open at start in this run, and this account's next
 // start stays locked too (#111). The mark goes first; with no account yet there is no vault to
 // mark. On the login screen it is the account that just left, whose vault is locked already. A
 // mark that cannot be written turns this account's skip off; if that fails too, the lock still
 // happens and the caller hears LOCK_MARK_FAILED.
 lock(){
  this.dropStartOpen();
  const current=this.runtime().getAccount(),uid=current||this.leftAccount;
  let marked=true;
  if(typeof uid==="string"&&uid){
   const vault=this.active?.uid===uid?this.active.vault:this.vaultFor(uid);
   if(vault.mark("locked-by-user")!==true)try{vault.setMark("locked-by-user",true);}
   catch{try{vault.setMark("skip-lock",false);}catch{marked=false;}}
  }
  if(current||!uid)this.context().controller.lock();
  if(!marked)throw Error("LOCK_MARK_FAILED");
 }
 // The account leaves main (#117.5): signing out, a deleted account, the login screen. Its vault
 // locks as in any lock and main has no current account. The LOCKED event says signedOut, so the
 // window goes on to the login screen instead of asking for this account again.
 leaveAccount(){
  const entry=this.active;
  // AI apps (#117) first: a change of theirs that still waits is not one of the user's to save.
  if(entry){entry.leaving=true;this.leftAccount=entry.uid;this.agent?.locked();this.applyWaiting();}
  // No account, no reminders: nobody could unlock them.
  try{this.reset();}finally{this.group?.remindersService?.clear?.();this.group?.userService?.setCurrent?.(null);}
 }
 // The app is about to end (quit, relaunch, an update). Changes made during a sync wait in memory for
 // up to 10 seconds; they go into the store now and are sent after the next start. Nothing of the
 // running sync may go on after this. AI apps (#117) hear that Thread closes before that, so nothing
 // of theirs is among what is saved; every way out of the app comes through here.
 saveBeforeExit(){
  try{this.agent?.closing();}catch{console.error("AGENT_NOT_CLOSED");}
  try{this.applyWaiting();}catch{console.error("WAITING_CHANGES_NOT_SAVED");}
 }
 // Changes that wait for a running sync (applicationRouting's queue) go into the store now: the
 // window that would hear of their failure is leaving. The sync cannot go on after this, so its
 // engine never sees them inside a run; on disk it is a change made after a stopped sync.
 applyWaiting(){
  for(const item of this.mutationQueue?.splice(0)||[])try{item.resolve(item.run());}catch(error){item.reject(error);}
 }
 // Signing out. Until the next sign-in bootstrap refuses this account: a late request of the
 // window must not make it current again.
 signOut(uid){
  this.dropStartOpen();
  for(const id of [uid,this.runtime().getAccount()])if(typeof id==="string"&&id)this.signedOut.add(id);
  this.leaveAccount();
 }
 // Its tokens could not be removed: the account is still signed in, so the window gets an
 // ordinary lock and shows the lock screen.
 signOutFailed(uid){
  this.signedOut.delete(uid);
  this.runtime().notify?.({uid,phase:"LOCKED",generation:this.generation});
 }
 // A sign-in main has checked: the tokens are kept, or the local password matched.
 accountSignedIn(uid){this.signedOut.delete(uid);}
 // One chance per run for the open at start (#111): the first bootstrap takes it; a screen lock,
 // suspend, lock by hand, logout or another account before or after drops it, so a lock in this
 // run is never undone here. watchStart() follows the power events from app start (main: inject).
 takeStartOpen(){const first=this.startOpen;this.dropStartOpen();return first===true;}
 dropStartOpen(){this.startOpen=false;this.unwatchStart?.();this.unwatchStart=null;}
 watchStart(power){
  if(!power?.on||this.unwatchStart||!this.startOpen)return;
  const drop=()=>this.dropStartOpen();
  power.on("lock-screen",drop);power.on("suspend",drop);
  this.unwatchStart=()=>{power.removeListener("lock-screen",drop);power.removeListener("suspend",drop);};
 }
 // Opens this vault with its OS-protected key, no prompt, when this account turned the skip on,
 // its last lock was not by hand (a mark that cannot be read counts as one) and it is the
 // signed-in account in main. False leaves it locked (the lock screen); never throws.
 async openAtStart(entry){
  const d=this.runtime();
  try{
   if(this.busy||entry.vault.mark("skip-lock")!==true||entry.vault.mark("locked-by-user")!==false||entry.vault.inspect().phase!=="LOCKED")return false;
   if(d.signedIn&&await d.signedIn(entry.uid)!==true)return false;
  }catch{return false;}
  if(this.busy||entry!==this.active||entry.unlocked)return false;
  this.busy=true;
  try{
   await entry.controller.openAtStart();
   if(entry!==this.active||entry.uid!==d.getAccount()){entry.controller.lock();return false;}
   entry.unlocked=true;entry.abort=new AbortController();
  }catch{return false;}
  finally{this.busy=false;}
  try{this.publishStatus(await this.status());}catch{}
  return true;
 }
 // This account's skip at start (#111): "get" answers {skipLockOnStart}; "on" confirms the user
 // the way verifyUser does (input alike) and answers its answer, plus skipLockOnStart once on;
 // "off" asks nothing.
 async skipLock(action,input={}){
  const entry=this.context();
  if(action==="get")return {skipLockOnStart:entry.vault.mark("skip-lock")===true};
  if(action==="off"){entry.vault.setMark("skip-lock",false);return {skipLockOnStart:false};}
  if(action!=="on")throw Error("INVALID_SKIP_LOCK_ACTION");
  const answer=await this.verifyUser(input);
  if(answer?.verified!==true)return answer;
  if(entry!==this.active)throw Error("VAULT_SESSION_CHANGED");
  entry.vault.setMark("skip-lock",true);
  return {verified:true,method:answer.method,skipLockOnStart:true};
 }
 // Confirms the user without opening anything new (secret categories, #102). The method
 // follows how this vault opens: OS auth when it is available, otherwise the vault
 // password. A refusal is an answer ({verified:false,code}), not an error; only a
 // locked or changed session throws. One check runs at a time and it waits for another
 // vault action (sync, pairing) to finish, so OS prompts or a second store open never
 // overlap; a repeated call while one is running answers BUSY instead of prompting twice.
 // os, from main only: the window that asks and why, for the OS question.
 async verifyUser(input={},os={}){
  const entry=this.context();
  if(!entry.unlocked)throw Error("VAULT_LOCKED");
  if(this.verifying){if(input)input.password=undefined;return {verified:false,code:"BUSY"};}
  this.verifying=true;
  try{
   for(let i=0;this.busy&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,100));
   if(this.busy){if(input)input.password=undefined;return {verified:false,code:"BUSY"};}
   this.busy=true;
   try{return await this.verifyOnce(input,os);}finally{this.busy=false;}
  }finally{this.verifying=false;}
 }
 async verifyOnce(input,os){
  const entry=this.context(),generation=this.generation;
  if(!entry.unlocked)throw Error("VAULT_LOCKED");
  entry.controller.use(()=>{});
  const state=entry.vault.inspect(),osAvailable=!!await this.runtime().osAuth.availability();
  const method=input?.method??(osAvailable?"os":"password"),password=input?.password;
  if(input)input.password=undefined;
  const check=()=>{if(this.active!==entry||generation!==this.generation||!entry.unlocked)throw Error("VAULT_SESSION_CHANGED");entry.controller.use(()=>{});};
  const answer=code=>({verified:false,method,code,osAvailable,passwordAvailable:state.passwordAvailable});
  if(method==="os"&&!osAvailable)return answer("OS_AUTH_UNAVAILABLE");
  if(method==="password"&&!state.passwordAvailable)return answer("PASSWORD_UNAVAILABLE");
  if(method!=="os"&&method!=="password")throw Error("INVALID_AUTH_METHOD");
  if(method==="password"&&(typeof password!=="string"||!password.length||Buffer.byteLength(password,"utf8")>1024))return answer("PASSWORD_REJECTED");
  let ok;
  try{ok=await this.reauthenticator(entry,{method,password},check,os)();}
  catch(error){
   check();
   if(method==="os")return answer(/^OS_AUTH_(BUSY|CANCELLED|FAILED|UNAVAILABLE|WINDOW_REQUIRED)$/.test(error?.message)?error.message:"OS_AUTH_FAILED");
   return answer(error?.message==="PASSWORD_KDF_BUSY"?"BUSY":"PASSWORD_REJECTED");
  }
  check();
  // A secret-category unlock of photos (#114, photo/secretSession) follows this check closely.
  if(ok===true)entry.verifiedAt=Date.now();
  return ok===true?{verified:true,method}:answer(method==="os"?"OS_AUTH_CANCELLED":"PASSWORD_REJECTED");
 }
 async bootstrap(uid){
  if(this.signedOut.has(uid))throw Error("AUTH_REQUIRED");
  return require("./applicationBootstrap").bootstrap(this,uid);
 }
 rotation(action,input){return require("./rotationWorkspace").execute(this,action,input);}
 lostRecovery(action,input){return require("./lostRecoveryWorkspace").execute(this,action,input);}
 backup(action,input){return require("./backupWorkspace").execute(this,action,input);}
 reencryption(action,input){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context();if(!entry.applicationActive)throw Error("E2EE_APPLICATION_REQUIRED");
  return entry.controller.use(store=>{
   const meta=store.get("confirmed","$sync-state");if(!meta)throw Error("SYNC_REQUIRED");
   return require("./reencryption").execute(new (require("./replica").EncryptedReplica)(store,meta.scope,{initialize:false}),action,input);
  });
 }
 interceptApplication(topic,reqId,args){return require("./applicationRouting").intercept(this,topic,reqId,args);}
 // Task photos (#114): uploads, the copy folder, sweeps and the photo/* IPC answers.
 photoService(){return this.photos||(this.photos=new (require("./photoService").PhotoService)(this));}
 // The quick add's AI mode (#114.5): 설정 > AI, the API keys of this account, the requests and the QR.
 aiService(){return this.ai||(this.ai=new (require("../ai/aiService").AiService)(this));}
 // AI apps connected from outside (#117): 설정 > MCP, the pipe to the helper program and what they changed.
 agentService(){return this.agent||(this.agent=new (require("../agent/agentService").AgentService)(this,this.runtime().agent));}
 outboxReviews(request){return this.context().controller.use(store=>require("./outboxReview").outboxReviews(store,request));}
 outboxDetail(request){return this.context().controller.use(store=>require("./outboxReview").outboxDetail(store,request));}
 groupConflict(action,request){
  if(this.busy)throw Error("VAULT_BUSY");
  if(!["review","resolve"].includes(action))throw Error("INVALID_GROUP_ACTION");
  return this.context().controller.use(store=>{
   const meta=store.get("confirmed","$sync-state");if(!meta)throw Error("SYNC_REQUIRED");
   const replica=new (require("./replica").EncryptedReplica)(store,meta.scope,{initialize:false});
   return require("./groupConflict")[action](replica,request);
  });
 }
 resolveConflict(request){
  if(this.busy)throw Error("VAULT_BUSY");
  return this.context().controller.use(store=>{
   const meta=store.get("confirmed","$sync-state");
   if(!meta)throw Error("SYNC_REQUIRED");
   const {EncryptedReplica}=require("./replica");
   return require("./resolveConflict").resolveUnsignedConflict(new EncryptedReplica(store,meta.scope,{initialize:false}),request);
  });
 }
 async syncEncrypted(){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context(),generation=this.generation;
  entry.controller.use(store=>{if(store.get("recovery","$pending-rotation")?.phase==="COMMITTING")throw Error("ROTATION_RECONCILE_REQUIRED");});
  this.busy=true;
  try{
   // When this run started: its pull is later than that (photo purges wait for one, #114.6).
   entry.syncStartedAt=Date.now();
   entry.syncing=true;
   require("./applicationRouting").publishStatus(this,entry);
   if(!entry.sync){
    const result=await entry.controller.use(store=>require("./syncSession").openSyncSession({store,transport:this.transportFor(entry),signal:entry.abort.signal}));
    if(this.active!==entry||generation!==this.generation){result.close?.();throw Error("VAULT_SESSION_CHANGED");}
    if(result.phase!=="ACTIVE")return result;
    try{entry.controller.use(require("./applicationBootstrap").pinApplication);}
    catch(error){result.close?.();throw error;}
    entry.sync=result;
    require("./applicationBootstrap").selectApplication(this,entry);
   }
   const status=await entry.sync.engine.run();
   if(this.active!==entry||generation!==this.generation)throw Error("VAULT_SESSION_CHANGED");
   entry.connected=true;entry.lastSyncedAt=Date.now();entry.syncing=false;
   entry.controller.use(store=>store.put("recovery","$last-sync-authority",{epoch:entry.sync.epoch,
    keyGeneration:entry.sync.engine.history.current.keyGeneration,head:entry.sync.engine.history.current.head,cursor:status.cursor}));
   require("./reencryption").advance(entry.sync.replica);
   require("./applicationRouting").publish(this,entry);
   // Photo uploads go on and the daily photo sweep runs when due (#114); never fails a sync.
   try{this.photoService().synced(entry);}catch{}
   // The own device name (#77) goes out with the next sync, right after this one.
   if(require("./applicationRouting").ensureOwnName(this,entry))setTimeout(()=>void this.syncEncrypted().catch(()=>{}),0);
   return {phase:"ACTIVE",...status,...entry.sync.replica.status(),epoch:entry.sync.epoch};
  }catch(error){
   entry.connected=false;entry.syncing=false;
   if(this.active===entry&&entry.unlocked&&entry.applicationActive)require("./applicationRouting").publish(this,entry);
   throw error;
  }finally{
   this.busy=false;
   if(entry.syncing){entry.syncing=false;require("./applicationRouting").publishStatus(this,entry);}
  }
 }
 async reconcileConflict(request){
  if(this.busy)throw Error("VAULT_BUSY");
  if(typeof request?.expectedRevision!=="string"||!/^[a-f0-9]{64}$/.test(request.expectedRevision))throw Error("REVIEW_REVISION_REQUIRED");
  const entry=this.context(),generation=this.generation;
  entry.controller.use(store=>require("./outboxReview").outboxDetail(store,request));
  if(!entry.sync)throw Error("SYNC_REQUIRED");
  this.busy=true;
  try{
   const result=await entry.sync.engine.reconcile(request.id);
   if(this.active!==entry||generation!==this.generation)throw Error("VAULT_SESSION_CHANGED");
   return result;
  }finally{this.busy=false;}
 }
 registrationEndpoint(){
  const raw=this.runtime().endpoint||require("../modules/util").getServerFinalEndpoint().replace(/\/v[0-9]+\/?$/,"");
  const url=new URL(raw);
  if(url.username||url.password||url.search||url.hash)throw Error("INVALID_SERVER_ENDPOINT");
  return url.href;
 }
 async registerIdentity(){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context();entry.controller.use(()=>{});this.busy=true;
  try{
   const transport=this.transportFor(entry);
   return await entry.controller.use(store=>require("./ownerRegistration").registerOwner({store,transport,signal:entry.abort.signal}));
  }finally{this.busy=false;}
 }
 // Logs out every other device of this account; this session stays.
 async revokeOtherSessions(){
  const entry=this.context();this.transportFor(entry);
  if(!entry.tokenSession)throw Error("AUTH_REQUIRED");
  return require("./accountSessions").revokeOtherSessions({endpoint:this.registrationEndpoint(),tokens:entry.tokenSession,
   fetch:this.runtime().fetch||globalThis.fetch,signal:entry.abort.signal});
 }
 // Deletes the account (#92). The user is confirmed first, the way verifyUser does it
 // (input: {method:"os"} or {method:"password",password}); then the server deletes the
 // account and every device's data, and this device forgets the account: its vault, its
 // local account row and tokens, and its old local database. A refusal or a server error
 // is an answer ({deleted:false,code}); 503 is retried once (the server call is idempotent).
 async deleteAccount(input={}){
  const entry=this.context(),uid=entry.uid;
  if(this.deleting){if(input)input.password=undefined;return {deleted:false,code:"BUSY"};}
  const check=await this.verifyUser(input);
  if(!check.verified)return {deleted:false,code:check.code,method:check.method,osAvailable:check.osAvailable,passwordAvailable:check.passwordAvailable};
  if(this.active!==entry||entry.uid!==this.runtime().getAccount())throw Error("VAULT_SESSION_CHANGED");
  this.transportFor(entry);
  if(!entry.tokenSession)throw Error("AUTH_REQUIRED");
  this.deleting=uid;
  try{
   for(let attempt=0;;attempt++){
    try{
     await require("./accountSessions").deleteAccount({endpoint:this.registrationEndpoint(),tokens:entry.tokenSession,
      fetch:this.runtime().fetch||globalThis.fetch});
     break;
    }catch(error){
     const code=["UNAUTHORIZED","AUTH_REQUIRED","ACCOUNT_DELETE_FORBIDDEN"].includes(error?.message)?error.message:"ACCOUNT_DELETE_UNAVAILABLE";
     if(code==="ACCOUNT_DELETE_UNAVAILABLE"&&attempt<1){await new Promise(resolve=>setTimeout(resolve,this.runtime().retryDelay??1500));continue;}
     return {deleted:false,code};
    }
   }
   this.deletedAccount=uid;
   await this.forgetAccount(uid);
   return {deleted:true};
  }finally{this.deleting=null;}
 }
 // Another device deleted the account (#92): a token renewal answered ACCOUNT_DELETED.
 // This device forgets the account and tells the window, which goes to the login screen.
 async accountDeletedElsewhere(uid){
  // Once per account: several requests can see the same answer.
  if(this.deleting===uid||this.deletedAccount===uid)return;
  this.deletedAccount=uid;
  await this.forgetAccount(uid);
  this.group?.ipcService?.sender("auth/accountDeleted",null,true,{uid});
 }
 // Removes what this device keeps for a deleted account; other accounts stay untouched.
 // Each step is best effort: the account is already gone on the server.
 async forgetAccount(uid){
  if(typeof uid!=="string"||!uid)return;
  this.signedOut.add(uid);
  if(this.active?.uid===uid)try{this.leaveAccount();}catch{}
  if(this.leftAccount===uid)this.leftAccount=null;
  try{this.vaultFor(uid).destroy();}catch{}
  const databases=this.group?.databaseService;
  try{const root=await databases.getRootDatabaseContext();await root.run("DELETE FROM users WHERE uid = ?;",[uid]);}catch{}
  try{await databases.removeUserDatabases(uid);}catch{}
 }
 async activateEmpty(){
  if(this.busy)throw Error("VAULT_BUSY");
  const entry=this.context();entry.controller.use(()=>{});this.busy=true;
  try{
   const transport=this.transportFor(entry);
   return await entry.controller.use(store=>require("./newAccountActivation").activateEmpty({store,transport,signal:entry.abort.signal}));
  }finally{this.busy=false;}
 }
 transportFor(entry){
   const signal=entry.abort.signal;
   if(this.runtime().transport)return this.runtime().transport;
   const endpoint=this.registrationEndpoint();
   if(!entry.tokenSession||entry.tokenSignal!==signal){
    const active=()=>{if(entry!==this.active||entry.uid!==this.runtime().getAccount()||signal.aborted)throw Error("AUTH_REQUIRED");};
    entry.tokenSignal=signal;
    entry.tokenSession=require("./tokenSession").createTokenSession({
     database:()=>this.group.databaseService.getRootDatabaseContext(),uid:entry.uid,endpoint,
     send:this.runtime().fetch||globalThis.fetch,signal,active,
     notify:tokens=>this.group.ipcService.sender("auth/tokenUpdated",null,true,tokens),
     deleted:()=>{const uid=entry.uid;setTimeout(()=>void this.accountDeletedElsewhere(uid).catch(()=>{}),0);}
    });
   }
   return require("./transport").createTransport({endpoint,token:entry.tokenSession.current,
    renewToken:entry.tokenSession.renew,fetch:this.runtime().fetch||globalThis.fetch});
 }
 async pairing(action,input={}){
  if(this.busy)throw Error("VAULT_BUSY");
  if(!["request","requestQR","preview","previewQR","approve","accept"].includes(action)||!input||typeof input!=="object")throw Error("INVALID_PAIR_ACTION");
  const entry=this.context(),generation=this.generation,store=entry.controller.use(value=>value),signal=entry.abort.signal;
  const check=()=>{if(this.active!==entry||generation!==this.generation||signal.aborted)throw Error("VAULT_SESSION_CHANGED");entry.controller.use(()=>{});};
  const base=this.transportFor(entry),transport={membership:after=>{check();return base.membership(after,signal);},approve:record=>{check();return base.approve(record,signal);}};
  const dialog=this.runtime().dialog||require("electron").dialog,fs=require("node:fs"),pair=require("./filePairing");
  const read=async(extension,limit)=>{
   const result=await dialog.showOpenDialog(this.runtime().getWindow(),{properties:["openFile"],filters:[{name:"Thread pairing",extensions:[extension]}]});check();
   if(result.canceled)return null;
   const fd=fs.openSync(result.filePaths[0],"r");
   try{
    const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>limit)throw Error("PAIR_FILE_LIMIT");
    const bytes=Buffer.alloc(limit+1);let length=0,n;
    while(length<bytes.length&&(n=fs.readSync(fd,bytes,length,bytes.length-length,null))>0)length+=n;
    if(length>limit)throw Error("PAIR_FILE_LIMIT");return bytes.subarray(0,length);
   }finally{fs.closeSync(fd);}
  };
  const save=async(bytes,extension)=>{
   check();const result=await dialog.showSaveDialog(this.runtime().getWindow(),{defaultPath:"Thread."+extension,filters:[{name:"Thread pairing",extensions:[extension]}]});check();
   if(result.canceled)return false;
   const fd=fs.openSync(result.filePath,"wx",0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}return true;
  };
  this.busy=true;
  try{
   if(action==="request"||action==="requestQR"){
    const value=await pair.createRecipientRequest({store,transport,fingerprint:input.fingerprint});check();
    if(action==="requestQR"){
     const codec=require("./pairing"),record=await codec.fromRequestFile(await pair.requestFile(store));check();
     return {...value,qr:codec.toQR(record)};
    }
    return {...value,saved:await save(await pair.requestFile(store),"thread-pair-request")};
   }
   if(action==="preview"){
    const bytes=await read("thread-pair-request",2048);if(!bytes)return null;
    const value=await pair.previewRequest(store,bytes);check();return value;
   }
   if(action==="previewQR"){
    const codec=require("./pairing"),record=await codec.fromQR(input.qr);check();
    const value=await pair.previewRequest(store,codec.toRequestFile(record));check();return value;
   }
   if(action==="approve"){
    const reauthenticate=this.reauthenticator(entry,input,check);
    const bytes=await pair.approveRequest({store,transport,requestId:input.requestId,fingerprint:input.fingerprint,reauthenticate});check();
    return {approved:true,saved:await save(bytes,"thread-key-transfer")};
   }
   const bytes=await read("thread-key-transfer",512*1024);if(!bytes)return null;
   const value=await pair.acceptFile({store,transport,bytes});check();return value;
  }finally{input.password=undefined;this.busy=false;}
 }
 reauthenticator(entry,input,check,os={}){
  return async()=>{
   check();let ok=false;
   if(input.method==="os")ok=await this.runtime().osAuth.verify(os.window??this.runtime().getWindow(),os.reason);
   else if(input.method==="password"){const temporary=await entry.vault.openWithPassword(input.password);temporary.close();ok=true;}
   else throw Error("INVALID_AUTH_METHOD");
   check();return ok;
  };
 }
 // Device connection through the server relay. The existing device runs owner*, the new device recipient*.
 async relay(action,input={}){
  const actions=["ownerStart","ownerPoll","ownerApprove","recipientPoll","recipientConfirm","recipientReject","cancel"];
  if(!actions.includes(action)||!input||typeof input!=="object")throw Error("INVALID_PAIR_ACTION");
  // Polling only talks to the relay, so it must not fail while a background sync holds the
  // vault. Approval changes membership: it waits for the sync to finish instead.
  const approving=action==="ownerApprove";
  if(approving)for(let i=0;this.busy&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,100));
  if(approving&&this.busy)throw Error("VAULT_BUSY");
  const entry=this.context(),generation=this.generation,store=entry.controller.use(value=>value),signal=entry.abort.signal;
  if(entry.relayBusy)throw Error("VAULT_BUSY");
  const check=()=>{if(this.active!==entry||generation!==this.generation||signal.aborted)throw Error("VAULT_SESSION_CHANGED");entry.controller.use(()=>{});};
  const base=this.transportFor(entry),transport={};
  for(const name of ["membership","approve","pairingSession","pairingCreate","pairingRequest","pairingReveal","pairingTransfer","pairingCancel"])
   transport[name]=name==="pairingSession"?()=>{check();return base.pairingSession(signal);}:value=>{check();return base[name](value,signal);};
  const {OwnerRelay,RecipientRelay}=require("./relayPairing");
  entry.relayBusy=true;if(approving)this.busy=true;
  try{
   if(action==="ownerStart"){await entry.relay?.cancel?.();entry.relay=new OwnerRelay({store,transport});return await entry.relay.start();}
   if(action==="recipientPoll"){
    if(!(entry.relay instanceof RecipientRelay))entry.relay=new RecipientRelay({store,transport});
    return await entry.relay.poll();
   }
   const relay=entry.relay;if(!relay)throw Error("PAIRING_NOT_READY");
   if(action==="cancel"){entry.relay=null;return await relay.cancel();}
   if(action.startsWith("owner")!==(relay instanceof OwnerRelay))throw Error("PAIRING_NOT_READY");
   if(action==="ownerPoll")return await relay.poll();
   if(action==="ownerApprove")return await relay.approve(this.reauthenticator(entry,input,check));
   if(action==="recipientConfirm")return relay.confirm();
   return await relay.reject();
  }finally{input.password=undefined;entry.relayBusy=false;if(approving)this.busy=false;}
 }
 async prepareIdentity(){
  if(this.busy)throw Error("VAULT_BUSY");this.busy=true;
  try{return await this.context().controller.use(store=>require("./ownerIdentity").prepareOwner(store));}
  finally{this.busy=false;}
 }
 identityStatus(){return this.context().controller.use(store=>require("./ownerIdentity").ownerStatus(store));}
 recoveryCode(){return this.context().controller.use(store=>require("./ownerIdentity").recoveryMaterial(store).code);}
 recoveryCodePreview(){
  const code=this.recoveryCode();
  return code.slice(0,13)+code.slice(13).replace(/[0-9A-F]/g,"*");
 }
 copyRecoveryCode(){
  const code=this.recoveryCode(),clipboard=this.runtime().clipboard||require("electron").clipboard;
  clipboard.writeText(code);
  clearTimeout(this.recoveryClipboardTimer);
  this.recoveryClipboardTimer=setTimeout(()=>{if(clipboard.readText()===code)clipboard.clear();this.recoveryClipboardTimer=null;},30000);
  this.recoveryClipboardTimer.unref?.();
  return true;
 }
 async exportRecovery(){
  const entry=this.context(),generation=this.generation;
  const material=entry.controller.use(store=>require("./ownerIdentity").recoveryMaterial(store));
  const dialog=this.runtime().dialog||require("electron").dialog,fs=require("node:fs");
  const result=await dialog.showSaveDialog(this.runtime().getWindow(),{title:"암호화 복구 파일 저장",defaultPath:"thread_recovery.trec",filters:[{name:"Thread recovery",extensions:["trec"]}]});
  if(result.canceled)return false;
  entry.controller.use(()=>{});
  if(this.active!==entry||generation!==this.generation)throw Error("VAULT_SESSION_CHANGED");
  const fd=fs.openSync(result.filePath,"wx",0o600);
  try{fs.writeFileSync(fd,material.bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return true;
 }
 async confirmRecovery(code){
  const entry=this.context(),generation=this.generation;entry.controller.use(()=>{});
  const dialog=this.runtime().dialog||require("electron").dialog,fs=require("node:fs");
  const result=await dialog.showOpenDialog(this.runtime().getWindow(),{title:"저장한 복구 파일 다시 열기",properties:["openFile"],filters:[{name:"Thread recovery",extensions:["trec"]}]});
  if(result.canceled)return false;
  if(this.active!==entry||generation!==this.generation)throw Error("VAULT_SESSION_CHANGED");
  require("./recoveryFile").requireTrec(result.filePaths[0]);
  const fd=fs.openSync(result.filePaths[0],"r");let bytes;
  try{
   const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>1024*1024)throw Error("INVALID_RECOVERY_FILE");
   const buffer=Buffer.alloc(1024*1024+1);let length=0,read;
   while(length<buffer.length&&(read=fs.readSync(fd,buffer,length,buffer.length-length,null))>0)length+=read;
   if(length>1024*1024)throw Error("INVALID_RECOVERY_FILE");bytes=buffer.subarray(0,length);
  }finally{fs.closeSync(fd);}
  return entry.controller.use(store=>require("./ownerIdentity").confirmOwnerRecovery(store,code,bytes));
 }
}
module.exports={VaultWorkspaceService};
