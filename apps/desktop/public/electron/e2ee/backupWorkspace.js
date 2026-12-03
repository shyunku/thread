const fs=require("node:fs"),path=require("node:path"),{randomBytes}=require("node:crypto");
const backup=require("./dataBackup"),{EncryptedStore}=require("./localStore");
const PREFIX="$backup-review-";
function identity(store){
 const value=store.get("recovery","$paired-device")||store.get("recovery","$owner-identity");
 if(!value?.fingerprint)throw Error("IDENTITY_REQUIRED");
 return {vaultId:store.scope().vaultId,genesisFingerprint:value.fingerprint};
}
function target(service,id){
 if(typeof id!=="string"||!/^[a-f0-9]{32}$/.test(id))throw Error("INVALID_BACKUP_ID");
 return path.join(service.runtime().baseDirectory,"backup-reviews",id+".db");
}
function reviews(service,store,input){
 const marker=store.get("recovery",PREFIX+input.id);
 if(!marker)throw Error("BACKUP_NOT_FOUND");
 let db;
 try{
  db=new EncryptedStore({filename:target(service,input.id),key:marker.key,scope:store.scope()});
  const imported=db.get("recovery","$imported-backup");if(!imported||imported.status!=="REVIEW_REQUIRED")throw Error("BACKUP_INCOMPLETE");
  let after=input.after||"";if(typeof after!=="string"||after.length>256)throw Error("INVALID_BACKUP_CURSOR");
  // Record rows only; photo parts (schema 2, #114) sort after them.
  if(after<"backup-record-")after="backup-record-";
  const rows=db.entries("recovery",after,50),items=[];let ended=false;
  for(const row of rows){
   const record=row.value;
   if(!row.id.startsWith("backup-record-")){ended=true;break;}
   if(!["confirmed","visible"].includes(record.bucket)||record.id.startsWith("$"))continue;
   const canonical=record.value?.fields?.length===1&&record.value.fields[0].slot===0?record.value.fields[0].value:null;
   const fields=canonical?.fields;
   if(!fields||typeof fields!=="object")continue;
   // Never return identity, outbox signatures, key material, or arbitrary metadata.
   const content={};
   for(const name of ["title","memo"])if(typeof fields[name]==="string")content[name]=fields[name].slice(0,10000);
   items.push({id:row.id,bucket:record.bucket,content,deleted:record.value.deleted===true});
  }
  return {items,next:!ended&&rows.length===50?rows.at(-1).id:null,count:imported.count};
 }finally{db?.close();marker.key.fill(0);}
}
// Removes an imported backup's review copy (its decrypted-for-review database, encrypted with its
// own key) and its marker: after it was added (apply) or when it is let go (discard).
function removeReview(service,store,id){
 const file=target(service,id);
 for(const suffix of ["-wal","-shm",""])fs.rmSync(file+suffix,{force:true});
 store.delete("recovery",PREFIX+id);
}
async function execute(service,action,input={}){
 if(!["code","last","export","restore","list","review","apply","discard"].includes(action))throw Error("INVALID_BACKUP_ACTION");
 if(service.busy)throw Error("VAULT_BUSY");
 const entry=service.context(),generation=service.generation,store=entry.controller.use(value=>value);
 const ready=()=>{if(service.active!==entry||service.generation!==generation||entry.abort.signal.aborted)throw Error("VAULT_SESSION_CHANGED");entry.controller.use(()=>{});};
 service.busy=true;
 try{
  if(action==="code")return backup.newBackupCode();
  if(action==="last")return store.get("recovery","$last-backup")||null;
  if(action==="list"){
   const result=[];let after="";
   for(;;){const rows=store.entries("recovery",after,256);for(const row of rows)if(row.id.startsWith(PREFIX))result.push({id:row.id.slice(PREFIX.length),phase:row.value.phase});if(rows.length<256)return result;after=rows.at(-1).id;}
  }
  if(action==="review")return reviews(service,store,input);
  // Letting an imported backup go (it is only a copy waiting to be added): no check needed.
  if(action==="discard"){
   if(!store.get("recovery",PREFIX+input.id))throw Error("BACKUP_NOT_FOUND");
   removeReview(service,store,input.id);return {phase:"DISCARDED"};
  }
  if(input.confirmed!==true)throw Error("BACKUP_CONSENT_REQUIRED");
  if(input.method==="os"){if(!await service.runtime().osAuth.verify(service.runtime().getWindow()))throw Error("AUTH_CANCELLED");}
  else if(input.method==="password"){const opened=await entry.vault.openWithPassword(input.password);opened.close();}
  else throw Error("AUTH_REQUIRED");
  ready();const scope=identity(store),dialog=service.runtime().dialog||require("electron").dialog;
  if(action==="apply"){
   if(!entry.applicationActive)throw Error("E2EE_APPLICATION_REQUIRED");
   const marker=store.get("recovery",PREFIX+input.id),meta=store.get("confirmed","$sync-state");
   // Added before (its review copy is gone): the same answer again.
   const prior=typeof input.id==="string"?store.get("recovery","$restored-backup-copies-"+input.id):null;
   if(!marker&&prior)return prior;
   if(!marker||!meta)throw Error("BACKUP_NOT_READY");
   let source,applied=null;
   try{
    source=new EncryptedStore({filename:target(service,input.id),key:marker.key,scope:store.scope()});
    const imported=source.get("recovery","$imported-backup");
    if(imported?.status!=="REVIEW_REQUIRED"||imported.source.vaultId!==scope.vaultId||imported.source.genesisFingerprint!==scope.genesisFingerprint)throw Error("BACKUP_SCOPE_MISMATCH");
    const replica=new (require("./replica").EncryptedReplica)(store,meta.scope,{initialize:false});
    const restored=require("./backupCopies").restoreCopies(replica,source,input.id);
    // The backup's photo blobs back into this PC's cache (#114); the photo sweep uploads what the
    // server is missing, never an expired photo's full image.
    let photos=0;
    try{photos=await require("./photoBackup").restorePhotos(source,service.photoService().storeFor(entry));}catch{}
    const sweepSoon=setTimeout(()=>{try{void service.photoService().maybeSweep(entry,true)?.catch(()=>{});}catch{}},1000);sweepSoon.unref?.();
    applied=photos?{...restored,photos}:restored;
   }finally{source?.close();marker.key.fill(0);}
   // Added: the review copy is not needed any more (D8). The added rows stay recorded by id.
   try{removeReview(service,store,input.id);}catch{}
   return applied;
  }
  if(action==="export"){
   const result=await dialog.showSaveDialog(service.runtime().getWindow(),{defaultPath:"Thread.threadbackup",filters:[{name:"Encrypted Thread backup",extensions:["threadbackup"]}]});ready();
   if(result.canceled)return null;
   // With the photos this PC has for the listed tasks (#114), every listed preview fetched first.
   await service.photoService?.().prepareBackup(entry);ready();
   const photos=service.photoService?.().backupSource(entry);
   const resultData=await backup.exportBackup({store,scope,filename:result.filePath,code:input.code,photos});ready();
   store.put("recovery","$last-backup",{at:Date.now(),count:resultData.count});
   return {phase:"EXPORTED",count:resultData.count,photosLeftOut:resultData.photosLeftOut||0};
  }
  const result=await dialog.showOpenDialog(service.runtime().getWindow(),{properties:["openFile"],filters:[{name:"Encrypted Thread backup",extensions:["threadbackup"]}]});ready();
  if(result.canceled)return null;
  const id=randomBytes(16).toString("hex"),key=randomBytes(32),destination=target(service,id);
  try{
   fs.mkdirSync(path.dirname(destination),{recursive:true,mode:0o700});
   // Keep the wrapping key even if a lock arrives immediately after restore.
   // This record is encrypted by the active vault and is never sent to renderer.
   store.put("recovery",PREFIX+id,{phase:"STAGED",key});
   const imported=await backup.restoreBackup({filename:result.filePaths[0],destination,code:input.code,scope,localKey:key,storeScope:store.scope()});
   ready();store.put("recovery",PREFIX+id,{phase:"REVIEW_REQUIRED",key});
   return {phase:"REVIEW_REQUIRED",id,count:imported.count};
  }finally{key.fill(0);}
 }finally{input.password=undefined;input.code=undefined;service.busy=false;}
}
module.exports={execute,reviews,removeReview};
