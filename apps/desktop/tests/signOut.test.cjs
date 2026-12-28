// Signing out locks the vault in main (#117.5): at once, whatever the server or the local database
// does, and main keeps no current account until the next sign-in. Runs the real IPC handlers
// (ipc.config.js) on the real workspace service, with a synthetic vault, server and user table.
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{EventEmitter}=require("node:events"),Module=require("node:module");
// Synthetic endpoint, never contacted: fetch and Request.post are replaced below.
process.env.REACT_APP_APP_SERVER_ENDPOINT="https://api.fixture.invalid";
const load=Module._load;
Module._load=function(request,...rest){return request==="electron"?{app:{getPath:()=>os.tmpdir()},BrowserWindow:class{},powerMonitor:null,shell:{}}:load.call(this,request,...rest);};
const configure=require("../public/electron/configures/ipc.config");
Module._load=load;
const Request=require("../public/electron/core/request");
const {VaultWorkspaceService}=require("../public/electron/e2ee/workspaceService");
const {vaultIpcReply}=require("../public/electron/e2ee/vaultIpcReply");
const UserService=require("../public/electron/service/user.service");
const {RemindersService}=require("../public/electron/service/reminders.service");
const PASSWORD="synthetic sign-out password",UID="fixture";
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

// Main as it runs: handlers, services and one window. Until the first bootstrap there is no account.
function main(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-signout-")),window=new EventEmitter(),power=new EventEmitter();
 window.webContents=new EventEmitter();window.webContents.send=()=>{};power.getSystemIdleTime=()=>0;
 for(const name of ["setResizable","setFullScreenable","setFullScreen","setSize"])window[name]=()=>{};
 const users=new Map([[UID,{uid:UID,auth_id:"login",auth_encrypted_pw:"pw",access_token:"access-1",refresh_token:"refresh-1"}]]);
 const state={users,sent:[],status:[],requests:[],prompts:0,dbError:null,respond:async()=>new Response(null,{status:204})};
 const root={
  all:async(sql,args)=>{
   if(state.dbError)throw state.dbError;
   const key=/auth_id = \?/.test(sql)?"auth_id":"uid",value=Array.isArray(args)?args[0]:args;
   return [...users.values()].filter(row=>row[key]===value).map(row=>({...row}));
  },
  run:async(sql,...args)=>{
   if(state.dbError)throw state.dbError;
   const values=args.flat(),row=users.get(values.at(-1));
   if(/^DELETE/.test(sql))users.delete(values[0]);
   else if(/access_token = NULL/.test(sql))Object.assign(row,{access_token:null,refresh_token:null});
   else if(/SET access_token = \?/.test(sql))Object.assign(row,{access_token:values[0],refresh_token:values[1]});
  },
  db:{get:(_sql,[uid],cb)=>cb(null,users.get(uid)&&{...users.get(uid)}),run:(_sql,_args,cb)=>cb.call({changes:1},null)},
 };
 const fetch=async(url,init)=>{state.requests.push({path:new URL(url).pathname,refresh:init.headers["X-Refresh-Token"]});return state.respond(url,init);};
 t.mock.method(globalThis,"fetch",fetch);
 const userService=new UserService(),reminders=new RemindersService({settings:()=>({enabled:true,due:true,before:false,minutes:10}),electron:()=>({})});
 const deps={enabled:true,baseDirectory:dir,environment:"development",endpoint:"https://api.fixture.invalid/",retryDelay:0,fetch,
  getAccount:()=>userService.getCurrent(),getWindow:()=>window,powerMonitor:power,photoSettings:()=>({photoCopy:false}),
  protector:{protect:key=>Buffer.from(key),unprotect:bytes=>Buffer.from(bytes)},
  osAuth:{availability:async()=>true,verify:async()=>{state.prompts++;return true;}},notify:data=>state.status.push(data),
  signedIn:async uid=>!!users.get(uid)?.refresh_token};
 const service=new VaultWorkspaceService(deps),ipcService={sender:(...args)=>state.sent.push(args)};
 const databaseService={getRootDatabaseContext:async()=>root,removeUserDatabases:async()=>{}};
 const group={userService,remindersService:reminders,databaseService,ipcService,vaultWorkspaceService:service};
 userService.inject(group);service.inject(group);
 const handlers={},s={...group,register:(topic,handler)=>{handlers[topic]=handler;},sender:ipcService.sender,
  windowService:{mainWindow:window,leaveWorkspaceWindow:()=>{},showFirstScreen:()=>{}},releaseAlertService:{check:async()=>{}}};
 configure(s);
 let id=0;
 // One request of the window; resolves with its answer ({success,data}), if it gave one.
 const request=async(topic,...args)=>{
  const reqId="r"+ ++id;let direct=null;
  // register() (ipc.service.js) logs a handler's error; the answer was sent before it.
  try{await handlers[topic]({sender:{send:(_topic,_id,reply)=>{direct=reply;}}},reqId,...args);}catch{}
  const sent=state.sent.find(event=>event[0]===topic&&event[1]===reqId);
  return direct||(sent?{success:sent[2],data:sent[3]}:null);
 };
 t.after(()=>{service.reset();clearTimeout(reminders.timer);fs.rmSync(dir,{recursive:true,force:true});});
 return {dir,deps,service,userService,reminders,state,handlers,request,s};
}
const answer=(f,topic)=>f.state.sent.filter(event=>event[0]===topic).at(-1);
// Signs in the way the login screen does: the tokens, then the gate's first question.
const signIn=async f=>{assert.equal((await f.request("auth/registerAuthInfoSync",UID,"access-2","refresh-2")).success,true);return f.request("vault/bootstrap",UID);};

