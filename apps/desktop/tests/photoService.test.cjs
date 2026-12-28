const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {PhotoService,ACTIONS}=require("../public/electron/e2ee/photoService");
const {inspectImage}=require("../public/electron/e2ee/photoImage");
const {REQUEST_TOPICS,EVENT_TOPICS}=require("../public/electron/modules/preload");
const {photoFixture,sealedPhoto,image,previewImage,DAY}=require("./photoFixtures.cjs");

// The main-process photo service (#114) on a synthetic vault with a fake blob server: the IPC
// answers, the secret lock, quick-add staging, restores by id. No Electron, no network.
function png(width,height,fill=0){
 const ihdr=Buffer.alloc(25);ihdr.writeUInt32BE(13,0);ihdr.write("IHDR",4,"latin1");ihdr.writeUInt32BE(width,8);ihdr.writeUInt32BE(height,12);
 return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),ihdr,Buffer.alloc(200,fill)]);
}
function jpeg(width,height,fill=0){
 const app0=Buffer.from([0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,0x00,0x01,0x00,0x00]);
 const sof=Buffer.from([0xff,0xc0,0x00,0x11,0x08,height>>8,height&255,width>>8,width&255,0x03,1,0x22,0,2,0x11,1,3,0x11,1]);
 return Buffer.concat([Buffer.from([0xff,0xd8]),app0,sof,Buffer.alloc(300,fill),Buffer.from([0xff,0xd9])]);
}
const prepared=(n=1,{name="IMG_"+n+".HEIC",width=2560,height=1920,mime="image/png"}={})=>({name,
 full:{bytes:new Uint8Array(mime==="image/png"?png(width,height,n):jpeg(width,height,n)),mime,width,height},
 preview:{bytes:new Uint8Array(jpeg(320,240,n)),mime:"image/jpeg",width:320,height:240}});
// applicationRouting.mutateInternal without a vault service: the change, then its commit.
const mutateFor=f=>async(_entry,topic,args,commit)=>{const result=await f.mutate(topic,args);commit?.();return result;};
function service(t){
 const f=photoFixture(t),events=[],settings={photoCopy:false,photoFolder:"",photoAttachAi:false},saved=[];
 const entry={uid:"fixture",unlocked:true,applicationActive:true,abort:new AbortController(),controller:{use:operation=>operation(f.db)},
  vault:{photoDirectory:()=>path.join(f.dir,"photos")},
  sync:{engine:{deviceId:"d",history:{current:{devices:new Map([["d",{role:"write"}]])}}}}};
 const workspace={busy:false,active:entry,
  runtime:()=>({getAccount:()=>"fixture",picturesDirectory:path.join(f.dir,"Pictures"),photoSettings:()=>settings,updatePhotoSettings:patch=>Object.assign(settings,patch),
   getWindow:()=>({isDestroyed:()=>false,webContents:{send:(topic,_reqId,reply)=>events.push([topic,reply.data])}}),
   dialog:{showSaveDialog:async(_w,options)=>{saved.push(options);return {filePath:path.join(f.dir,"saved-"+saved.length+".bin")};},
    showOpenDialog:async()=>({filePaths:["\\\\host\\share"]})},
   shell:{openPath:async()=>""}}),
  syncEncrypted:async()=>{}};
 const s=new PhotoService(workspace);
 s.client=()=>f.client;
 s.mutate=mutateFor(f);
 s.kick=()=>{};
 s.scheduleCopies=()=>{};
 s.schedulePurge=()=>{};
 return {...f,s,entry,events,settings,saved,workspace,ask:(action,...args)=>s.request(action,args)};
}
const decodeURL=url=>Buffer.from(url.slice(url.indexOf(",")+1),"base64");

test("the IPC contract: preload, main and the service name the same photo actions and the state event",()=>{
 const source=fs.readFileSync(path.join(__dirname,"../public/electron/configures/ipc.config.js"),"utf8");
 const listed=JSON.parse(source.match(/for\(const action of (\[[^\]]+\])\)s\.register\("photo\/"/)[1]);
 assert.deepEqual(listed,ACTIONS);
 assert.deepEqual(REQUEST_TOPICS.filter(t=>t.startsWith("photo/")),ACTIONS.map(a=>"photo/"+a));
 assert.equal(EVENT_TOPICS.includes("photo/state"),true);
 assert.equal(REQUEST_TOPICS.includes("task/removeTaskPhoto"),true);
 for(const internal of ["task/addTaskPhotos","task/restoreTaskPhotos","task/expireTaskPhotos","task/replaceTaskPhotoBlob"])assert.equal(REQUEST_TOPICS.includes(internal),false);
});

