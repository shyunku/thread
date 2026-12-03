// Main-process only. Imports are recovery copies, never a live replica cutover.
const fs=require("node:fs"),path=require("node:path");
const {randomBytes,createHash}=require("node:crypto");
const sodium=require("libsodium-wrappers"),p=require("./protocol");
const {formatCode,parseCode}=require("./recoveryFile");
const {EncryptedStore}=require("./localStore");
const MAGIC=Buffer.from("THREAD-BACKUP\x01","binary");
const BUCKETS=["confirmed","visible","outbox","recovery","search"];
// Schema 2 (#114, PC 2.7.0) adds the photos this PC has: encrypted photo blobs (as the server
// stores them, already sealed with their own keys) in parts after the records, each part sealed
// again like a record. Schema 1 backups restore as before; PC 2.6.x cannot read schema 2.
const SCHEMA=2,MAX_FILE=2*1024*1024*1024,MAX_RECORDS=100000,PHOTO_PART=768*1024,MAX_PHOTO_FRAMES=8192;
const PHOTO_PREFIX="photo-blob-";
function check(ok,code="INVALID_DATA_BACKUP"){if(!ok)throw Error(code);}
function scope(value){
 check(value&&Object.keys(value).length===2&&typeof value.vaultId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value.vaultId)&&
  typeof value.genesisFingerprint==="string"&&/^[a-f0-9]{64}$/.test(value.genesisFingerprint),"INVALID_BACKUP_SCOPE");
 return value;
}
function location(filename){check(typeof filename==="string"&&path.isAbsolute(filename),"INVALID_BACKUP_PATH");}
function tempFor(filename){return path.join(path.dirname(filename),".thread-backup-"+randomBytes(16).toString("hex"));}
function newBackupCode(){const secret=randomBytes(32);try{return formatCode(secret);}finally{secret.fill(0);}}
function archiveKey(code,header){const secret=parseCode(code);try{return p.derive(secret,"data-backup",header);}finally{secret.fill(0);}}
function aad(header,index){return p.encode([p.SUITE,"data-backup",header,index]);}
function encrypt(key,header,index,value){
 const plain=p.encode(value),nonce=randomBytes(24);
 try{return p.encode({nonce,ciphertext:Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain,aad(header,index),null,nonce,key))});}
 finally{plain.fill(0);}
}
function decrypt(key,header,index,raw){
 const envelope=p.decode(raw);
 check(envelope&&Object.keys(envelope).length===2&&Buffer.isBuffer(envelope.nonce)&&envelope.nonce.length===24&&Buffer.isBuffer(envelope.ciphertext)&&envelope.ciphertext.length>=16);
 let plain;
 try{
  plain=Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,envelope.ciphertext,aad(header,index),envelope.nonce,key));
  return p.decode(plain);
 }finally{plain?.fill(0);}
}
function writeAll(fd,bytes){let offset=0;while(offset<bytes.length){const n=fs.writeSync(fd,bytes,offset,bytes.length-offset);check(n>0,"BACKUP_WRITE_FAILED");offset+=n;}}
function writeFrame(fd,bytes){check(bytes.length<=p.MAX_BYTES);const size=Buffer.alloc(4);size.writeUInt32BE(bytes.length);writeAll(fd,size);writeAll(fd,bytes);return size.length+bytes.length;}
function reader(fd,size){
 let offset=0;
 const take=n=>{
  check(Number.isInteger(n)&&n>=0&&n<=p.MAX_BYTES&&offset+n<=size);
  const bytes=Buffer.alloc(n);let done=0;
  while(done<n){const count=fs.readSync(fd,bytes,done,n-done,offset+done);check(count>0);done+=count;}
  offset+=n;return bytes;
 };
 return {take,frame:()=>{const n=take(4).readUInt32BE();check(n>0);return take(n);},ended:()=>offset===size};
}
function publish(temp,destination){
 // Same-directory hard link is atomic and fails if the destination exists.
 // renameSync would overwrite an existing export on some platforms.
 fs.linkSync(temp,destination);fs.unlinkSync(temp);
}
function removeOwned(temp){for(const suffix of ["-wal","-shm",""]){try{fs.unlinkSync(temp+suffix);}catch(e){if(e.code!=="ENOENT")throw e;}}}

