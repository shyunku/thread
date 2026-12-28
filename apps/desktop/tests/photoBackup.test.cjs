const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const sodium=require("libsodium-wrappers"),{randomBytes}=require("node:crypto");
const p=require("../public/electron/e2ee/protocol");
const backup=require("../public/electron/e2ee/dataBackup"),{restoreCopies}=require("../public/electron/e2ee/backupCopies");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {backupPhotos,restorePhotos}=require("../public/electron/e2ee/photoBackup");
const {parseCode}=require("../public/electron/e2ee/recoveryFile");
const sweep=require("../public/electron/e2ee/photoSweep");
const {photoFixture,sealedPhoto,DAY}=require("./photoFixtures.cjs");

// Data backups with photos (#114, schema 2): the photos this PC has go inside the archive,
// sealed again; a restore puts them back in the cache, re-attaches them to the restored tasks and
// the sweep uploads what the server lacks, never an expired photo's full image. Schema 1
// archives (PC 2.6.x) still restore. Synthetic vaults and codes only.
const scope={vaultId:"vault",genesisFingerprint:"a".repeat(64)};
const storeScope={environment:"development",accountId:"fixture",vaultId:"vault"};
async function exported(t){
 const f=photoFixture(t);
 const normal=await sealedPhoto(f,1),expired=await sealedPhoto(f,2),remote=await sealedPhoto(f,3,{cache:false});
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos:[normal,remote]}]);
 f.app.mutate("task/addTask",[{tid:"b",title:"B",photos:[{...expired,expired_at:f.now()-DAY}],done:true,done_at:f.now()-500*DAY}]);
 const code=backup.newBackupCode(),filename=path.join(f.dir,"x.threadbackup");
 const photos=backupPhotos(f.lists(),f.store);
 assert.deepEqual(photos.ids.sort(),[normal.full,normal.preview,expired.full,expired.preview].sort());
 const result=await backup.exportBackup({store:f.db,filename,code,scope,photos});
 assert.equal(result.photos,4);
 return {f,code,filename,normal,expired,remote};
}
function restoreInto(t,e,name="review.db"){
 const destination=path.join(e.f.dir,name),key=Buffer.alloc(32,8);
 return backup.restoreBackup({filename:e.filename,destination,code:e.code,scope,localKey:key,storeScope}).then(result=>{
  const source=new EncryptedStore({filename:destination,key,scope:storeScope});
  t.after(()=>{try{source.close();}catch{}});
  return {result,source};
 });
}

test("schema 2 export holds the cached photo blobs sealed; restore keeps them in parts for review",async t=>{
 const e=await exported(t),raw=fs.readFileSync(e.filename);
 assert.equal(raw.includes(e.f.store.readBlob(e.normal.full).subarray(30,60)),false);
 assert.equal(raw.includes(Buffer.from("SYNTHETIC")),false);
 const {result,source}=await restoreInto(t,e);
 assert.equal(result.status,"REVIEW_REQUIRED");
 assert.equal(source.get("recovery","$imported-backup").photos,4);
 assert.deepEqual(backup.backupPhotoIds(source).sort(),[e.normal.full,e.normal.preview,e.expired.full,e.expired.preview].sort());
 assert.deepEqual(backup.backupPhoto(source,e.normal.full),e.f.store.readBlob(e.normal.full));
 source.close();
});

test("restore re-attaches photos, refills the cache and uploads only what is not expired",async t=>{
 const e=await exported(t),{source}=await restoreInto(t,e);
 const g=photoFixture(t);
 const copied=restoreCopies(g.app.replica,source,"b".repeat(32));
 assert.equal(copied.phase,"COPIES_QUEUED");
 const tasks=g.lists().tasks,a=tasks.find(x=>x.title==="A"),b=tasks.find(x=>x.title==="B");
 assert.deepEqual(a.photos,[e.normal,e.remote]);
 assert.equal(b.photos[0].expired_at>0,true);
 assert.equal(await restorePhotos(source,g.store),4);
 assert.equal(await restorePhotos(source,g.store),0);
 assert.deepEqual(g.store.readBlob(e.normal.full),e.f.store.readBlob(e.normal.full));
 // The server lost everything: the sweep puts back the listed, not expired blobs from the cache.
 await sweep.runSweep({lists:g.lists,queue:()=>g.store.queue(),store:g.store,client:g.client,mutate:g.mutate,now:g.now,canWrite:true});
 assert.deepEqual([...g.server.blobs.keys()].sort(),[e.normal.full,e.normal.preview,e.expired.preview].sort());
 assert.equal(g.server.blobs.has(e.expired.full),false);
 // The expired original stays on this PC (shown in the viewer as "이 PC의 원본").
 assert.equal(g.store.hasBlob(e.expired.full),true);
 source.close();
});