test("main checks prepared images by their headers; add queues them encrypted with the key kept in main",async t=>{
 const f=service(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 assert.deepEqual(inspectImage(png(10,20)),{mime:"image/png",width:10,height:20});
 assert.deepEqual(inspectImage(jpeg(30,40)),{mime:"image/jpeg",width:30,height:40});
 const reply=await f.ask("add","a",[prepared(1),prepared(2,{mime:"image/jpeg",width:1000,height:800})]);
 assert.equal(reply.success,true);
 assert.deepEqual(reply.data.map(v=>[v.taskId,v.state,v.photo.name]),[["a","queued","IMG_1.png"],["a","queued","IMG_2.jpg"]]);
 const item=f.store.getQueue(reply.data[0].photoId);
 assert.match(item.key,/^[A-Za-z0-9_-]{43}$/);
 assert.equal(JSON.stringify(reply).includes(item.key),false);
 assert.equal(f.store.readBlob(item.full.blobId).includes(png(2560,1920,1).subarray(0,16)),false);
 for(const [image,code] of [[{...prepared(3),full:{...prepared(3).full,width:2000}},"PHOTO_UNSUPPORTED"],
  [prepared(3,{width:2600,height:100}),"PHOTO_TOO_LARGE"],[{...prepared(3),preview:prepared(3).full},"PHOTO_UNSUPPORTED"],
  [{...prepared(3),preview:{bytes:new Uint8Array(jpeg(640,480)),mime:"image/jpeg",width:640,height:480}},"PHOTO_TOO_LARGE"],
  [{...prepared(3),full:{bytes:new Uint8Array([1,2,3]),mime:"image/png",width:1,height:1}},"PHOTO_UNSUPPORTED"]])
  assert.equal((await f.ask("add","a",[image])).data.code,code);
 assert.equal((await f.ask("add","gone",[prepared(4)])).data.code,"ENTITY_DELETED");
 assert.equal((await f.ask("add","a",Array.from({length:7},(_,i)=>prepared(10+i)))).data.code,"PHOTO_LIMIT");
 // Uploads run; the row lists them after both blobs are stored.
 f.s.kick=PhotoService.prototype.kick;await f.s.runQueue(f.entry);
 assert.equal(f.task("a").photos.length,2);
 assert.equal(f.events.filter(([topic])=>topic==="photo/state").at(-1)[1].state,"done");
 // A read-only device cannot add.
 f.entry.sync.engine.history.current.devices.set("d",{role:"read"});
 assert.equal((await f.ask("add","a",[prepared(5)])).data.code,"PHOTO_READ_ONLY");
});

test("the renderer's lists carry no key or blob id; a secret task's photos only an id while locked",async t=>{
 const f=service(t),a=await sealedPhoto(f,1),s=await sealedPhoto(f,2);
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[a]}]);
 f.app.mutate("task/addTask",[{tid:"s",title:"S",photos:[s],categories:["sec"]}]);
 const view=f.s.rendererLists(f.entry,f.lists());
 const text=JSON.stringify(view);
 for(const secret of [a.key,a.full,a.preview,s.key,s.full])assert.equal(text.includes(secret),false);
 assert.deepEqual(view.tasks.find(x=>x.tid==="a").photos,[{id:a.id,mime:"image/jpeg",width:2000,height:1500,size:a.size,name:a.name,added_at:a.added_at}]);
 assert.deepEqual(view.tasks.find(x=>x.tid==="s").photos,[{id:s.id}]);
 assert.equal((await f.ask("image",s.id,{})).data.code,"SECRET_LOCKED");
 assert.equal((await f.ask("download",s.id,{})).data.code,"SECRET_LOCKED");
 // Locked, the gallery has only the secret photo's place: no task, name or image.
 assert.deepEqual((await f.ask("gallery")).data.photos,[{photoId:s.id,secret:true,locked:true,addedAt:s.added_at,size:s.size,expired:false},
  {photoId:a.id,taskId:"a",title:"A",done:false,addedAt:a.added_at,mime:"image/jpeg",width:2000,height:1500,size:a.size,name:a.name,expired:false,
   secret:false,hasLocalOriginal:true,state:"synced",tasks:1,taskIds:["a"]}]);
 // A locked renderer cannot copy a secret task's photo into another task by its id (D3: refused,
 // not skipped).
 f.s.observe(f.entry,f.lists());
 assert.throws(()=>f.s.prepare(f.entry,"task/addTask",[{tid:"leak",title:"L",photos:[{id:s.id},{id:a.id}]}]),/SECRET_LOCKED/);
 assert.deepEqual(f.s.prepare(f.entry,"task/addTask",[{tid:"ok",title:"L",photos:[{id:a.id}]}]).args[0].photos,[a]);
 // Unlocking needs a user check just before (vault/verifyUser).
 assert.equal((await f.ask("secretSession",true)).data.code,"SECRET_VERIFY_REQUIRED");
 f.entry.verifiedAt=Date.now();
 assert.deepEqual((await f.ask("secretSession",true)).data,{unlocked:true});
 assert.equal(f.s.rendererLists(f.entry,f.lists()).tasks.find(x=>x.tid==="s").photos[0].name,s.name);
 assert.equal((await f.ask("image",s.id,{})).success,true);
 assert.equal((await f.ask("gallery")).data.photos.filter(p=>!p.locked).length,2);
 f.s.locked(f.entry);
 assert.equal((await f.ask("image",s.id,{})).data.code,"SECRET_LOCKED");
});

