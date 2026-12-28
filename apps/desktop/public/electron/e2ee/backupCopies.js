const {randomUUID}=require("node:crypto");
const {ApplicationAdapter}=require("./applicationAdapter");
const {entityLists}=require("@thread/e2ee/src/model/entities");
const {identity}=require("@thread/e2ee/src/model/optimistic");
const {validPhotos}=require("@thread/e2ee/src/model/photos");
const {PREFIX:SECRET,missingSecrets}=require("@thread/e2ee/src/secretCategories");
function restoreCopies(replica,source,backupId){
 return replica.store.transaction(db=>{
  const marker="$restored-backup-copies-"+backupId,prior=db.get("recovery",marker);
  if(prior)return prior;
  // Only the record rows: photo parts (schema 2, #114) sort after them and are read by id.
  const objects=new Map(),secrets=new Map();let after="backup-record-",ended=false;
  for(;!ended;){
   const page=source.entries("recovery",after,128);
   for(const row of page){
    const value=row.value;
    if(!row.id.startsWith("backup-record-")){ended=true;break;}
    if(value.bucket==="recovery"&&value.id.startsWith(SECRET))secrets.set(value.id,value.value);
    if(!["confirmed","visible"].includes(value.bucket)||value.id.startsWith("$"))continue;
    const old=objects.get(value.id);
    if(!old||value.bucket==="visible")objects.set(value.id,value);
    if(objects.size>1000)throw Error("BACKUP_RESTORE_LIMIT");
   }
   if(page.length<128)break;after=page.at(-1).id;
  }
  const rows=[],seen=new Set();
  // A row can be there twice (two devices made it before they synced): the smallest object id is the
  // one the app shows (applicationAdapter objects()).
  for(const {value} of [...objects.values()].sort((a,b)=>a.id<b.id?-1:1)){
   if(value.deleted)continue;
   const row=value.fields?.length===1&&value.fields[0].slot===0?value.fields[0].value:null;
   // Only tasks, categories, subtasks and their relations are copied. Device names (#77) are
   // not: device ids differ in the vault being restored into. Rows of a type a newer app
   // added are not copied either.
   if(row&&typeof row.entityType==="string"&&!["task","category","subtask","taskCategory"].includes(row.entityType)&&typeof row.entityId==="string"&&row.fields)continue;
   if(!row||!["task","category","subtask","taskCategory"].includes(row.entityType)||!row.fields||typeof row.entityId!=="string")throw Error("UNSUPPORTED_BACKUP_OBJECT");
   const key=identity(row);if(!seen.has(key)){seen.add(key);rows.push(row);}
  }
  rows.push(...missingSecrets(rows,key=>secrets.get(key)));
  const lists=entityLists({rows}),tasks=new Map(lists.tasks.map(row=>[row.tid,randomUUID()])),categories=new Map(lists.categories.map(row=>[row.cid,randomUUID()]));
  const app=new ApplicationAdapter(replica);
  for(const row of lists.categories)app.mutate("category/createCategory",[{...row,cid:categories.get(row.cid)}]);
  // Photos (#114) come along as listed (a broken entry is left out); their blobs are put back in
  // this PC's cache by photoBackup.restorePhotos and uploaded again if the server lost them.
  for(const row of lists.tasks)app.mutate("task/addTask",[{...row,photos:validPhotos(row.photos),tid:tasks.get(row.tid),categories:lists.relations.filter(rel=>rel.tid===row.tid).map(rel=>categories.get(rel.cid))}]);
  for(const row of lists.subtasks)app.mutate("task/createSubtask",[{...row,sid:randomUUID()},tasks.get(row.tid)]);
  require("./groupConflict").validateApplication(db);
  const result={phase:"COPIES_QUEUED",count:lists.tasks.length+lists.categories.length+lists.subtasks.length};
  db.put("recovery",marker,result);return result;
 });
}
module.exports={restoreCopies};
