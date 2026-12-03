// Photos in data backups (#114). A backup holds the photo blobs this PC has (the encrypted blob
// files, originals of expired photos included) for the tasks it lists. A restore puts them back
// in this PC's cache after checking each one opens with its photo's key; the sweep then uploads
// what the server is missing (never an expired photo's full image).
const {rowPhotos}=require("@thread/e2ee/src/model/photos");
const {backupPhotoIds,backupPhoto}=require("./dataBackup");
const blob=require("./photoBlob");
// Blob ids of the live tasks' photos that are in this PC's cache, and how to read them.
// photoOf names each blob's photo (a backup counts the photos it had to leave out).
function backupPhotos(lists,store){
 const ids=new Set(),photoOf=new Map();
 for(const task of lists.tasks||[])for(const photo of rowPhotos(task))for(const id of [photo.preview,photo.full])
  if(store.hasBlob(id)){ids.add(id);photoOf.set(id,photo.id);}
 return {ids:[...ids],read:id=>store.readBlob(id),photoOf};
}
// blob id -> {key, kind} for every photo the backup's task rows list.
function backupKeys(source){
 const keys=new Map();let after="backup-record-";
 for(;;){
  const rows=source.entries("recovery",after,128);
  for(const row of rows){
   if(!row.id.startsWith("backup-record-"))return keys;
   const value=row.value?.value,task=value?.fields?.length===1?value.fields[0].value:null;
   if(value?.deleted||task?.entityType!=="task")continue;
   for(const photo of rowPhotos(task.fields)){keys.set(photo.preview,{key:photo.key,kind:"preview"});keys.set(photo.full,{key:photo.key,kind:"full"});}
  }
  if(rows.length<128)return keys;after=rows.at(-1).id;
 }
}
// Puts the backup's photo blobs into the cache (those not there yet). Returns how many.
async function restorePhotos(source,store){
 const keys=backupKeys(source);let restored=0;
 for(const id of backupPhotoIds(source)){
  const owner=keys.get(id);if(!owner||store.hasBlob(id))continue;
  const bytes=backupPhoto(source,id);if(!bytes)continue;
  try{(await blob.decryptPhotoBlob({key:owner.key,blobId:id,kind:owner.kind,bytes})).fill(0);}catch{continue;}
  store.writeBlob(id,bytes);restored++;
 }
 return restored;
}
module.exports={backupPhotos,backupKeys,restorePhotos};