test("images come back as data: URLs: preview, full from cache or server, the preview for an expired photo",async t=>{
 const f=service(t),here=await sealedPhoto(f,1),remote=await sealedPhoto(f,2,{cache:false}),expired=await sealedPhoto(f,3,{cache:false}),kept=await sealedPhoto(f,4);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[here,remote]}]);
 f.app.mutate("task/addTask",[{tid:"b",title:"B",photos:[{...expired,expired_at:5},{...kept,expired_at:5}],done:true,done_at:f.now()-500*DAY}]);
 f.server.blobs.delete(expired.full);f.server.blobs.delete(kept.full);
 const preview=(await f.ask("image",here.id)).data;
 assert.equal(preview.variant,"preview");assert.match(preview.url,/^data:image\/jpeg;base64,/);
 assert.deepEqual(decodeURL(preview.url),previewImage(1));assert.deepEqual([preview.width,preview.height],[320,240]);
 const full=(await f.ask("image",remote.id,{variant:"full"})).data;
 assert.deepEqual(decodeURL(full.url),image(2));assert.equal(full.variant,"full");
 assert.equal(f.store.hasBlob(remote.full),true);
 const gone=(await f.ask("image",expired.id,{variant:"full"})).data;
 assert.equal(gone.variant,"preview");assert.equal(gone.expired,true);assert.equal(gone.hasLocalOriginal,false);
 const local=(await f.ask("image",kept.id,{variant:"full"})).data;
 assert.equal(local.variant,"full");assert.equal(local.expired,true);assert.equal(local.hasLocalOriginal,true);
 // Downloads: the original, or for an expired photo without one, the preview.
 assert.equal((await f.ask("download",expired.id,{})).data.code,"PHOTO_EXPIRED");
 assert.deepEqual((await f.ask("download",expired.id,{variant:"preview"})).data,{saved:true});
 assert.equal(f.saved.at(-1).defaultPath,"사진 3 미리보기.jpg");
 assert.deepEqual(fs.readFileSync(path.join(f.dir,"saved-1.bin")),previewImage(3));
 await f.ask("download",here.id,{});
 assert.deepEqual(fs.readFileSync(path.join(f.dir,"saved-2.bin")),image(1));
 assert.equal((await f.ask("image","f".repeat(32))).data.code,"PHOTO_NOT_FOUND");
 assert.equal((await f.ask("image","../x")).data.code,"INVALID_PHOTO");
 // The gallery: newest first, one entry per photo, expired with or without an original here.
 const gallery=(await f.ask("gallery")).data.photos;
 assert.deepEqual(gallery.map(p=>p.photoId),[kept,expired,remote,here].map(p=>p.id));
 assert.deepEqual(gallery.map(p=>[p.expired,p.hasLocalOriginal]),[[true,true],[true,false],[false,true],[false,true]]);
 assert.equal(gallery[0].title,"B");
 const usage=(await f.ask("usage")).data;
 assert.equal(usage.count,4);assert.equal(usage.expiredCount,2);assert.equal(usage.offline,false);assert.equal(usage.limit,1024*1024*1024);
});

test("quick add: staged photos go into the new row when uploaded, the rest follow; a restore names photos by id",async t=>{
 const f=service(t);
 const [ready]=(await f.ask("stage",[prepared(1)],{})).data,[later]=(await f.ask("stage",[prepared(2)],{defer:true})).data;
 assert.equal(ready.stageId,ready.photoId);assert.equal(later.state,"deferred");
 await f.s.runQueue(f.entry);
 assert.equal(f.store.getQueue(ready.photoId).state,"ready");assert.equal(f.store.getQueue(later.photoId).state,"deferred");
 const prepared1=f.s.prepare(f.entry,"task/addTask",[{tid:"q",title:"Q",photos:[{stage:ready.photoId},{stage:later.photoId},{id:"forged"}]}]);
 assert.equal(prepared1.args[0].photos.length,1);
 f.app.mutate("task/addTask",prepared1.args);prepared1.commit();
 assert.equal(f.task("q").photos[0].id,ready.photoId);
 assert.equal(f.store.getQueue(ready.photoId),null);
 assert.deepEqual(f.store.getQueue(later.photoId).owner,{task:"q"});
 await f.s.runQueue(f.entry);
 assert.deepEqual(f.task("q").photos.map(p=>p.id),[ready.photoId,later.photoId]);
 // Delete and undo: the renderer's snapshot names photos by id; main puts the entries back.
 f.s.observe(f.entry,f.lists());
 const keep=f.task("q").photos;
 f.app.mutate("task/deleteTask",["q"]);
 const restore=f.s.prepare(f.entry,"task/restoreTask",[{tid:"q2",title:"Q",photos:keep.map(p=>({id:p.id,name:"renderer view"}))}]);
 f.app.mutate("task/restoreTask",restore.args);
 assert.deepEqual(f.task("q2").photos,keep);
 // Discarded staged photos leave the server and this PC.
 const [gone]=(await f.ask("stage",[prepared(3)],{})).data;await f.s.runQueue(f.entry);
 const item=f.store.getQueue(gone.photoId);
 assert.equal(f.server.blobs.has(item.full.blobId),true);
 await f.ask("discard",[gone.photoId]);
 assert.equal(f.server.blobs.has(item.full.blobId),false);assert.equal(f.store.getQueue(gone.photoId),null);
 // A staged photo from an earlier run of the app is dropped on the first publish of the next run,
 // with what it stored on the server (D9).
 const stale=(await f.ask("stage",[prepared(4)],{})).data[0];await f.s.runQueue(f.entry);
 const staleItem=f.store.getQueue(stale.photoId);
 f.store.putQueue({...staleItem,owner:{stage:stale.photoId,session:"old-run"}});
 assert.equal(f.server.blobs.has(staleItem.full.blobId),true);
 const next=new PhotoService(f.workspace);next.kick=()=>{};next.scheduleCopies=()=>{};next.schedulePurge=()=>{};next.client=()=>f.client;f.entry.photos=null;
 next.observe(f.entry,f.lists());
 await next.runPurges(f.entry);
 assert.equal(f.store.getQueue(stale.photoId),null);
 assert.equal(f.server.blobs.has(staleItem.full.blobId),false);assert.equal(f.server.blobs.has(staleItem.preview.blobId),false);
 assert.equal(f.store.hasBlob(staleItem.full.blobId),false);
});