// photos: {ids:[blob id], read(id) -> Buffer, photoOf?: Map blob id -> photo id}
// (photoBackup.backupPhotos), or none. Photos past the limits (MAX_PHOTO_FRAMES parts, MAX_FILE
// bytes) are left out, never the whole backup: the answer counts them (photosLeftOut). limits
// lowers them for tests.
const PART_OVERHEAD=512,END_RESERVE=4096;
async function exportBackup({store,filename,code,scope:expected,photos,limits={}}){
 const maxFile=Math.min(MAX_FILE,limits.maxFile??MAX_FILE),maxFrames=Math.min(MAX_PHOTO_FRAMES,limits.maxPhotoFrames??MAX_PHOTO_FRAMES);
 await sodium.ready;location(filename);scope(expected);
 check(store.scope().vaultId===expected.vaultId,"BACKUP_SCOPE_MISMATCH");
 const header={schema:SCHEMA,kind:"thread-encrypted-backup",...expected,id:randomBytes(16).toString("hex")};
 const key=archiveKey(code,header),temp=tempFor(filename);let fd,owned=false;
 try{
  fd=fs.openSync(temp,"wx",0o600);owned=true;writeAll(fd,MAGIC);
  let bytes=MAGIC.length+writeFrame(fd,p.encode(header)),count=0;
  // Synchronous read transaction pins all buckets to one checkpoint, without
  // collecting the entire vault in RAM. No async callback inside SQLite.
  store.transaction(db=>{
   for(const bucket of BUCKETS){
    let after="";
    for(;;){
     const rows=db.entries(bucket,after,64);
     for(const row of rows){
      check(count<MAX_RECORDS,"BACKUP_LIMIT");
      const encrypted=encrypt(key,header,count,{kind:"record",bucket,id:row.id,value:row.value});
      check(bytes+4+encrypted.length<=MAX_FILE,"BACKUP_LIMIT");
      bytes+=writeFrame(fd,encrypted);count++;after=row.id;
     }
     if(rows.length<64)break;
    }
   }
  });
  // Photo blobs: a blob in parts, in id order. A blob that cannot be read now is left out; one
  // that would pass the limits is left out and counted (by photo).
  let frames=0,photoCount=0;const leftOut=new Set();
  check(bytes<=maxFile,"BACKUP_LIMIT");
  for(const blobId of [...new Set(photos?.ids||[])].filter(id=>/^[0-9a-f]{32}$/.test(id)).sort()){
   let data;try{data=photos.read(blobId);}catch{continue;}
   if(!Buffer.isBuffer(data)||!data.length||data.length>8*1024*1024)continue;
   const parts=Math.ceil(data.length/PHOTO_PART);
   if(frames+parts>maxFrames||bytes+data.length+parts*PART_OVERHEAD+END_RESERVE>maxFile){leftOut.add(photos.photoOf?.get(blobId)??blobId);continue;}
   for(let part=0;part<parts;part++){
    const encrypted=encrypt(key,header,count+frames,{kind:"photo",blobId,part,parts,bytes:data.subarray(part*PHOTO_PART,(part+1)*PHOTO_PART)});
    bytes+=writeFrame(fd,encrypted);frames++;
   }
   photoCount++;
  }
  const end=encrypt(key,header,count+frames,{kind:"complete",count,photos:frames});
  check(bytes+4+end.length<=MAX_FILE,"BACKUP_LIMIT");writeFrame(fd,end);
  fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  publish(temp,filename);owned=false;return {id:header.id,count,photos:photoCount,photosLeftOut:leftOut.size};
 }catch(error){
  if(["BACKUP_LIMIT","VAULT_LOCKED","ENCODING_SIZE"].includes(error.message))throw error;
  throw Error(error.code==="EEXIST"?"BACKUP_TARGET_EXISTS":"BACKUP_EXPORT_FAILED");
 }finally{key.fill(0);if(fd!==undefined)fs.closeSync(fd);if(owned)fs.unlinkSync(temp);}
}