test("a blob that does not open with its photo's key is not taken into the cache",async t=>{
 const e=await exported(t),{source}=await restoreInto(t,e),g=photoFixture(t);
 const id=e.normal.full,head=source.get("recovery",backup.PHOTO_PREFIX+id);
 const part=Buffer.from(source.get("recovery",backup.PHOTO_PREFIX+id+"-00"));part[40]^=1;
 source.put("recovery",backup.PHOTO_PREFIX+id+"-00",part);
 assert.equal(head.parts,1);
 assert.equal(await restorePhotos(source,g.store),3);
 assert.equal(g.store.hasBlob(id),false);
 source.close();
});

test("photo frames out of order or cut are refused; a schema 1 archive (PC 2.6.x) still restores",async t=>{
 const e=await exported(t),original=fs.readFileSync(e.filename),magic=Buffer.from("THREAD-BACKUP\x01","binary").length;
 const frames=[];for(let i=magic;i<original.length;){const n=original.readUInt32BE(i);frames.push(original.subarray(i,i+n+4));i+=n+4;}
 const swapped=[...frames],n=swapped.length;[swapped[n-2],swapped[n-3]]=[swapped[n-3],swapped[n-2]];
 fs.writeFileSync(e.filename,Buffer.concat([original.subarray(0,magic),...swapped]));
 await assert.rejects(restoreInto(t,e,"swapped.db"),/RESTORE_FAILED/);
 fs.writeFileSync(e.filename,Buffer.concat([original.subarray(0,magic),...frames.slice(0,-2),frames.at(-1)]));
 await assert.rejects(restoreInto(t,e,"cut.db"),/RESTORE_FAILED/);
 // A schema 1 archive as PC 2.6.x wrote it.
 await sodium.ready;
 const code=backup.newBackupCode(),header={schema:1,kind:"thread-encrypted-backup",...scope,id:randomBytes(16).toString("hex")};
 const secret=parseCode(code),key=p.derive(secret,"data-backup",header);secret.fill(0);
 const seal=(index,value)=>{const nonce=randomBytes(24);return p.encode({nonce,ciphertext:Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(p.encode(value),p.encode([p.SUITE,"data-backup",header,index]),null,nonce,key))});};
 const frame=bytes=>{const size=Buffer.alloc(4);size.writeUInt32BE(bytes.length);return Buffer.concat([size,bytes]);};
 const old=path.join(e.f.dir,"old.threadbackup");
 fs.writeFileSync(old,Buffer.concat([Buffer.from("THREAD-BACKUP\x01","binary"),frame(p.encode(header)),
  frame(seal(0,{kind:"record",bucket:"confirmed",id:"task-1",value:{title:"old"}})),frame(seal(1,{kind:"complete",count:1}))]));
 const destination=path.join(e.f.dir,"old.db"),local=Buffer.alloc(32,9);
 const result=await backup.restoreBackup({filename:old,destination,code,scope,localKey:local,storeScope});
 assert.equal(result.count,1);
 const db=new EncryptedStore({filename:destination,key:local,scope:storeScope});
 try{assert.equal(db.get("recovery","$imported-backup").photos,undefined);assert.deepEqual(backup.backupPhotoIds(db),[]);}finally{db.close();}
});

test("D4: photos past the backup's limits are left out and counted; the rest restores",async t=>{
 const f=photoFixture(t),photos=[];
 for(let n=1;n<=3;n++)photos.push(await sealedPhoto(f,n));
 f.app.mutate("task/addTask",[{tid:"a",title:"A",photos}]);
 const code=backup.newBackupCode(),filename=path.join(f.dir,"limited.threadbackup");
 const result=await backup.exportBackup({store:f.db,filename,code,scope,photos:backupPhotos(f.lists(),f.store),limits:{maxPhotoFrames:3}});
 assert.equal(result.photos,3);
 assert.equal(result.photosLeftOut>=1&&result.photosLeftOut<=3,true);
 const destination=path.join(f.dir,"limited.db"),key=Buffer.alloc(32,8);
 await backup.restoreBackup({filename,destination,code,scope,localKey:key,storeScope});
 const db=new EncryptedStore({filename:destination,key,scope:storeScope});
 try{assert.equal(backup.backupPhotoIds(db).length,3);}finally{db.close();}
 // A size limit: nothing past it, never a failed backup.
 // Counted from a backup without photos: which blobs went into the one above depends on their random ids.
 const bare=path.join(f.dir,"bare.threadbackup");await backup.exportBackup({store:f.db,filename:bare,code,scope});
 const small=await backup.exportBackup({store:f.db,filename:path.join(f.dir,"small.threadbackup"),code,scope,photos:backupPhotos(f.lists(),f.store),
  limits:{maxFile:fs.statSync(bare).size}});
 assert.equal(small.photosLeftOut,3);
});