test("remove, retry, settings and folder answers",async t=>{
 const f=service(t),listed=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[listed]}]);
 f.server.quota=10;
 const [blocked]=(await f.ask("add","a",[prepared(2)])).data;
 await f.s.runQueue(f.entry);
 assert.equal(f.store.getQueue(blocked.photoId).state,"quota");
 assert.equal((await f.ask("usage")).data.localOnly,1);
 assert.equal((await f.ask("states")).data[0].state,"quota");
 f.server.quota=1024*1024*1024;
 await f.ask("retry",null);await f.s.runQueue(f.entry);
 assert.equal(f.task("a").photos.length,2);
 assert.equal((await f.ask("remove","a",listed.id)).success,true);
 assert.deepEqual(f.task("a").photos.map(p=>p.id),[blocked.photoId]);
 assert.equal((await f.ask("remove","a",listed.id)).data.code,"PHOTO_NOT_FOUND");
 const view=(await f.ask("settings","get")).data;
 assert.deepEqual(view,{copy:false,folder:path.join(f.dir,"Pictures","Thread"),defaultFolder:path.join(f.dir,"Pictures","Thread"),customFolder:false,attachAi:false,copyError:null});
 assert.equal((await f.ask("settings","set",{copy:true,attachAi:true})).data.copy,true);
 assert.equal(f.settings.photoAttachAi,true);
 assert.equal((await f.ask("settings","set",{bogus:1})).data.code,"INVALID_SETTINGS");
 // A network folder picked in the dialog is refused.
 assert.equal((await f.ask("folder","choose")).data.code,"COPY_FOLDER_UNAVAILABLE");
 assert.equal((await f.ask("folder","open")).success,true);
 assert.equal((await f.ask("nope")).data.code,"INVALID_PHOTO_ACTION");
});

test("the copy pass downloads what it needs: plain files for normal tasks, only the encrypted cache for secret ones",async t=>{
 const f=service(t),plain=await sealedPhoto(f,1,{cache:false}),secret=await sealedPhoto(f,2,{cache:false});
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"a",title:"영수증",photos:[plain]}]);
 f.app.mutate("task/addTask",[{tid:"s",title:"비밀",photos:[secret],categories:["sec"]}]);
 f.settings.photoCopy=true;
 const result=await f.s.runCopies(f.entry);
 assert.deepEqual(result,{written:1,removed:0});
 const folder=path.join(f.dir,"Pictures","Thread"),names=fs.readdirSync(folder);
 assert.equal(names.length,1);assert.match(names[0],/^영수증 \d{4}-\d\d-\d\d 1\.jpg$/);
 assert.deepEqual(fs.readFileSync(path.join(folder,names[0])),image(1));
 assert.equal(f.store.hasBlob(secret.full),true);
 assert.equal(f.store.readBlob(secret.full).includes(Buffer.from("SYNTHETIC")),false);
 // The on-demand sweep answers its counts.
 const swept=await f.ask("sweep");
 assert.equal(swept.success,true);assert.equal(typeof swept.data.cacheRemoved,"number");
 assert.equal(f.store.meta().lastSweepAt>0,true);
});