async function restoreBackup({filename,destination,code,scope:expected,localKey,storeScope}){
 await sodium.ready;location(filename);location(destination);scope(expected);
 check(storeScope?.vaultId===expected.vaultId,"BACKUP_SCOPE_MISMATCH");
 check(Buffer.isBuffer(localKey)&&localKey.length===32,"INVALID_LDK");
 const tempDirectory=tempFor(destination),temp=path.join(tempDirectory,"recovery.db");let input,db,key,owned=false;
 try{
  const stat=fs.lstatSync(filename);
  check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size>MAGIC.length&&stat.size<=MAX_FILE);
  input=fs.openSync(filename,"r");
  const read=reader(input,stat.size);check(read.take(MAGIC.length).equals(MAGIC));
  const header=p.decode(read.frame());
  check(header&&Object.keys(header).length===5&&[1,2].includes(header.schema)&&header.kind==="thread-encrypted-backup"&&/^[a-f0-9]{32}$/.test(header.id));
  check(header.vaultId===expected.vaultId&&header.genesisFingerprint===expected.genesisFingerprint,"BACKUP_SCOPE_MISMATCH");
  key=archiveKey(code,header);
  // Validate the first encrypted frame before creating any output.
  let count=0,value=decrypt(key,header,0,read.frame()),lastBucket=-1,lastId="",lastPhoto="";
  fs.mkdirSync(tempDirectory,{mode:0o700});owned=true;
  db=new EncryptedStore({filename:temp,key:localKey,scope:storeScope,create:true});
  db.transaction(store=>{
   while(value.kind==="record"){
    const bucket=BUCKETS.indexOf(value.bucket);
    check(Object.keys(value).length===4&&bucket>=0&&bucket>=lastBucket&&typeof value.id==="string"&&value.id.length>0&&value.id.length<=256&&count<MAX_RECORDS);
    check(bucket>lastBucket||Buffer.compare(Buffer.from(value.id),Buffer.from(lastId))>0);
    const id=createHash("sha256").update(p.encode([value.bucket,value.id])).digest("hex");
    // Original device IDs/counters/keys remain recovery data. Reusing them as
    // an active identity would risk replay and counter rollback.
    store.put("recovery","backup-record-"+id,{bucket:value.bucket,id:value.id,value:value.value});
    lastBucket=bucket;lastId=value.id;count++;
    value=decrypt(key,header,count,read.frame());
   }
   // Schema 2: photo blob parts, each blob's parts in order, blobs in id order.
   let frames=0,photoCount=0,blob=null;
   while(header.schema===2&&value.kind==="photo"){
    check(Object.keys(value).length===5&&typeof value.blobId==="string"&&/^[0-9a-f]{32}$/.test(value.blobId)&&frames<MAX_PHOTO_FRAMES);
    check(Number.isSafeInteger(value.parts)&&value.parts>=1&&value.parts<=Math.ceil(8*1024*1024/PHOTO_PART)&&Number.isSafeInteger(value.part)&&value.part>=0&&value.part<value.parts);
    check(Buffer.isBuffer(value.bytes)&&value.bytes.length>=1&&value.bytes.length<=PHOTO_PART&&(value.part===value.parts-1||value.bytes.length===PHOTO_PART));
    if(value.part===0){check(!blob&&(!lastPhoto||value.blobId>lastPhoto));blob={id:value.blobId,parts:value.parts,size:0};}
    else check(blob&&blob.id===value.blobId&&blob.parts===value.parts&&value.part===blob.next);
    store.put("recovery",PHOTO_PREFIX+value.blobId+"-"+String(value.part).padStart(2,"0"),value.bytes);
    blob.size+=value.bytes.length;blob.next=value.part+1;
    if(blob.next===blob.parts){store.put("recovery",PHOTO_PREFIX+value.blobId,{parts:blob.parts,size:blob.size});lastPhoto=blob.id;blob=null;photoCount++;}
    frames++;
    value=decrypt(key,header,count+frames,read.frame());
   }
   check(!blob);
   check(Object.keys(value).length===(header.schema===2?3:2)&&value.kind==="complete"&&value.count===count&&(header.schema===1||value.photos===frames)&&read.ended());
   store.put("recovery","$imported-backup",{schema:1,status:"REVIEW_REQUIRED",source:header,count,...(photoCount?{photos:photoCount}:{})});
  });
  db.close();db=null;
  // Closing the only SQLite connection checkpoints WAL. Never publish a
  // database that would need a sidecar not included in the atomic link.
  check(!fs.existsSync(temp+"-wal")||fs.statSync(temp+"-wal").size===0,"BACKUP_CHECKPOINT_REQUIRED");
  fs.closeSync(input);input=undefined;
  publish(temp,destination);return {id:header.id,count,status:"REVIEW_REQUIRED"};
 }catch(error){
  if(error.message==="BACKUP_SCOPE_MISMATCH")throw error;
  throw Error(error.code==="EEXIST"?"BACKUP_TARGET_EXISTS":"BACKUP_RESTORE_FAILED");
 }finally{key?.fill(0);try{db?.close();}finally{if(input!==undefined)fs.closeSync(input);if(owned){removeOwned(temp);fs.rmdirSync(tempDirectory);}}}
}
// The photo blobs a restored backup holds: blob id -> bytes, read part by part.
function backupPhotoIds(source){
 const ids=[];let after=PHOTO_PREFIX;
 for(;;){
  const rows=source.entries("recovery",after,64);
  for(const row of rows){if(!row.id.startsWith(PHOTO_PREFIX))return ids;if(/^photo-blob-[0-9a-f]{32}$/.test(row.id))ids.push(row.id.slice(PHOTO_PREFIX.length));}
  if(rows.length<64)return ids;after=rows.at(-1).id;
 }
}
function backupPhoto(source,blobId){
 const head=source.get("recovery",PHOTO_PREFIX+blobId);
 if(!head||!Number.isSafeInteger(head.parts)||head.parts<1)return null;
 const parts=[];
 for(let part=0;part<head.parts;part++){const bytes=source.get("recovery",PHOTO_PREFIX+blobId+"-"+String(part).padStart(2,"0"));if(!Buffer.isBuffer(bytes))return null;parts.push(bytes);}
 const data=Buffer.concat(parts);return data.length===head.size?data:null;
}
module.exports={newBackupCode,exportBackup,restoreBackup,backupPhotoIds,backupPhoto,PHOTO_PREFIX};
