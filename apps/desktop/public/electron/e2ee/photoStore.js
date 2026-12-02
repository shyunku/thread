// What this PC keeps for one vault's photos (#114), next to the vault's data (removed with it):
//   <vault folder>/photos/blobs/<blobId>   encrypted blobs exactly as the server stores them
//                                          (ciphertext only; the keys are in the rows)
// and records in the vault's encrypted database (recovery bucket, never sent to the server):
//   $photo-queue-<photoId>   an upload in progress or waiting; holds the photo key
//   $photo-copy-<photoId>    a plain copy this PC wrote in the copy folder (path, size)
//   $photo-unref-<blobId>    when this PC first saw a server blob that no task lists
//   $photo-meta              {lastSweepAt}
// `use(operation)` runs on the open vault store (throws VAULT_LOCKED when it is locked).
const fs=require("node:fs"),path=require("node:path"),{randomBytes}=require("node:crypto");
const HEX=/^[0-9a-f]{32}$/;
const PREFIX={queue:"$photo-queue-",copy:"$photo-copy-",unref:"$photo-unref-"},META="$photo-meta";
function blobId(id){if(typeof id!=="string"||!HEX.test(id))throw Error("INVALID_PHOTO");return id;}
class PhotoStore{
 constructor({directory,use}){
  if(typeof directory!=="string"||!path.isAbsolute(directory))throw Error("INVALID_PHOTO_DIRECTORY");
  this.directory=directory;this.blobs=path.join(directory,"blobs");this.use=use;
 }
 #ensure(){
  fs.mkdirSync(this.blobs,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(this.blobs);
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error("INVALID_PHOTO_DIRECTORY");
 }
 blobPath(id){return path.join(this.blobs,blobId(id));}
 hasBlob(id){try{const stat=fs.lstatSync(this.blobPath(id));return stat.isFile()&&stat.size>0;}catch{return false;}}
 readBlob(id){
  const file=this.blobPath(id),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size<1||stat.size>8*1024*1024)throw Error("PHOTO_LOCAL_MISSING");
  return fs.readFileSync(file);
 }
 // Written whole or not at all: a temporary file, flushed, then renamed into place.
 writeBlob(id,bytes){
  this.#ensure();
  const file=this.blobPath(id),temp=path.join(this.blobs,".tmp-"+randomBytes(8).toString("hex"));
  const fd=fs.openSync(temp,"wx",0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.renameSync(temp,file);}catch(error){fs.rmSync(temp,{force:true});throw error;}
 }
 removeBlob(id){fs.rmSync(this.blobPath(id),{force:true});}
 blobIds(){
  try{return fs.readdirSync(this.blobs).filter(name=>HEX.test(name));}catch{return [];}
 }
 // Leftover temporary files from a write cut short.
 cleanTemporary(){for(const name of (()=>{try{return fs.readdirSync(this.blobs);}catch{return [];}})())if(name.startsWith(".tmp-"))fs.rmSync(path.join(this.blobs,name),{force:true});}
 #records(prefix){
  return this.use(store=>{
   const out=[];let after=prefix;
   for(;;){
    const rows=store.entries("recovery",after,256);
    for(const row of rows){if(!row.id.startsWith(prefix))return out;out.push(row.value);}
    if(rows.length<256)return out;after=rows.at(-1).id;
   }
  });
 }
 #get(prefix,id){return this.use(store=>store.get("recovery",prefix+id));}
 // Records hold strings, safe integers, booleans and null only (no undefined, no floats).
 #put(prefix,id,value){const clean=JSON.parse(JSON.stringify(value));this.use(store=>store.put("recovery",prefix+id,clean));}
 #delete(prefix,id){this.use(store=>store.delete("recovery",prefix+id));}
 queue(){return this.#records(PREFIX.queue);}
 getQueue(id){return this.#get(PREFIX.queue,blobId(id));}
 putQueue(item){this.#put(PREFIX.queue,blobId(item.photoId),item);}
 deleteQueue(id){this.#delete(PREFIX.queue,blobId(id));}
 copies(){return this.#records(PREFIX.copy);}
 getCopy(id){return this.#get(PREFIX.copy,blobId(id));}
 putCopy(value){this.#put(PREFIX.copy,blobId(value.photoId),value);}
 deleteCopy(id){this.#delete(PREFIX.copy,blobId(id));}
 unreferenced(){return this.#records(PREFIX.unref);}
 putUnreferenced(value){this.#put(PREFIX.unref,blobId(value.blobId),value);}
 deleteUnreferenced(id){this.#delete(PREFIX.unref,blobId(id));}
 meta(){return this.use(store=>store.get("recovery",META))||{};}
 setMeta(patch){const clean=JSON.parse(JSON.stringify(patch));this.use(store=>store.put("recovery",META,{...(store.get("recovery",META)||{}),...clean}));}
}
module.exports={PhotoStore};