test("delete and undo: a photo back where it was, several across tasks in one undo, after the task changed meanwhile",async t=>{
 const f=service(t),p1=await sealedPhoto(f,1),p2=await sealedPhoto(f,2),p3=await sealedPhoto(f,3),q1=await sealedPhoto(f,4);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p1,p2,p3]}]);
 f.app.mutate("task/addTask",[{tid:"b",title:"B",photos:[q1]}]);
 const ids=tid=>(f.task(tid).photos||[]).map(p=>p.id);
 assert.equal((await f.ask("remove","a",p2.id)).success,true);
 assert.deepEqual(ids("a"),[p1.id,p3.id]);
 assert.deepEqual((await f.ask("restore",[{taskId:"a",photoId:p2.id}])).data,{restored:[{taskId:"a",photoId:p2.id}],failed:[]});
 assert.deepEqual(f.task("a").photos,[p1,p2,p3]);
 // Once only.
 assert.equal((await f.ask("restore",[{taskId:"a",photoId:p2.id}])).data.code,"PHOTO_NOT_FOUND");
 // Several from several tasks (the gallery's 삭제), back in their old order.
 for(const [tid,id] of [["a",p1.id],["a",p3.id],["b",q1.id]])assert.equal((await f.ask("remove",tid,id)).success,true);
 assert.deepEqual(ids("a"),[p2.id]);assert.deepEqual(ids("b"),[]);
 const many=(await f.ask("restore",[{taskId:"a",photoId:p1.id},{taskId:"a",photoId:p3.id},{taskId:"b",photoId:q1.id}])).data;
 assert.equal(many.restored.length,3);assert.deepEqual(many.failed,[]);
 assert.deepEqual(f.task("a").photos,[p1,p2,p3]);assert.deepEqual(f.task("b").photos,[q1]);
 // The task changed meanwhile (renamed, a photo added, the one before it gone): it goes before
 // the photo it preceded.
 await f.ask("remove","a",p2.id);
 f.app.mutate("task/updateTaskTitle",["a","A2"]);
 const p5=await sealedPhoto(f,5);f.app.mutate("task/addTaskPhotos",["a",[p5]]);
 f.app.mutate("task/removeTaskPhoto",["a",p1.id]);
 await f.ask("restore",[{taskId:"a",photoId:p2.id}]);
 assert.deepEqual(ids("a"),[p2.id,p3.id,p5.id]);
 assert.equal(f.task("a").title,"A2");
 // Only what this run took off, only into the task it came from; a deleted task cannot take it back.
 assert.equal((await f.ask("restore",[{taskId:"a",photoId:q1.id}])).data.code,"PHOTO_NOT_FOUND");
 await f.ask("remove","b",q1.id);f.app.mutate("task/deleteTask",["b"]);
 assert.equal((await f.ask("restore",[{taskId:"b",photoId:q1.id}])).data.code,"ENTITY_DELETED");
 await f.ask("remove","a",p3.id);
 const part=(await f.ask("restore",[{taskId:"b",photoId:q1.id},{taskId:"a",photoId:p3.id}])).data;
 assert.deepEqual(part.restored,[{taskId:"a",photoId:p3.id}]);assert.deepEqual(part.failed,[{taskId:"b",photoId:q1.id,code:"ENTITY_DELETED"}]);
 assert.equal((await f.ask("restore",[])).data.code,"INVALID_PHOTO");
 // The blobs stayed on the server all along.
 for(const p of [p1,p2,p3,q1])assert.equal(f.server.blobs.has(p.full),true);
});

test("an upload deleted before it finished is parked, goes back to its queue on undo and is dropped at the next start",async t=>{
 const f=service(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 const [up]=(await f.ask("add","a",[prepared(1)])).data;
 assert.equal((await f.ask("remove","a",up.photoId)).success,true);
 assert.equal(f.store.getQueue(up.photoId).state,"parked");
 assert.equal(f.events.at(-1)[1].state,"removed");
 assert.deepEqual((await f.ask("states")).data,[]);
 assert.deepEqual((await f.ask("gallery")).data.photos,[]);
 await f.s.runQueue(f.entry);
 assert.equal((f.task("a").photos||[]).length,0);
 assert.equal((await f.ask("restore",[{taskId:"a",photoId:up.photoId}])).success,true);
 assert.equal(f.store.getQueue(up.photoId).state,"queued");
 await f.s.runQueue(f.entry);
 assert.deepEqual(f.task("a").photos.map(p=>p.id),[up.photoId]);
 // Deleted while its upload runs: the upload stops there; the undo uploads it again.
 const [mid]=(await f.ask("add","a",[prepared(2)])).data;
 const put=f.client.put;
 f.client.put=async(id,bytes,progress)=>{f.client.put=put;const answer=await put(id,bytes,progress);await f.ask("remove","a",mid.photoId);return answer;};
 await f.s.runQueue(f.entry);
 assert.equal(f.store.getQueue(mid.photoId).state,"parked");
 assert.equal(f.task("a").photos.length,1);
 await f.ask("restore",[{taskId:"a",photoId:mid.photoId}]);await f.s.runQueue(f.entry);
 assert.deepEqual(f.task("a").photos.map(p=>p.id),[up.photoId,mid.photoId]);
 // One left parked by an earlier run of the app goes at the next start, with what it stored on the
 // server.
 const [left]=(await f.ask("add","a",[prepared(3)])).data;
 await f.s.runQueue(f.entry);
 const uploaded=f.store.getQueue(left.photoId)??null;
 assert.equal(uploaded,null);
 const [late]=(await f.ask("add","a",[prepared(4)])).data;
 f.client.put=async(id,bytes,progress)=>{f.client.put=put;const answer=await put(id,bytes,progress);await f.ask("remove","a",late.photoId);return answer;};
 await f.s.runQueue(f.entry);
 const item=f.store.getQueue(late.photoId);
 assert.equal(item.state,"parked");
 const next=new PhotoService(f.workspace);next.kick=()=>{};next.scheduleCopies=()=>{};next.schedulePurge=()=>{};next.client=()=>f.client;f.entry.photos=null;
 next.observe(f.entry,f.lists());
 await next.runPurges(f.entry);
 assert.equal(f.store.getQueue(late.photoId),null);
 assert.equal(f.store.hasBlob(item.full.blobId),false);
});

test("a secret task's photo is deleted and put back only while the secret categories are open",async t=>{
 const f=service(t),s1=await sealedPhoto(f,1);
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"s",title:"S",photos:[s1],categories:["sec"]}]);
 assert.equal((await f.ask("remove","s",s1.id)).data.code,"SECRET_LOCKED");
 f.entry.verifiedAt=Date.now();
 await f.ask("secretSession",true);
 assert.equal((await f.ask("remove","s",s1.id)).success,true);
 await f.ask("secretSession",false);
 assert.equal((await f.ask("restore",[{taskId:"s",photoId:s1.id}])).data.code,"SECRET_LOCKED");
 assert.deepEqual(f.task("s").photos,[]);
 await f.ask("secretSession",true);
 assert.equal((await f.ask("restore",[{taskId:"s",photoId:s1.id}])).success,true);
 assert.deepEqual(f.task("s").photos,[s1]);
});

