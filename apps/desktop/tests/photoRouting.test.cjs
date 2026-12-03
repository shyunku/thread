// Task photos through the real vault workspace (#114): renderer topics, published lists, main's
// own changes. A real unlocked E2EE workspace with an in-memory sync server and a fake blob
// server; synthetic data only.
const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),{EventEmitter}=require("node:events");
const {VaultWorkspaceService}=require("../public/electron/e2ee/workspaceService");
const {fakeServer,prepared}=require("./photoFixtures.cjs");
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function workspace(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-photo-route-")),window=new EventEmitter(),power=new EventEmitter(),events=[],windowEvents=[];
 window.webContents=new EventEmitter();window.webContents.send=(...event)=>windowEvents.push(event);window.isDestroyed=()=>false;power.getSystemIdleTime=()=>0;
 const settings={photoCopy:false,photoFolder:"",photoAttachAi:false};
 const deps={enabled:true,baseDirectory:dir,environment:"development",getAccount:()=>"fixture",getWindow:()=>window,powerMonitor:power,
  protector:{protect:key=>Buffer.from(key),unprotect:bytes=>Buffer.from(bytes)},osAuth:{availability:async()=>true,verify:async()=>true},notify:()=>{},
  picturesDirectory:path.join(dir,"Pictures"),photoSettings:()=>settings};
 const s=new VaultWorkspaceService(deps);
 t.after(()=>{s.reset();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
 const p=require("../public/electron/e2ee/protocol"),owner=require("../public/electron/e2ee/ownerIdentity"),{createHash}=require("node:crypto");
 await s.create("synthetic test password");await s.unlock("os");
 await s.context().controller.use(async store=>{await owner.prepareOwner(store);const kit=owner.recoveryMaterial(store);await owner.confirmOwnerRecovery(store,kit.code,kit.bytes);});
 const saved=s.context().controller.use(store=>store.get("recovery","$owner-identity")),vaultId=s.context().controller.use(store=>store.scope().vaultId),accepted=[];
 deps.transport={
  accountStatus:async()=>({vaultId,accountMode:"e2ee",vaultMode:"active",epoch:"1",revision:0,keyGeneration:1,head:saved.fingerprint}),
  membership:async()=>({genesis:p.encode(saved.genesis).toString("base64"),head:{vaultId,revision:0,digest:saved.fingerprint},records:[],next:0,more:false}),
  snapshot:async()=>({id:"00000000-0000-0000-0000-000000000001",epoch:"1",seq:"0",membershipHead:saved.fingerprint,count:0,digest:createHash("sha256").digest("hex")}),
  snapshotPage:async()=>({objects:[],next:"",more:false}),
  pull:async proof=>{const target=proof.body.parameters.until==="0"?String(accepted.length):proof.body.parameters.until;return {changes:accepted.slice(Number(proof.body.parameters.after),Number(target)),next:target,until:target,more:false};},
  push:async record=>{const result={seq:String(accepted.length+1),versions:Object.fromEntries(record.body.operations.map(op=>[op.objectId,String(BigInt(op.baseVersion)+1n)]))};accepted.push({record:p.encode(record).toString("base64"),result});return result;}
 };
 s.inject({userService:{setCurrent:()=>{}},ipcService:{sender:(...event)=>events.push(event)}});
 const blobs=fakeServer(),photos=s.photoService();
 photos.client=()=>blobs.client;
 assert.deepEqual(await s.bootstrap("fixture"),{mode:"E2EE"});
 const runs=[],sync=s.syncEncrypted.bind(s);
 s.syncEncrypted=()=>{const run=sync();runs.push(run);return run;};
 const settle=async()=>{for(let seen=-1;seen!==runs.length;){seen=runs.length;await Promise.allSettled(runs);await wait(60);}};
 await settle();
 const tasks=()=>s.context().controller.use(store=>{
  const {EncryptedReplica}=require("../public/electron/e2ee/replica"),{ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
  return new ApplicationAdapter(new EncryptedReplica(store,store.get("confirmed","$sync-state").scope,{initialize:false})).lists().tasks;
 });
 return {s,photos,blobs,events,windowEvents,settle,tasks,reply:reqId=>events.find(event=>event[1]===reqId),entry:()=>s.active};
}

test("quick add with staged photos, published lists without keys, remove and undo by id",{timeout:30000},async t=>{
 const w=await workspace(t),{s,photos}=w;
 const staged=await photos.request("stage",[[prepared(1)]]);
 assert.equal(staged.success,true);
 const stageId=staged.data[0].stageId;
 await photos.runQueue(w.entry());
 assert.equal(photos.storeFor(w.entry()).getQueue(stageId).state,"ready");
 assert.equal(await s.interceptApplication("task/addTask","add",[{tid:"q",title:"Q",photos:[{stage:stageId}]}]),true);
 assert.equal(w.reply("add")[2],true);
 const row=w.tasks().find(x=>x.tid==="q");
 assert.equal(row.photos.length,1);assert.equal(row.photos[0].id,stageId);
 await w.settle();
 // Nothing the renderer got carries the key or a blob id.
 const secrets=[row.photos[0].key,row.photos[0].full,row.photos[0].preview];
 const sent=JSON.stringify([...w.events,...w.windowEvents].map(e=>e.slice(0,4)));
 for(const secret of secrets)assert.equal(sent.includes(secret),false);
 const states=w.events.filter(e=>e[0]==="sync-v2/state");
 assert.deepEqual(states.at(-1)[3].tasks.find(x=>x.tid==="q").photos[0],{id:stageId,mime:"image/png",width:2560,height:1920,
  size:row.photos[0].size,name:"IMG_1.png",added_at:row.photos[0].added_at});
 assert.equal(await s.interceptApplication("task/getAllTaskList","read",[]),true);
 assert.equal(JSON.stringify(w.reply("read")[3]).includes(secrets[0]),false);
 // Deleted, then the undo notice's restore names the photo by id.
 await s.interceptApplication("task/deleteTask","del",["q"]);
 await s.interceptApplication("task/restoreTask","undo",[{tid:"q2",title:"Q",photos:[{id:stageId,name:"view only"}]}]);
 assert.equal(w.reply("undo")[2],true);
 assert.deepEqual(w.tasks().find(x=>x.tid==="q2").photos,row.photos);
 // A renderer cannot slip a photo entry of its own in.
 await s.interceptApplication("task/addTask","forge",[{tid:"f",title:"F",photos:[{...row.photos[0],id:"9".repeat(32)}]}]);
 assert.equal(w.tasks().find(x=>x.tid==="f").photos,undefined);
 // Taking it off through the task topic.
 await s.interceptApplication("task/removeTaskPhoto","rm",["q2",stageId]);
 assert.equal(w.reply("rm")[2],true);
 assert.deepEqual(w.tasks().find(x=>x.tid==="q2").photos,[]);
 await w.settle();
});

test("main's own photo changes wait for a running vault action and then apply",{timeout:30000},async t=>{
 const w=await workspace(t),{s,photos}=w;
 await s.interceptApplication("task/addTask","add",[{tid:"a",title:"A"}]);
 await w.settle();
 // A sync holds the vault: the upload finishes, the row change waits for it.
 s.busy=true;
 const added=await photos.request("add",["a",[prepared(2)]]);
 assert.equal(added.success,true);
 await wait(150);
 assert.equal(w.blobs.blobs.size,2);
 assert.equal(w.tasks().find(x=>x.tid==="a").photos,undefined);
 s.busy=false;
 for(let i=0;i<100&&!w.tasks().find(x=>x.tid==="a").photos;i++)await wait(20);
 assert.equal(w.tasks().find(x=>x.tid==="a").photos.length,1);
 const done=w.windowEvents.filter(e=>e[0]==="photo/state").map(e=>e[2].data.state);
 assert.deepEqual([done[0],done.at(-1)],["queued","done"]);
 await w.settle();
});

test("S3: a regular sync counts as the pull a deleted photo's purge waits for",{timeout:30000},async t=>{
 const w=await workspace(t),{s,photos}=w;
 await s.interceptApplication("task/addTask","add",[{tid:"a",title:"A"}]);
 await w.settle();
 const [up]=(await photos.request("add",["a",[prepared(5)]])).data;
 await photos.runQueue(w.entry());await w.settle();
 const before=Date.now();
 await photos.request("remove",["a",up.photoId]);
 // The removal's own change starts a sync; once it ran, its start counts as a pull after the delete.
 await w.settle();
 for(let i=0;i<50&&!(w.entry().photos.pulledAt>=before);i++)await wait(20);
 assert.equal(w.entry().photos.pulledAt>=before,true);
});
