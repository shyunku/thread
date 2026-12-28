const {randomBytes,createHash}=require("./platform"),p=require("./protocol");
const {command,expand,entityLists,mutationTopics,compositeTopics}=require("./model/entities");
const {optimistic,identity}=require("./model/optimistic");
const {prepareSchedule,completeRecurring}=require("./recurrence");
const {bucketRows}=require("./bucketCache");
const clean=value=>JSON.parse(JSON.stringify(value));
// Row types this version knows. A newer app may add others; those are left as they are,
// unread and never rewritten, instead of stopping every list.
const KNOWN_TYPES=["task","category","subtask","taskCategory","deviceName"];
// A device name row's id is the device id, so two devices can each create one for the same
// device before they sync (#77). The newer write is read; the other stays, unread.
const newerName=(a,b)=>{
 const x=Number(a.row.fields.updated_at)||0,y=Number(b.row.fields.updated_at)||0;
 return x!==y?x>y:a.object.objectId>b.object.objectId;
};
const unknownType=row=>!!row&&typeof row.entityType==="string"&&!KNOWN_TYPES.includes(row.entityType)&&typeof row.entityId==="string"&&!!row.fields;
// The order an edit is queued in, which is the order a split one reaches other devices in. Each part
// must be right on its own: a task goes after its subtasks and together with its relations
// (enqueueSplit keeps them in one draft), so a secret task is never listed without its secret
// category; a deleted category goes last, when no task has it any more.
const STEP={subtask:0,task:1,taskCategory:2};
function sendOrder(items){
 const gone=new Map();for(const {row,change} of items)if(row.entityType==="task"&&change.deleted)gone.set(row.entityId,gone.size);
 const place=({row,change})=>{const n=gone.get(row.entityType==="task"?row.entityId:row.parentId);return n===undefined?[change.deleted?gone.size:-1,0]:[n,STEP[row.entityType]];};
 return items.map(item=>({change:item.change,at:place(item)})).sort((a,b)=>a.at[0]-b.at[0]||a.at[1]-b.at[1]).map(item=>item.change);
}
class ApplicationAdapter{
 constructor(replica,{now=()=>Date.now()}={}){this.replica=replica;this.now=now;}
 // Visible objects come from the store's decoded-bucket cache: after the first read only
 // rows written since are decoded again (#98). Cached values are shared and read-only;
 // edits build new rows (model/optimistic) or work on copies (recurring completion).
 objects(){
  const objects=new Map();let all;
  try{all=bucketRows(this.replica.store,"visible");}
  catch(error){if(error.message==="BUCKET_PAGE_LIMIT")throw Error("APPLICATION_OBJECT_LIMIT");throw error;}
  for(const {value} of all){
   if(value.deleted)continue;
   if(value.fields?.length!==1||value.fields[0].slot!==0)throw Error("UNSUPPORTED_APPLICATION_OBJECT");
   const row=value.fields[0].value;
   if(unknownType(row))continue;
   if(!row||!KNOWN_TYPES.includes(row.entityType)||typeof row.entityId!=="string"||!row.fields)throw Error("INVALID_APPLICATION_OBJECT");
   const key=identity(row),item={object:value,row:{...row,version:value.version}},kept=objects.get(key);
   if(kept){
    // Two devices can also each have made the same row before they synced (rebase.js,
    // sentElsewhere). The smallest object id is the row, on every device and whatever is edited:
    // rows come in id order, so the first one. The others are kept aside until an edit removes them.
    if(row.entityType!=="deviceName"){(kept.others=kept.others||[]).push(value);continue;}
    if(!newerName(item,kept))continue;
   }
   objects.set(key,item);
  }
  return objects;
 }
 view(){return {rows:[...this.objects().values()].map(item=>item.row)};}
 lists(){return entityLists(this.view());}
 mutate(topic,args){
  const composite=compositeTopics.has(topic);
  if(!mutationTopics.has(topic)&&!composite)throw Error("UNSUPPORTED_APPLICATION_ACTION");
  return this.replica.store.transaction(db=>{
   const objects=this.objects(),base={rows:[...objects.values()].map(item=>item.row)},now=this.now();
   // A composite (duplicate, delete a category in use) runs its steps on one row map,
   // so they are queued together as one change set.
   const steps=composite?expand(topic,args,base,now,{accountId:db.scope().accountId}):null,probe=composite?null:command(topic,args,base);
   // A recurring completion edits rows in place, so it works on copies and compares
   // every row. Other actions replace only the rows they change (model/optimistic),
   // so unchanged rows are skipped by identity instead of re-encoding all of them.
   const recurring=probe?.operation==="completeRecurringTask";
   const rows=new Map([...objects].map(([key,item])=>[key,recurring?clean(item.row):item.row]));
   if(recurring)completeRecurring(rows,command(topic,args,{rows:[...rows.values()]}),db.scope().accountId,now);
   else if(steps)for(const [step,stepArgs] of steps)optimistic(rows,{...command(step,stepArgs,{rows:[...rows.values()]}),localTime:now});
   else optimistic(rows,{...probe,localTime:now});
   const changes=[];
   for(const [key,raw] of rows){
    const old=objects.get(key);
    if(!recurring&&old&&raw===old.row&&!(raw.entityType==="task"&&raw.fields.repeat_period&&!raw.fields.repeat_start_at))continue;
    const row=clean(raw);prepareSchedule(row);
    if(old&&p.encode(clean(old.row)).equals(p.encode(row)))continue;
    const mapKey="$application-object-"+createHash("sha256").update(key).digest("hex");
    const mapped=db.get("recovery",mapKey);
    if(!old&&mapped)throw Error("ENTITY_RECREATE_REVIEW_REQUIRED");
    const objectId=old?.object.objectId||randomBytes(16).toString("hex");
    db.put("recovery",mapKey,objectId);
    changes.push({row,change:{objectId,baseVersion:old?.object.version||"0",deleted:row.operation==="delete",
     fields:row.operation==="delete"?[]:[{slot:0,value:row}]}});
   }
   if(!changes.length)return null;
   // The other objects of a row that is there twice go first, in drafts of their own: with the row
   // when it is deleted, or it would come back; else once the server has them all. Versions that
   // refuse two equal rows can then open this account again.
   const others=[];
   for(const [key,{object,others:list}] of objects)for(const other of list||[])
    if(rows.get(key)?.operation==="delete"||(!other.pending&&db.get("confirmed",object.objectId)))others.push({objectId:other.objectId,baseVersion:other.version,deleted:true,fields:[]});
   if(others.length)this.replica.enqueueSplit(others);
   // A structural edit over 100 rows is rejected atomically rather than partially queued. One
   // that is too large in bytes (moving a task can rewrite others, long memos and all, for
   // their ranks) is split like a composite.
   if(!composite&&changes.length>100)throw Error("INVALID_DRAFT");
   // A composite (a category on 100+ tasks, a copy with 100+ subtasks) may not fit one
   // draft: enqueueSplit queues it as several, in order, in this same local transaction.
   return this.replica.enqueueSplit(sendOrder(changes)).at(-1);
  });
 }
}
module.exports={ApplicationAdapter,mutationTopics,compositeTopics};