test("the plain copy goes with a deleted photo and comes back with its undo",async t=>{
 const f=service(t),plain=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"a",title:"영수증",photos:[plain]}]);
 f.settings.photoCopy=true;
 const folder=path.join(f.dir,"Pictures","Thread");
 await f.s.runCopies(f.entry);
 assert.equal(fs.readdirSync(folder).length,1);
 await f.ask("remove","a",plain.id);
 assert.deepEqual(await f.s.runCopies(f.entry),{written:0,removed:1});
 assert.equal(fs.readdirSync(folder).length,0);
 await f.ask("restore",[{taskId:"a",photoId:plain.id}]);
 assert.deepEqual(await f.s.runCopies(f.entry),{written:1,removed:0});
 assert.deepEqual(fs.readFileSync(path.join(folder,fs.readdirSync(folder)[0])),image(1));
});

test("no undo: a deleted photo's blobs leave the server at once, only the ones no task lists; an undo frees nothing",async t=>{
 const f=service(t),p1=await sealedPhoto(f,1),p2=await sealedPhoto(f,2),shared=await sealedPhoto(f,3);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p1,p2,shared]}]);
 // A recurring task's done copy lists the same photo.
 f.app.mutate("task/addTask",[{tid:"copy",title:"A",done:true,photos:[shared]}]);
 const dels=()=>f.server.calls.filter(c=>c[0]==="del").map(c=>c[1]).sort();
 // Taken back within the window: nothing goes, even when the notice then leaves.
 await f.ask("remove","a",p2.id);
 assert.deepEqual(dels(),[]);
 await f.ask("restore",[{taskId:"a",photoId:p2.id}]);
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:p2.id}])).data,{deleted:0,pending:0});
 assert.deepEqual(dels(),[]);
 // Not taken back: both blobs go from the server (the cached files stay until the sweep's 30-day
 // mark, for its repair step); usage drops; no undo after that.
 const before=(await f.ask("usage")).data.used;
 await f.ask("remove","a",p1.id);
 assert.equal(f.server.blobs.has(p1.full),true);
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:p1.id}])).data,{deleted:2,pending:0});
 assert.deepEqual(dels(),[p1.full,p1.preview].sort());
 assert.equal(f.store.hasBlob(p1.full),true);assert.equal(f.store.hasBlob(p1.preview),true);
 assert.deepEqual(f.store.unreferenced().filter(r=>r.purged).map(r=>r.blobId).sort(),[p1.full,p1.preview].sort());
 assert.equal((await f.ask("usage")).data.used<before,true);
 assert.equal((await f.ask("restore",[{taskId:"a",photoId:p1.id}])).data.code,"PHOTO_NOT_FOUND");
 // Shared with another task: it stays on the server and here.
 await f.ask("remove","a",shared.id);
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:shared.id}])).data,{deleted:0,pending:0});
 assert.equal(f.server.blobs.has(shared.full),true);assert.equal(f.store.hasBlob(shared.full),true);
 assert.deepEqual(f.store.unreferenced().filter(r=>r.purge),[]);
 assert.deepEqual(dels(),[p1.full,p1.preview].sort());
 // A device that still showed it gets "not found": the image answer fails, nothing breaks.
 assert.equal((await f.ask("image",p1.id)).data.code,"PHOTO_NOT_FOUND");
});

test("offline: a deleted photo's blobs wait and go after the next sync; the 30-day sweep stays the net",async t=>{
 const f=service(t),p1=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p1]}]);
 await f.ask("remove","a",p1.id);
 const del=f.client.del;
 f.client.del=async()=>{throw Error("SYNC_UNAVAILABLE");};
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:p1.id}])).data,{deleted:0,pending:2});
 assert.equal(f.server.blobs.has(p1.full),true);
 assert.equal(f.store.unreferenced().filter(r=>r.purge).length,2);
 assert.equal(f.store.hasBlob(p1.full),true);
 f.client.del=del;
 // The next sync tries again (the daily sweep is not due).
 f.store.setMeta({lastSweepAt:Date.now()});
 f.s.synced(f.entry);
 await f.s.runPurges(f.entry);
 assert.equal(f.server.blobs.has(p1.full),false);assert.equal(f.server.blobs.has(p1.preview),false);
 assert.deepEqual(f.store.unreferenced().filter(r=>r.purge),[]);
});

