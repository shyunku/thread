const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const copies=require("../public/electron/e2ee/photoCopies");
const blob=require("../public/electron/e2ee/photoBlob");
const {photoFixture,sealedPhoto,image}=require("./photoFixtures.cjs");

// "이 PC에 사본 저장" (#114): plain files only for photos of tasks that are not secret, removed when
// the task turns secret, is deleted or the photo is taken off. Synthetic vault, temp folder.
async function pass(f,folder,enabled=true){
 const plan=copies.planCopies({lists:f.lists(),copies:f.store.copies(),enabled});
 const result=await copies.applyCopies(plan,{folder,store:f.store,plain:async photo=>f.store.hasBlob(photo.full)?
  blob.decryptPhotoBlob({key:photo.key,blobId:photo.full,kind:"full",bytes:f.store.readBlob(photo.full)}):null});
 return {plan,result};
}
const files=folder=>fs.existsSync(folder)?fs.readdirSync(folder).sort():[];
const day=ms=>{const d=new Date(ms);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");};

test("names: task title, the day the photo was added and its place, cleaned for Windows",()=>{
 const at=Date.parse("2026-12-02T03:00:00Z");
 assert.equal(copies.copyFileName("치과 정기 검진",at,1,"image/jpeg"),"치과 정기 검진 "+day(at)+" 1.jpg");
 assert.equal(copies.copyFileName('a/b:c*?"<>|',at,2,"image/png"),"a b c "+day(at)+" 2.png");
 assert.equal(copies.cleanTitle("CON"),"_CON");
 assert.equal(copies.cleanTitle("  ...  "),"사진");
 assert.equal(copies.cleanTitle("끝에 점."),"끝에 점");
 assert.equal(Array.from(copies.cleanTitle("가".repeat(100))).length,60);
});

test("plain files for non-secret tasks; secret, deleted and removed photos lose theirs; off writes nothing new",async t=>{
 const f=photoFixture(t),folder=path.join(f.dir,"Pictures","Thread");
 const a=await sealedPhoto(f,1),b=await sealedPhoto(f,2),s=await sealedPhoto(f,3);
 f.app.mutate("category/createCategory",[{cid:"secret",title:"S",secret:true}]);
 f.app.mutate("category/createCategory",[{cid:"plain",title:"P"}]);
 f.app.mutate("task/addTask",[{tid:"t1",title:"영수증",photos:[a,b],categories:["plain"]}]);
 f.app.mutate("task/addTask",[{tid:"t2",title:"비밀",photos:[s],categories:["secret"]}]);
 await pass(f,folder);
 const d=day(a.added_at);
 assert.deepEqual(files(folder),["영수증 "+d+" 1.jpg","영수증 "+day(b.added_at)+" 2.jpg"]);
 assert.deepEqual(fs.readFileSync(path.join(folder,"영수증 "+d+" 1.jpg")),image(1));
 assert.equal(files(folder).some(name=>name.startsWith("비밀")),false);
 // The task becomes secret: its files go.
 f.app.mutate("task/addTaskCategory",["t1","secret"]);
 await pass(f,folder);
 assert.deepEqual(files(folder),[]);assert.deepEqual(f.store.copies(),[]);
 // Not secret any more: written again.
 f.app.mutate("task/deleteTaskCategory",["t1","secret"]);
 await pass(f,folder);
 assert.equal(files(folder).length,2);
 // Photo taken off, then the task deleted.
 f.app.mutate("task/removeTaskPhoto",["t1",b.id]);
 await pass(f,folder);assert.deepEqual(files(folder),["영수증 "+d+" 1.jpg"]);
 // With the setting off nothing new is written, but removals still happen.
 f.app.mutate("task/addTask",[{tid:"t3",title:"새 할 일",photos:[b]}]);
 const off=await pass(f,folder,false);
 assert.equal(off.plan.write.length,0);
 f.app.mutate("task/deleteTask",["t1"]);
 await pass(f,folder,false);
 assert.deepEqual(files(folder),[]);
});

test("a file the user deleted is not written again; a name in use gets (2), even with the same bytes",async t=>{
 const f=photoFixture(t),folder=path.join(f.dir,"copies");
 const a=await sealedPhoto(f,1),b=await sealedPhoto(f,2,{addedAt:1700000000001});
 f.app.mutate("task/addTask",[{tid:"t1",title:"같은 이름",photos:[a]}]);
 fs.mkdirSync(folder,{recursive:true});
 const name="같은 이름 "+day(a.added_at)+" 1.jpg";
 fs.writeFileSync(path.join(folder,name),"someone else's file");
 await pass(f,folder);
 assert.deepEqual(files(folder),[name,"같은 이름 "+day(a.added_at)+" 1 (2).jpg"].sort());
 assert.equal(fs.readFileSync(path.join(folder,name),"utf8"),"someone else's file");
 // Deleted by the user: stays deleted.
 fs.rmSync(f.store.copies()[0].path);
 await pass(f,folder);
 assert.deepEqual(files(folder),[name]);
 // The same bytes already there (the user's own copy, or records lost in a reinstall): never
 // taken over, so this PC never removes the user's file later (D7).
 f.app.mutate("task/addTask",[{tid:"t2",title:"다른",photos:[b]}]);
 const target=path.join(folder,"다른 "+day(b.added_at)+" 1.jpg");
 fs.writeFileSync(target,image(2));
 await pass(f,folder);
 assert.equal(files(folder).filter(n=>n.startsWith("다른")).length,2);
 assert.notEqual(f.store.copies().find(c=>c.photoId===b.id).path,target);
 // Removal touches only the recorded file.
 f.app.mutate("task/deleteTask",["t2"]);await pass(f,folder);
 assert.deepEqual(files(folder),[name,"다른 "+day(b.added_at)+" 1.jpg"].sort());
 assert.deepEqual(fs.readFileSync(target),image(2));
});

test("a photo two tasks list (a recurring copy) has one file, named after the open task",async t=>{
 const f=photoFixture(t),folder=path.join(f.dir,"c"),shared=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"done-copy",title:"지난 회차",photos:[shared],done:true,done_at:1,created_at:5}]);
 f.app.mutate("task/addTask",[{tid:"open",title:"매일 운동",photos:[shared],created_at:10}]);
 await pass(f,folder);
 assert.deepEqual(files(folder),["매일 운동 "+day(shared.added_at)+" 1.jpg"]);
 const refs=copies.photoRefs(f.lists());
 assert.equal(refs.get(shared.id).tasks.length,2);assert.equal(refs.get(shared.id).task.tid,"open");
});