// The same with this account's E2EE workspace open and an in-memory v3 server.
async function opened(t){
 const f=main(t),s=f.service,p=require("../public/electron/e2ee/protocol"),owner=require("../public/electron/e2ee/ownerIdentity"),{createHash}=require("node:crypto");
 f.userService.setCurrent(UID);
 await s.create(PASSWORD);await s.unlock("os");
 await s.context().controller.use(async store=>{await owner.prepareOwner(store);const kit=owner.recoveryMaterial(store);await owner.confirmOwnerRecovery(store,kit.code,kit.bytes);});
 const saved=s.context().controller.use(store=>store.get("recovery","$owner-identity")),vaultId=s.context().controller.use(store=>store.scope().vaultId),accepted=[];
 f.deps.transport={
  accountStatus:async()=>({vaultId,accountMode:"e2ee",vaultMode:"active",epoch:"1",revision:0,keyGeneration:1,head:saved.fingerprint}),
  membership:async()=>({genesis:p.encode(saved.genesis).toString("base64"),head:{vaultId,revision:0,digest:saved.fingerprint},records:[],next:0,more:false}),
  snapshot:async()=>({id:"00000000-0000-0000-0000-000000000001",epoch:"1",seq:"0",membershipHead:saved.fingerprint,count:0,digest:createHash("sha256").digest("hex")}),
  snapshotPage:async()=>({objects:[],next:"",more:false}),
  pull:async proof=>{const target=proof.body.parameters.until==="0"?String(accepted.length):proof.body.parameters.until;return {changes:accepted.slice(Number(proof.body.parameters.after),Number(target)),next:target,until:target,more:false};},
  push:async record=>{const result={seq:String(accepted.length+1),versions:Object.fromEntries(record.body.operations.map(op=>[op.objectId,String(BigInt(op.baseVersion)+1n)]))};accepted.push({record:p.encode(record).toString("base64"),result});return result;}
 };
 assert.deepEqual(await f.request("vault/bootstrap",UID),{success:true,data:{mode:"E2EE"}});
 const runs=[],sync=s.syncEncrypted.bind(s);
 s.syncEncrypted=()=>{const run=sync();runs.push(run);return run;};
 const settle=async()=>{for(let seen=-1;seen!==runs.length;){seen=runs.length;await Promise.allSettled(runs);await wait(60);}};
 await settle();
 const add=(tid,title,extra={})=>s.interceptApplication("task/addTask",tid,[{tid,title,...extra}]);
 const titles=()=>s.context().controller.use(store=>{
  const {EncryptedReplica}=require("../public/electron/e2ee/replica"),{ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
  return new ApplicationAdapter(new EncryptedReplica(store,store.get("confirmed","$sync-state").scope,{initialize:false})).lists().tasks.map(task=>task.title).sort();
 });
 const pending=()=>s.context().controller.use(store=>store.entries("outbox").length);
 return {...f,accepted,settle,add,titles,pending};
}
// Nothing of the account is left open in main.
function assertGone(f,entry){
 assert.equal(f.userService.getCurrent(),null,"no current account");
 assert.equal(f.service.active,null,"no workspace");
 assert.equal(entry.unlocked,false);
 assert.throws(()=>entry.controller.use(()=>{}),/VAULT_(LOCKED|SESSION_CLOSED)/);
 assert.equal(entry.abort.signal.aborted,true,"its requests are stopped");
 assert.equal(entry.poller,null);assert.equal(entry.sync,null);
 assert.equal(f.reminders.locked,true);assert.equal(f.reminders.lists,null);
}

test("signing out locks before anything else: a server that never answers changes nothing about it",{timeout:20000},async t=>{
 const f=await opened(t),entry=f.service.active,held=deferred();
 f.state.respond=()=>held.promise;
 f.state.sent.length=0;f.state.status.length=0;
 const running=f.handlers["auth/deleteAuthInfo"]({sender:{}},"out",UID);
 assertGone(f,entry); // in the same turn, before the first await
 while(!f.state.requests.length)await wait(5);
 assert.deepEqual(f.state.requests,[{path:"/v1/auth/logout",refresh:"refresh-1"}]);
 // The window has its answer already, with the tokens gone from this PC.
 assert.deepEqual(answer(f,"auth/deleteAuthInfo").slice(1,3),["out",true]);
 assert.equal(f.state.users.get(UID).refresh_token,null);
 held.resolve(new Response(null,{status:204}));await running;
 assert.equal(f.state.sent.filter(event=>event[0]==="auth/deleteAuthInfo").length,1);
 // The window hears a lock marked as a sign-out, and no emptied lists or "locked" sync warning.
 assert.deepEqual(f.state.status.map(({uid,phase,signedOut})=>({uid,phase,signedOut})),[{uid:UID,phase:"LOCKED",signedOut:true}]);
 assert.deepEqual(f.state.sent.filter(event=>/^sync-v2\//.test(event[0])),[]);
});

test("offline: signing out still locks, forgets the tokens and answers",{timeout:20000},async t=>{
 const f=await opened(t),entry=f.service.active;
 f.state.respond=async()=>{throw Error("OFFLINE");};
 assert.deepEqual(await f.request("auth/deleteAuthInfo",UID),{success:true,data:undefined});
 assertGone(f,entry);assert.equal(f.state.users.get(UID).refresh_token,null);
});

test("the old window's question after signing out does not bring the account back",{timeout:20000},async t=>{
 const f=await opened(t);
 await f.request("auth/deleteAuthInfo",UID);
 for(let i=0;i<2;i++)assert.deepEqual(await f.request("vault/bootstrap",UID),{success:false,data:{code:"AUTH_REQUIRED"}});
 for(const topic of ["vault/getStatus","vault/unlock"])assert.equal((await f.request(topic,"os")).success,false);
 assert.equal(f.userService.getCurrent(),null);assert.equal(f.service.active,null);
 assert.equal(f.state.prompts,1,"only the unlock before signing out");
});

for(const [name,method,password] of [["Windows Hello","os",undefined],["the vault password","password",PASSWORD]])
 test(`signing in again without a restart asks once more and opens with ${name}; unsent edits are still there`,{timeout:30000},async t=>{
  const f=await opened(t),push=f.deps.transport.push;
  await f.add("sent","Sent before");await f.settle();
  // An edit the server never got.
  f.deps.transport.push=async()=>{throw Error("OFFLINE");};
  await f.add("unsent","Not sent yet");await f.settle();
  assert.equal(f.pending(),1);
  const received=f.accepted.length;
  await f.request("auth/deleteAuthInfo",UID);
  f.deps.transport.push=push;f.state.prompts=0;
  assert.deepEqual(await signIn(f),{success:true,data:{mode:"LOCKED"}});
  assert.equal(f.service.active.unlocked,false);assert.equal(f.state.prompts,0);
  const status=(await f.request("vault/getStatus")).data;
  assert.deepEqual([status.phase,status.osAvailable,status.passwordAvailable],["LOCKED",true,true]);
  if(password)assert.equal((await f.request("vault/unlock","password","wrong password")).success,false);
  assert.equal((await f.request("vault/unlock",method,password)).data.phase,"UNLOCKED");
  assert.equal(f.state.prompts,password?0:1);
  assert.equal(f.pending(),1);assert.deepEqual(f.titles(),["Not sent yet","Sent before"]);
  assert.deepEqual(await f.request("vault/bootstrap",UID),{success:true,data:{mode:"E2EE"}});
  await f.service.syncEncrypted();await f.settle();
  assert.equal(f.pending(),0);assert.equal(f.accepted.length,received+1);
 });

test("edits still waiting for a running sync are kept, not dropped, when signing out",{timeout:30000},async t=>{
 const f=await opened(t),held=deferred(),push=f.deps.transport.push;
 f.deps.transport.push=async()=>{await held.promise;throw Error("SYNC_CANCELLED");};
 await f.add("a","First");
 assert.equal(f.service.busy,true);
 // One on the task being sent, one on its own.
 const waiting=[f.service.interceptApplication("task/updateTaskTitle","rename",["a","Renamed"]),f.add("b","Second")];await wait(60);
 assert.equal(answer(f,"task/addTask")[1],"a");
 await f.request("auth/deleteAuthInfo",UID);
 assert.deepEqual(await Promise.all(waiting),[true,true]);
 assert.deepEqual(answer(f,"task/updateTaskTitle").slice(1,3),["rename",true]);
 assert.deepEqual(answer(f,"task/addTask").slice(1,3),["b",true]);
 held.resolve();await f.settle();
 f.deps.transport.push=push;
 await signIn(f);await f.request("vault/unlock","os");
 assert.deepEqual(f.titles(),["Renamed","Second"]);
 await f.request("vault/bootstrap",UID);await f.service.syncEncrypted();await f.settle();
 assert.equal(f.pending(),0);assert.deepEqual(f.titles(),["Renamed","Second"]);
});

test("a photo deleted while a sync runs, then a sign-out: the answer is a success and its server copies are still freed",{timeout:30000},async t=>{
 const f=await opened(t),s=f.service,held=deferred(),push=f.deps.transport.push,hex=n=>n.toString(16).padStart(32,"0");
 const photo={id:hex(1),full:hex(2),preview:hex(3),key:Buffer.alloc(32,1).toString("base64url"),mime:"image/png",width:10,height:10,size:100,name:"p.png",added_at:Date.now()};
 await f.add("a","A");await f.settle();
 await require("../public/electron/e2ee/applicationRouting").mutateInternal(s,s.active,"task/addTaskPhotos",["a",[photo]]);await f.settle();
 f.deps.transport.push=async()=>{await held.promise;throw Error("SYNC_CANCELLED");};
 await f.add("b","B");assert.equal(s.busy,true);
 const removing=s.photoService().request("remove",["a",photo.id]);await wait(20);
 await f.request("auth/deleteAuthInfo",UID);
 assert.deepEqual(await removing,{success:true,data:true});
 held.resolve();await f.settle();f.deps.transport.push=push;
 await signIn(f);await f.request("vault/unlock","os");
 const store=s.photoService().storeFor(s.active);
 assert.deepEqual(store.unreferenced().map(rec=>[rec.blobId,rec.purge]).sort(),[[photo.full,true],[photo.preview,true]]);
});

test("what the window kept unlocked ends as in any lock: photos, the AI request, the reminders",{timeout:20000},async t=>{
 const f=await opened(t),s=f.service,entry=s.active;
 await f.add("due","Private title",{due_date:new Date(Date.now()+7200000).setMinutes(30)});await f.settle();
 assert.equal(f.reminders.locked,false);assert.ok(f.reminders.plan.some(item=>item.title==="Private title"));
 const photos=s.photoService(),st=photos.state(entry);st.secret=true;st.removed.set("x",{});
 const run={id:"q",controller:new AbortController()};s.aiService().running=run;
 entry.abort.signal.addEventListener("abort",()=>run.controller.abort(),{once:true}); // as aiService.extract does
 await f.request("auth/deleteAuthInfo",UID);
 assert.equal(st.secret,false);assert.equal(st.removed.size,0);assert.equal(st.timer,null);assert.equal(st.copyTimer,null);
 assert.throws(()=>photos.current(),/VAULT_LOCKED/);
 assert.equal(run.controller.signal.aborted,true);
 assert.equal(s.aiService().view().locked,true);assert.throws(()=>s.aiService().current(),/VAULT_LOCKED/);
 // No account is left to unlock for.
 assert.deepEqual(f.reminders.plan,[]);assert.equal(f.reminders.timer,null);
});

test("the tokens cannot be removed: the vault is locked all the same and the window is sent to the lock screen",{timeout:20000},async t=>{
 const f=await opened(t),entry=f.service.active;
 f.state.dbError=Error("SQLITE_IOERR");f.state.status.length=0;
 assert.equal((await f.request("auth/deleteAuthInfo",UID)).success,false);
 assertGone(f,entry);
 // Still signed in: the second event is a plain lock, so the gate asks again and gets the lock screen.
 assert.deepEqual(f.state.status.map(event=>!!event.signedOut),[true,false]);
 assert.equal(f.state.status[1].phase,"LOCKED");
 f.state.dbError=null;
 assert.deepEqual(await f.request("vault/bootstrap",UID),{success:true,data:{mode:"LOCKED"}});
 // Signing out can be tried again from there.
 assert.equal((await f.request("auth/deleteAuthInfo",UID)).success,true);
 assert.equal(f.userService.getCurrent(),null);assert.equal(f.state.users.get(UID).refresh_token,null);
});

test("the login screen without a sign-out (an expired session) locks too; the account may still ask again",{timeout:20000},async t=>{
 const f=await opened(t),entry=f.service.active;
 assert.equal((await f.request("system/setAsLoginWindow")).success,true);
 assertGone(f,entry);
 assert.equal(f.state.users.get(UID).refresh_token,"refresh-1","only signing out forgets the tokens");
 assert.deepEqual(await f.request("vault/bootstrap",UID),{success:true,data:{mode:"LOCKED"}});
});

// The next start of the app on this PC: the same vault folder and user table, no account yet.
function restart(f){f.service.reset();f.userService.setCurrent(null);const next=new VaultWorkspaceService(f.deps);next.inject(f.s);f.s.vaultWorkspaceService=next;return next;}
for(const [name,leave] of [["an expired session",[]],["signing out",[["auth/deleteAuthInfo",UID]]]])
 test("지금 잠그기 on the login screen after "+name+" still keeps the next start locked (#111)",{timeout:20000},async t=>{
  const f=await opened(t);
  assert.equal((await f.request("vault/skipLock","on",{method:"os"})).data.skipLockOnStart,true);
  for(const [topic,...args] of [...leave,["system/setAsLoginWindow"]])await f.request(topic,...args);
  // The tray item, once or more; no account comes back into main by it.
  for(let i=0;i<2;i++)f.service.lock();
  assert.equal(f.userService.getCurrent(),null);assert.equal(f.service.active,null);
  const next=restart(f);
  if(leave.length)f.state.users.get(UID).refresh_token="refresh-2";
  try{
   assert.deepEqual(await next.bootstrap(UID),{mode:"LOCKED"});assert.equal(next.active.unlocked,false);
   // Unlocking ends it, as after any lock by hand.
   await next.unlock("os");assert.equal(next.vaultFor(UID).mark("locked-by-user"),false);
  }finally{next.reset();}
 });

test("지금 잠그기 after deleting the account leaves nothing of it on this PC",{timeout:20000},async t=>{
 const f=main(t),s=f.service;
 f.userService.setCurrent(UID);await s.create({method:"os"});await s.unlock("os");
 assert.equal((await f.request("vault/deleteAccount",{method:"os"})).data.deleted,true);
 await f.request("system/setAsLoginWindow");
 assert.throws(()=>s.lock(),/AUTH_REQUIRED/);
 assert.equal(s.vaultFor(UID).inspect().phase,"ABSENT");
 assert.deepEqual(fs.readdirSync(f.dir,{recursive:true}).filter(name=>/locked-by-user/.test(name)),[]);
});

test("the login screen at start changes nothing: the first sign-in keeps its open at start",{timeout:20000},async t=>{
 const f=main(t);
 assert.equal((await f.request("system/setAsLoginWindow")).success,true);
 assert.equal(f.service.startOpen,true);assert.equal(f.userService.getCurrent(),null);
 assert.deepEqual(f.state.status,[]);
 await f.request("auth/deleteAuthInfo",UID);
 assert.equal(f.service.startOpen,false,"signing out ends it (#111)");
});

test("a local sign-in (server unreachable) after signing out opens the account again",{timeout:20000},async t=>{
 const f=await opened(t);
 await f.request("auth/deleteAuthInfo",UID);
 t.mock.method(Request,"post",async()=>{throw Error("OFFLINE");});
 let reply=await f.request("auth/login",{authId:"login",encryptedPassword:"wrong",hashedPassword:"h"});
 assert.equal(reply.data.canLoginWithLocal,false);
 assert.equal((await f.request("vault/bootstrap",UID)).success,false);
 reply=await f.request("auth/login",{authId:"login",encryptedPassword:"pw",hashedPassword:"h"});
 assert.equal(reply.data.localUser.uid,UID);
 assert.deepEqual(await f.request("vault/bootstrap",UID),{success:true,data:{mode:"LOCKED"}});
 assert.equal((await f.request("vault/unlock","os")).data.phase,"UNLOCKED");
});

test("deleting the account leaves main without it too, and the window still gets the answer",{timeout:20000},async t=>{
 const f=main(t),s=f.service;
 f.userService.setCurrent(UID);await s.create({method:"os"});await s.unlock("os");
 const entry=s.active;f.state.status.length=0;
 assert.deepEqual(await f.request("vault/deleteAccount",{method:"os"}),{success:true,data:{deleted:true}});
 assert.equal(f.userService.getCurrent(),null);assert.equal(s.active,null);assert.equal(entry.unlocked,false);
 assert.equal(f.state.status.at(-1).signedOut,true);
 assert.deepEqual(await f.request("vault/bootstrap",UID),{success:false,data:{code:"AUTH_REQUIRED"}});
 assert.equal(f.userService.getCurrent(),null);
 // A failed deletion, or any other answer after the account changed, is still refused.
 f.userService.setCurrent("a");
 const reply=await vaultIpcReply(f.s,"vault/deleteAccount",async()=>{f.userService.setCurrent("b");return {deleted:false,code:"BUSY"};},[]);
 assert.equal(reply.success,false);
});

test("an account deleted on another device leaves main; one that is not open does not disturb the open one",{timeout:20000},async t=>{
 const f=main(t),s=f.service;
 f.userService.setCurrent(UID);await s.create({method:"os"});await s.unlock("os");
 await s.accountDeletedElsewhere("other");
 assert.equal(f.userService.getCurrent(),UID);assert.equal(s.active.unlocked,true);
 await s.accountDeletedElsewhere(UID);
 assert.equal(f.userService.getCurrent(),null);assert.equal(s.active,null);
 assert.equal((await f.request("vault/bootstrap",UID)).success,false);
});