test("a lock, a reload or a restart during the undo ends it: the blobs go then (or at the latest a minute after)",async t=>{
 const f=service(t),p1=await sealedPhoto(f,1),p2=await sealedPhoto(f,2),p3=await sealedPhoto(f,3),p4=await sealedPhoto(f,4);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p1,p2,p3,p4]}]);
 // Within the window and no word from the renderer: nothing goes yet.
 await f.ask("remove","a",p1.id);
 assert.deepEqual(await f.s.runPurges(f.entry),{deleted:0,pending:0});
 assert.equal(f.server.blobs.has(p1.full),true);
 // The vault locks: no undo any more; the blobs go at the next unlock's first publish.
 f.s.locked(f.entry);
 assert.equal((await f.ask("restore",[{taskId:"a",photoId:p1.id}])).data.code,"PHOTO_NOT_FOUND");
 await f.s.runPurges(f.entry);
 assert.equal(f.server.blobs.has(p1.full),false);
 // The window reloads (its notices are gone): they go now.
 await f.ask("remove","a",p4.id);
 f.s.windowReady(f.entry);
 await f.s.runPurges(f.entry);
 assert.equal(f.server.blobs.has(p4.full),false);
 // The app quits during the window: the next run frees them.
 await f.ask("remove","a",p2.id);
 const next=new PhotoService(f.workspace);next.kick=()=>{};next.scheduleCopies=()=>{};next.schedulePurge=()=>{};next.client=()=>f.client;
 next.mutate=mutateFor(f);f.entry.photos=null;
 next.observe(f.entry,f.lists());
 await next.runPurges(f.entry);
 assert.equal(f.server.blobs.has(p2.full),false);assert.equal(f.server.blobs.has(p2.preview),false);
 // The renderer never says (a reload): a minute after the delete at the latest.
 await next.request("remove",["a",p3.id]);
 assert.deepEqual(await next.runPurges(f.entry),{deleted:0,pending:0});
 for(const rec of f.store.unreferenced())f.store.putUnreferenced({...rec,purgeAfter:Date.now()-1});
 assert.deepEqual(await next.runPurges(f.entry),{deleted:2,pending:0});
 assert.equal(f.server.blobs.has(p3.full),false);
});

// Review fixes for 2.7.0 (#114.6).
test("D1: a task deleted while its photo uploads gets it back with its undo; a gone task's local-only photo stops counting",async t=>{
 const f=service(t);f.app.mutate("task/addTask",[{tid:"a",title:"A"}]);
 // The upload finishes after the task went: parked for the undo, not dropped.
 const [late]=(await f.ask("add","a",[prepared(1)])).data;
 f.app.mutate("task/deleteTask",["a"]);
 await f.s.runQueue(f.entry);
 assert.equal(f.store.getQueue(late.photoId).state,"parked");
 assert.equal(f.store.getQueue(late.photoId).owner.parked,"a");
 // The undo (task/restoreTask from the renderer's snapshot, naming the deleted task) takes it back.
 const restore=f.s.prepare(f.entry,"task/restoreTask",[{tid:"a2",title:"A",photos:[],restoredFrom:"a"}]);
 f.app.mutate("task/restoreTask",restore.args);restore.commit();
 assert.deepEqual(f.store.getQueue(late.photoId).owner,{task:"a2"});
 await f.s.runQueue(f.entry);
 assert.deepEqual(f.task("a2").photos.map(p=>p.id),[late.photoId]);
 // Deleted before its upload ran (seen by a publish): parked the same way.
 const [early]=(await f.ask("add","a2",[prepared(2)])).data;
 f.app.mutate("task/deleteTask",["a2"]);
 f.s.observe(f.entry,f.lists());
 assert.equal(f.store.getQueue(early.photoId).state,"parked");
 assert.deepEqual((await f.ask("states")).data,[]);
 // A photo kept only here (quota) whose task is really gone: out of the counts, dropped after the undo.
 f.app.mutate("task/addTask",[{tid:"b",title:"B"}]);
 f.server.quota=10;
 const [local]=(await f.ask("add","b",[prepared(3)])).data;
 await f.s.runQueue(f.entry);
 assert.equal((await f.ask("usage")).data.localOnly,1);
 f.app.mutate("task/deleteTask",["b"]);f.s.observe(f.entry,f.lists());
 const usage=(await f.ask("usage")).data;
 assert.equal(usage.localOnly,0);assert.equal(usage.count,0);
 f.s.locked(f.entry);
 await f.s.runPurges(f.entry);
 assert.equal(f.store.getQueue(local.photoId),null);assert.equal(f.store.getQueue(early.photoId),null);
});