test("D7: on a file system without hard links (FAT32, exFAT) the copy is written with an exclusive copy",async t=>{
 const f=photoFixture(t),folder=path.join(f.dir,"usb"),a=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"t1",title:"USB",photos:[a]}]);
 const link=fs.linkSync;
 fs.linkSync=()=>{const error=Error("operation not supported");error.code="ENOTSUP";throw error;};
 try{await pass(f,folder);}finally{fs.linkSync=link;}
 assert.deepEqual(files(folder),["USB "+day(a.added_at)+" 1.jpg"]);
 assert.deepEqual(fs.readFileSync(path.join(folder,files(folder)[0])),image(1));
 // An existing name is still never replaced.
 fs.mkdirSync(path.join(f.dir,"x"));fs.writeFileSync(path.join(f.dir,"x","t"),"temp");fs.writeFileSync(path.join(f.dir,"x","u"),"user");
 fs.linkSync=()=>{const error=Error("not supported");error.code="EPERM";throw error;};
 try{assert.equal(copies.placeExclusive(path.join(f.dir,"x","t"),path.join(f.dir,"x","u")),false);}finally{fs.linkSync=link;}
 assert.equal(fs.readFileSync(path.join(f.dir,"x","u"),"utf8"),"user");
});

test("D6: after the folder changes, old files are left alone and the photos are written in the new folder",async t=>{
 const f=photoFixture(t),oldFolder=path.join(f.dir,"old"),newFolder=path.join(f.dir,"new"),a=await sealedPhoto(f,1);
 f.app.mutate("category/createCategory",[{cid:"sec",title:"S",secret:true}]);
 f.app.mutate("task/addTask",[{tid:"t1",title:"폴더",photos:[a]}]);
 const run=async folder=>{
  const plan=copies.planCopies({lists:f.lists(),copies:f.store.copies(),enabled:true,folder});
  return copies.applyCopies(plan,{folder,store:f.store,plain:async photo=>blob.decryptPhotoBlob({key:photo.key,blobId:photo.full,kind:"full",bytes:f.store.readBlob(photo.full)})});
 };
 await run(oldFolder);
 assert.equal(files(oldFolder).length,1);
 // The folder changes: the photo is written there too; the old file and its record are let go.
 assert.deepEqual(await run(newFolder),{written:1,removed:0});
 assert.equal(files(newFolder).length,1);assert.equal(files(oldFolder).length,1);
 assert.equal(path.dirname(f.store.copies()[0].path),newFolder);
 // The task turns secret: only the file in the managed folder goes; the old folder is not touched.
 f.app.mutate("task/addTaskCategory",["t1","sec"]);
 await run(newFolder);
 assert.deepEqual(files(newFolder),[]);assert.equal(files(oldFolder).length,1);
});
