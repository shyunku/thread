const {test}=require("node:test"),assert=require("node:assert/strict");
const sweep=require("../public/electron/e2ee/photoSweep");
const blob=require("../public/electron/e2ee/photoBlob");
const {photoFixture,sealedPhoto,image,DAY}=require("./photoFixtures.cjs");

// The photo sweeps (#114): expiry after a year done (and its reverse), unreferenced blobs after
// 30 days, repairs, the local cache. Synthetic vault, fake server.
const run=(f,extra={})=>sweep.runSweep({lists:f.lists,queue:()=>f.store.queue(),store:f.store,client:f.client,mutate:f.mutate,now:f.now,canWrite:true,...extra});
const puts=f=>f.server.calls.filter(c=>c[0]==="put").map(c=>c[1]);

test("a photo of a task done over a year: rows marked, full image removed, preview and local original kept",async t=>{
 const f=photoFixture(t),old=await sealedPhoto(f,1),recent=await sealedPhoto(f,2);
 f.app.mutate("task/addTask",[{tid:"old",title:"Old",photos:[old]}]);
 f.app.mutate("task/updateTaskDone",["old",true,f.now()-400*DAY]);
 f.app.mutate("task/addTask",[{tid:"recent",title:"Recent",photos:[recent]}]);
 f.app.mutate("task/updateTaskDone",["recent",true,f.now()-300*DAY]);
 const result=await run(f);
 assert.equal(result.expired,1);
 assert.equal(f.task("old").photos[0].expired_at,f.now());
 assert.equal(f.server.blobs.has(old.full),false);assert.equal(f.server.blobs.has(old.preview),true);
 assert.equal(f.store.hasBlob(old.full),true);
 assert.equal(f.task("recent").photos[0].expired_at,undefined);assert.equal(f.server.blobs.has(recent.full),true);
 // Still done over a year: never uploaded again, also with the original here.
 f.server.calls.length=0;f.tick(2*DAY);
 await run(f);
 assert.deepEqual(puts(f),[]);assert.equal(f.server.blobs.has(old.full),false);
 assert.equal(sweep.sweepDue(f.store.meta(),f.now()),false);
 assert.equal(sweep.sweepDue(f.store.meta(),f.now()+DAY),true);
});

test("a recurring task (or a copy) still open keeps the shared full image",async t=>{
 const f=photoFixture(t),shared=await sealedPhoto(f,1);
 f.app.mutate("task/addTask",[{tid:"open",title:"Open",photos:[shared]}]);
 f.app.mutate("task/addTask",[{tid:"done",title:"Done copy",photos:[shared],done:true,done_at:f.now()-500*DAY}]);
 await run(f);
 assert.equal(f.task("done").photos[0].expired_at,undefined);
 assert.equal(f.server.blobs.has(shared.full),true);
});

test("not done any more: the original here goes up as a new blob and the rows point to it; without one it stays expired",async t=>{
 const f=photoFixture(t),here=await sealedPhoto(f,1),away=await sealedPhoto(f,2,{cache:false});
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[here,away]}]);
 f.app.mutate("task/updateTaskDone",["a",true,f.now()-400*DAY]);
 await run(f);
 assert.deepEqual(f.task("a").photos.map(p=>!!p.expired_at),[true,true]);
 f.app.mutate("task/updateTaskDone",["a",false]);
 f.tick(DAY);
 const result=await run(f);
 assert.equal(result.reuploaded,1);
 const [back,still]=f.task("a").photos;
 assert.notEqual(back.full,here.full);assert.equal(back.expired_at,undefined);assert.equal(back.key,here.key);
 assert.deepEqual(await blob.decryptPhotoBlob({key:back.key,blobId:back.full,kind:"full",bytes:f.server.blobs.get(back.full)}),image(1));
 assert.equal(f.server.blobs.has(here.full),false);
 assert.equal(still.expired_at>0,true);assert.equal(f.server.blobs.has(still.full),false);
 // The old local file goes with the cache sweep, the new one stays.
 assert.equal(f.store.hasBlob(here.full),false);assert.equal(f.store.hasBlob(back.full),true);
});

