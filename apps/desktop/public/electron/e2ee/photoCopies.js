// "이 PC에 사본 저장" (#114): plain image files of the photos of tasks that are not secret, in a
// folder the user picks (default Pictures\Thread). Rules:
// - a file is written for a photo listed by a live task when the setting is on and no task that
//   lists it is in a secret category (secret tasks' photos stay only encrypted in the app);
// - the file is removed when the photo is no longer listed by any live task (task deleted, photo
//   removed) or a task listing it becomes secret, also while the setting is off;
// - a file the user deleted is not written again; when a task stops being secret its photos are
//   written again (their record was removed with the file);
// - names are "<task title> <YYYY-MM-DD> <n>.<ext>" (title of the photo's main task, the day the
//   photo was added, its place in that task), cleaned for Windows and made unique in the folder.
//   A file already there is never taken over, even with the same bytes (it is the user's: this
//   PC could later remove it);
// - after the folder changes, files in the old folder are no longer managed: their records are
//   forgotten (the files stay) and the photos are written in the new folder.
// Only files this PC wrote (photoStore copy records) in the current folder are ever removed.
const fs=require("node:fs"),path=require("node:path"),{randomBytes}=require("node:crypto");
const {rowPhotos}=require("@thread/e2ee/src/model/photos");
const RESERVED=/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
function secretTasks(lists){
 const secret=new Set((lists.categories||[]).filter(c=>c.secret===true).map(c=>c.cid)),out=new Set();
 for(const r of lists.relations||[])if(secret.has(r.cid))out.add(r.tid);
 return out;
}
// Photos listed by live tasks: photo id -> {photo, tasks:[task rows], secret}. The main task is
// the first not-done one, else the earliest created (a recurring task before its done copies).
function photoRefs(lists){
 const secret=secretTasks(lists),refs=new Map();
 for(const task of lists.tasks||[])for(const photo of rowPhotos(task)){
  let ref=refs.get(photo.id);
  if(!ref)refs.set(photo.id,ref={photo,tasks:[],secret:false});
  ref.tasks.push(task);if(secret.has(task.tid))ref.secret=true;
 }
 const rank=t=>[t.done===true?1:0,Number(t.created_at)||0,t.tid];
 for(const ref of refs.values()){
  ref.tasks.sort((a,b)=>{const x=rank(a),y=rank(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]<y[i]?-1:1;return 0;});
  ref.task=ref.tasks[0];
  ref.photo=rowPhotos(ref.task).find(p=>p.id===ref.photo.id)||ref.photo;
 }
 return refs;
}
function day(ms){
 const d=new Date(ms);
 return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
}
function cleanTitle(title){
 let text=(typeof title==="string"?title:"").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g," ").replace(/\s+/g," ").trim();
 text=Array.from(text).slice(0,60).join("").replace(/[. ]+$/,"").trim();
 if(!text)text="사진";
 return RESERVED.test(text)?"_"+text:text;
}
function copyFileName(title,addedAt,n,mime){
 return cleanTitle(title)+" "+day(addedAt)+" "+n+(mime==="image/png"?".png":".jpg");
}
// Same folder, by Windows rules (case-insensitive) on Windows.
function sameFolder(a,b){
 const x=path.resolve(a),y=path.resolve(b);
 return process.platform==="win32"?x.toLowerCase()===y.toLowerCase():x===y;
}
// What to write, remove and forget now. copies: this PC's copy records; folder: the current one
// (records elsewhere are forgotten, not removed).
function planCopies({lists,copies,enabled,folder}){
 const refs=photoRefs(lists),write=[],remove=[],forget=[],known=new Set();
 for(const copy of copies||[]){
  if(folder&&!(typeof copy.path==="string"&&sameFolder(path.dirname(copy.path),folder))){forget.push(copy);continue;}
  known.add(copy.photoId);
  const ref=refs.get(copy.photoId);
  if(!ref||ref.secret)remove.push(copy);
 }
 if(enabled)for(const [id,ref] of refs){
  if(known.has(id)||ref.secret)continue;
  const n=rowPhotos(ref.task).findIndex(p=>p.id===id)+1;
  write.push({photoId:id,photo:ref.photo,taskId:ref.task.tid,name:copyFileName(ref.task.title,ref.photo.added_at,n||1,ref.photo.mime)});
 }
 return {write,remove,forget};
}
// Places a written temporary file at `target` only if nothing is there: a hard link, or on file
// systems without links (FAT32, exFAT) an exclusive copy. False when the name is taken.
function placeExclusive(temp,target){
 try{fs.linkSync(temp,target);return true;}
 catch(error){
  if(error.code==="EEXIST")return false;
  if(!["EPERM","ENOTSUP","EXDEV","EINVAL","ENOSYS","EISDIR","UNKNOWN"].includes(error.code))throw error;
 }
 try{fs.copyFileSync(temp,target,fs.constants.COPYFILE_EXCL);return true;}
 catch(error){if(error.code==="EEXIST")return false;throw error;}
}
// Writes `bytes` as `name` in `folder` without replacing or taking over anything: "name (2).jpg"
// and on when the name is in use. Returns the path written.
function writeUnique(folder,name,bytes){
 const ext=path.extname(name),stem=name.slice(0,name.length-ext.length);
 for(let n=1;n<1000;n++){
  const target=path.join(folder,n===1?name:stem+" ("+n+")"+ext);
  if(fs.existsSync(target))continue;
  const temp=path.join(folder,".thread-"+randomBytes(8).toString("hex")+".tmp");
  fs.writeFileSync(temp,bytes,{flag:"wx"});
  try{if(placeExclusive(temp,target))return target;}
  finally{fs.rmSync(temp,{force:true});}
 }
 throw Error("COPY_NAME_EXHAUSTED");
}
function removeFile(file){
 try{const stat=fs.lstatSync(file);if(stat.isFile()&&!stat.isSymbolicLink())fs.rmSync(file,{force:true});}
 catch(error){if(error.code!=="ENOENT")throw error;}
}
// Applies a plan. plain(item) resolves to the decrypted full image, or null when this PC cannot
// get it now (expired without a local original, offline): that photo is tried again next time.
async function applyCopies(plan,{folder,store,plain,ready=()=>{}}){
 let written=0,removed=0;
 for(const copy of plan.forget||[])store.deleteCopy(copy.photoId);
 for(const copy of plan.remove){ready();removeFile(copy.path);store.deleteCopy(copy.photoId);removed++;}
 if(plan.write.length){
  fs.mkdirSync(folder,{recursive:true});
  const stat=fs.statSync(folder);if(!stat.isDirectory())throw Error("COPY_FOLDER_UNAVAILABLE");
 }
 for(const item of plan.write){
  ready();
  let bytes;
  try{bytes=await plain(item.photo);}catch{bytes=null;}
  ready();
  if(!bytes)continue;
  try{
   const file=writeUnique(folder,item.name,bytes);
   store.putCopy({photoId:item.photoId,path:file,size:bytes.length});written++;
  }finally{bytes.fill(0);}
 }
 return {written,removed};
}
module.exports={secretTasks,photoRefs,copyFileName,cleanTitle,planCopies,applyCopies,writeUnique,placeExclusive};