test("S2: a secret task's queued photo cannot be removed, shown or announced while locked, also once parked",async t=>{
 const f=service(t);
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"s",title:"S",categories:["sec"]}]);
 f.entry.verifiedAt=Date.now();await f.ask("secretSession",true);
 const [up]=(await f.ask("add","s",[prepared(1)])).data;
 f.s.observe(f.entry,f.lists());
 await f.ask("secretSession",false);
 const before=f.events.length;
 assert.equal((await f.ask("remove","s",up.photoId)).data.code,"SECRET_LOCKED");
 assert.equal(f.store.getQueue(up.photoId).state,"queued");
 f.s.kick=PhotoService.prototype.kick;await f.s.runQueue(f.entry);
 assert.equal(f.events.slice(before).some(([topic,data])=>topic==="photo/state"&&data.photoId===up.photoId),false);
 // Parked (its task deleted): still the deleted task's secret.
 f.s.kick=()=>{};
 const [second]=(await (async()=>{f.entry.verifiedAt=Date.now();await f.ask("secretSession",true);const r=await f.ask("add","s",[prepared(2)]);await f.ask("secretSession",false);return r;})()).data;
 f.app.mutate("task/deleteTask",["s"]);f.s.observe(f.entry,f.lists());
 assert.equal(f.store.getQueue(second.photoId).state,"parked");
 assert.equal((await f.ask("image",second.photoId)).data.code,"SECRET_LOCKED");
 assert.throws(()=>f.s.prepare(f.entry,"task/restoreTask",[{tid:"s2",title:"S",restoredFrom:"s"}]),/SECRET_LOCKED/);
});

test("D3: a photo's secret state follows the latest publish (a category made normal again frees it)",async t=>{
 const f=service(t),p=await sealedPhoto(f,1);
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p],categories:["sec"]}]);
 f.s.observe(f.entry,f.lists());
 assert.throws(()=>f.s.prepare(f.entry,"task/addTask",[{tid:"x",title:"X",photos:[{id:p.id}]}]),/SECRET_LOCKED/);
 f.app.mutate("category/updateCategorySecret",["sec",false]);
 f.s.observe(f.entry,f.lists());
 assert.deepEqual(f.s.prepare(f.entry,"task/addTask",[{tid:"x",title:"X",photos:[{id:p.id}]}]).args[0].photos,[p]);
});

test("S3/D2: a purge waits for a pull after the undo, spares a blob a pulled row lists, and keeps the cached files",async t=>{
 const f=service(t),p1=await sealedPhoto(f,1),p2=await sealedPhoto(f,2);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[p1,p2]}]);
 await f.ask("remove","a",p1.id);
 // Offline: no pull after the undo ended, so nothing is judged yet.
 f.workspace.syncEncrypted=async()=>{throw Error("SYNC_UNAVAILABLE");};
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:p1.id}])).data,{deleted:0,pending:2});
 assert.equal(f.server.calls.some(c=>c[0]==="del"),false);
 // The pull brings another device's row that still lists it (a recurring task's done copy).
 f.workspace.syncEncrypted=async()=>{f.app.mutate("task/addTask",[{tid:"elsewhere",title:"A",done:true,photos:[p1]}]);};
 assert.deepEqual(await f.s.runPurges(f.entry),{deleted:0,pending:0});
 assert.equal(f.server.blobs.has(p1.full),true);
 // Not listed anywhere after a pull: only the server copy goes; the cached file stays for repair.
 await f.ask("remove","a",p2.id);
 f.workspace.syncEncrypted=async()=>{};
 assert.deepEqual((await f.ask("purge",[{taskId:"a",photoId:p2.id}])).data,{deleted:2,pending:0});
 assert.equal(f.server.blobs.has(p2.full),false);assert.equal(f.store.hasBlob(p2.full),true);
 // Another device's restore lists it again: the sweep's repair puts it back from here.
 f.app.mutate("task/addTask",[{tid:"restored",title:"A",photos:[p2]}]);
 await f.ask("sweep");
 assert.equal(f.server.blobs.has(p2.full),true);assert.equal(f.server.blobs.has(p2.preview),true);
});

test("D2: during a delete's undo the sweep keeps an expired photo's only original",async t=>{
 const f=service(t),old=await sealedPhoto(f,1,{server:false});
 f.server.blobs.set(old.preview,f.store.readBlob(old.preview));
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[{...old,expired_at:5}],done:true,done_at:f.now()-500*DAY}]);
 f.s.observe(f.entry,f.lists());
 const snapshot=f.task("a").photos.map(p=>({id:p.id}));
 f.app.mutate("task/deleteTask",["a"]);
 f.s.observe(f.entry,f.lists());
 await f.ask("sweep");
 assert.equal(f.store.hasBlob(old.full),true);
 const restore=f.s.prepare(f.entry,"task/restoreTask",[{tid:"a2",title:"A",photos:snapshot}]);
 f.app.mutate("task/restoreTask",restore.args);
 const image=(await f.ask("image",old.id,{variant:"full"})).data;
 assert.equal(image.variant,"full");assert.equal(image.expired,true);assert.equal(image.hasLocalOriginal,true);
});

test("D5: a backup holds every listed preview, also of photos added elsewhere and of expired ones",async t=>{
 const f=service(t),remote=await sealedPhoto(f,1,{cache:false}),expired=await sealedPhoto(f,2,{cache:false});
 f.server.blobs.delete(expired.full);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[remote,{...expired,expired_at:5}],done:true,done_at:f.now()-500*DAY}]);
 assert.equal(f.s.backupSource(f.entry).ids.length,0);
 assert.equal(await f.s.prepareBackup(f.entry),2);
 assert.deepEqual(f.s.backupSource(f.entry).ids.sort(),[remote.preview,expired.preview].sort());
 // The copy pass keeps them too (copy setting off).
 f.store.removeBlob(remote.preview);
 await f.s.runCopies(f.entry);
 assert.equal(f.store.hasBlob(remote.preview),true);
});