test("an unreferenced blob is deleted 30 days after this PC first saw it; a referenced or queued one never",async t=>{
 const f=photoFixture(t),listed=await sealedPhoto(f,1),loose=await sealedPhoto(f,2,{cache:false});
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[listed]}]);
 f.store.putQueue({photoId:blob.newBlobId(),owner:{task:"a"},key:listed.key,state:"quota",meta:{},preview:{blobId:"a".repeat(32)},full:{blobId:"b".repeat(32)},uploaded:{preview:true,full:false}});
 f.server.blobs.set("a".repeat(32),Buffer.from("queued preview"));
 await run(f);
 assert.deepEqual(f.store.unreferenced().map(r=>r.blobId).sort(),[loose.full,loose.preview].sort());
 f.tick(29*DAY);await run(f);
 assert.equal(f.server.blobs.has(loose.full),true);
 f.tick(DAY);await run(f);
 assert.equal(f.server.blobs.has(loose.full),false);assert.equal(f.server.blobs.has(loose.preview),false);
 assert.deepEqual(f.store.unreferenced(),[]);
 assert.equal(f.server.blobs.has(listed.full),true);assert.equal(f.server.blobs.has("a".repeat(32)),true);
 // A photo taken off and put back (an undo) before the 30 days is no longer tracked.
 f.app.mutate("task/removeTaskPhoto",["a",listed.id]);f.tick(DAY);await run(f);
 assert.equal(f.store.unreferenced().length,2);
 f.app.mutate("task/addTaskPhotos",["a",[listed]]);f.tick(DAY);await run(f);
 assert.deepEqual(f.store.unreferenced(),[]);
});

test("repair: a listed blob the server lost goes up again from the cache with the same id; an expired full never",async t=>{
 const f=photoFixture(t),lost=await sealedPhoto(f,1,{server:false}),expired=await sealedPhoto(f,2,{server:false});
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[lost]}]);
 f.app.mutate("task/addTask",[{tid:"b",title:"B",photos:[{...expired,expired_at:f.now()-DAY}],done:true,done_at:f.now()-500*DAY}]);
 const result=await run(f);
 assert.equal(result.repaired,3);
 assert.deepEqual(f.server.blobs.get(lost.full),f.store.readBlob(lost.full));
 assert.equal(f.server.blobs.has(expired.preview),true);assert.equal(f.server.blobs.has(expired.full),false);
});

test("the cache keeps listed and queued blobs and expired originals; a read-only device only cleans its cache",async t=>{
 const f=photoFixture(t),listed=await sealedPhoto(f,1),gone=await sealedPhoto(f,2);
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[listed]}]);
 f.server.calls.length=0;
 const result=await run(f,{canWrite:false});
 assert.deepEqual(f.server.calls,[]);
 assert.equal(result.cacheRemoved,2);
 assert.equal(f.store.hasBlob(listed.full),true);assert.equal(f.store.hasBlob(gone.full),false);
 assert.equal(f.server.blobs.has(gone.full),true);
});

test("Clock: with this PC's clock more than a day off the server's, the sweep deletes nothing by age",async t=>{
 const f=photoFixture(t),old=await sealedPhoto(f,1),loose=await sealedPhoto(f,2,{cache:false});
 f.app.mutate("task/addTask",[{tid:"old",title:"Old",photos:[old],done:true,done_at:f.now()-400*DAY}]);
 f.store.putUnreferenced({blobId:loose.full,firstSeen:f.now()-40*DAY});
 // The PC's clock runs two days ahead of the server.
 f.server.clock=()=>f.now()-2*DAY;
 const skewed=await run(f);
 assert.equal(skewed.clockSkew,true);assert.equal(skewed.expired,0);assert.equal(skewed.deleted,0);
 assert.equal(f.task("old").photos[0].expired_at,undefined);
 assert.equal(f.server.blobs.has(old.full),true);assert.equal(f.server.blobs.has(loose.full),true);
 // Without a server time at all, the same.
 f.server.clock=()=>NaN;
 assert.equal((await run(f)).deleted,0);
 // Agreeing clocks: the deletions happen.
 f.server.clock=()=>f.now()+60000;
 const fine=await run(f);
 assert.equal(fine.expired,1);assert.equal(f.server.blobs.has(old.full),false);assert.equal(f.server.blobs.has(loose.full),false);
});
