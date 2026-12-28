const {randomBytes,createHash}=require("./platform"),p=require("./protocol");
const {command,expand,entityLists,leftoverRows,mutationTopics,compositeTopics}=require("./model/entities");
const {optimistic,identity}=require("./model/optimistic");
const {prepareSchedule,completeRecurring}=require("./recurrence");
const {bucketRows}=require("./bucketCache");
const {missingSecrets}=require("./secretCategories");
const clean=value=>JSON.parse(JSON.stringify(value));
// A repeating task without a due date; see queueRows.
const loose=row=>row.entityType==="task"&&row.operation!=="delete"&&!!row.fields.repeat_period&&!row.fields.due_date;
// Row types this version knows. A newer app may add others; those are left as they are,
// unread and never rewritten, instead of stopping every list.
const KNOWN_TYPES=["task","category","subtask","taskCategory","deviceName"];
// A device name row's id is the device id, so two devices can each create one for the same
// device before they sync (#77). The newer write is read; the other stays, unread.
const newerName=(a,b)=>{
 const x=Number(a.row.fields.updated_at)||0,y=Number(b.row.fields.updated_at)||0;
 return x!==y?x>y:a.object.objectId>b.object.objectId;
};
// Where the object id of a row this device wrote is kept.
const mapKeyOf=key=>"$application-object-"+createHash("sha256").update(key).digest("hex");
const unknownType=row=>!!row&&typeof row.entityType==="string"&&!KNOWN_TYPES.includes(row.entityType)&&typeof row.entityId==="string"&&!!row.fields;
// The order an edit is queued in, which is the order a split one reaches other devices in. Each part
// must be right on its own, and a secret task is never listed without its secret category. So new and
// secret categories go first, then each task together with its relations (enqueueSplit keeps them in
// one draft), then subtasks and categories that may just have stopped being secret. Then each deleted
// task, after its subtasks; a deleted category goes last, when no task has it any more.
// Tasks whose rank changes go before other tasks, so that the list reads right after each part: ranks
// that come down first, the lowest first, then new tasks and ranks that go up, the highest first.
// was: the rank the row had; a row that was there and does not say so (groupConflict.js) is not ranked.
const rankNumber=value=>/^(0|[1-9][0-9]*)$/.test(value??"")?BigInt(value):null;
function rankOrder(items){
 const ranked=[];
 for(const {row,change,was} of items)if(row.entityType==="task"&&!change.deleted){
  const to=rankNumber(row.fields.sort_rank),from=rankNumber(was);
  if(to!==null&&to!==from&&(from!==null||change.baseVersion==="0"))ranked.push({id:row.entityId,to,down:from!==null&&to<from});
 }
 return ranked.sort((a,b)=>a.down!==b.down?(a.down?-1:1):a.to===b.to?0:(a.to<b.to)===a.down?-1:1).map(item=>item.id);
}
const STEP={subtask:0,task:1,taskCategory:2};
function sendOrder(items){
 const taskOf=row=>row.entityType==="task"?row.entityId:row.parentId;
 const kept=new Map(rankOrder(items).map((id,i)=>[id,i])),gone=new Map();
 for(const {row,change} of items)if(row.entityType==="task"&&change.deleted)gone.set(row.entityId,gone.size);
  else if(["task","taskCategory"].includes(row.entityType)&&!kept.has(taskOf(row)))kept.set(taskOf(row),kept.size);
 const place=({row,change})=>{
  const type=row.entityType,tid=taskOf(row);
  if(gone.has(tid))return [3,gone.get(tid),STEP[type]];
  if(change.deleted)return [4,0,0];
  if(type==="category")return [change.baseVersion==="0"||row.fields.secret===true?0:2,0,0];
  return type==="task"||type==="taskCategory"?[1,kept.get(tid),STEP[type]]:[2,0,0];
 };
 return items.map(item=>({change:item.change,at:place(item)})).sort((a,b)=>a.at[0]-b.at[0]||a.at[1]-b.at[1]||a.at[2]-b.at[2]).map(item=>item.change);
}
class ApplicationAdapter{
 constructor(replica,{now=()=>Date.now()}={}){this.replica=replica;this.now=now;}
 // Visible objects come from the store's decoded-bucket cache: after the first read only
 // rows written since are decoded again (#98). Cached values are shared and read-only;
 // edits build new rows (model/optimistic). Map of identity -> {object, row, ...}.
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
    if(row.entityType!=="deviceName"){
     (kept.others=kept.others||[]).push(value);
     // A category is on the task when any of them says so: one device put it on not knowing of the
     // other, and a secret one must not come off by chance.
     if(row.entityType==="taskCategory"&&row.fields.present&&!kept.row.fields.present){kept.row={...kept.row,fields:{...kept.row.fields,present:true}};kept.joined=true;}
     continue;
    }
    if(!newerName(item,kept))continue;
   }
   objects.set(key,item);
  }
  // Without an object: the next edit sends them (mutate).
  for(const row of missingSecrets([...objects.values()].map(item=>item.row),key=>this.replica.store.get("recovery",key)))objects.set(identity(row),{object:null,row});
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
   // Actions replace only the rows they change (model/optimistic), so unchanged rows are skipped
   // by identity instead of re-encoding all of them. A recurring completion also fills in the
   // task's repeat anchor in place, so it gets a copy of that one.
   const rows=new Map([...objects].map(([key,item])=>[key,item.row]));
   if(probe?.operation==="completeRecurringTask"){
    const key=identity(probe);if(rows.has(key))rows.set(key,clean(rows.get(key)));
    completeRecurring(rows,probe,db.scope().accountId,now);
   }
   else if(steps)for(const [step,stepArgs] of steps)optimistic(rows,{...command(step,stepArgs,{rows:[...rows.values()]}),localTime:now});
   else optimistic(rows,{...probe,localTime:now});
   return this.queueRows(db,objects,rows,composite);
  });
 }
 // An edit the caller works out on plain rows (an AI app's change, agent/index.js). work(rows, db)
 // gets the rows of objects() as a map of identity -> row, never to be changed in place, and answers
 // {rows, ...} with the map after the edit, or no rows when there is nothing to queue. The difference
 // is queued like that of a composite, in one transaction with whatever work stored through db.
 // Returns what work answered.
 change(work){
  return this.replica.store.transaction(db=>{
   const objects=this.objects(),done=work(new Map([...objects].map(([key,item])=>[key,item.row])),db);
   if(done.rows)this.queueRows(db,objects,done.rows,true);
   return done;
  });
 }
 // Queues what differs between the objects and the rows an edit made of them, inside its
 // transaction. composite: it may take several drafts.
 queueRows(db,objects,rows,composite){
  const changes=[];
  for(const [key,raw] of rows){
   const old=objects.get(key);
   // A repeat without a due, as older versions could leave one after a merge (rebase.js), has no anchor
   // to fill in: it is left alone, or it would stop the edit of any other row. An edit of the row itself
   // takes the repeat off, as the merge does now.
   if(old&&raw===old.row&&!(raw.entityType==="task"&&raw.fields.repeat_period&&!raw.fields.repeat_start_at&&raw.fields.due_date))continue;
   const row=clean(raw);
   if(old&&loose(old.row)&&loose(row))Object.assign(row.fields,{repeat_period:"",repeat_start_at:0});
   prepareSchedule(row);
   if(old&&p.encode(clean(old.row)).equals(p.encode(row)))continue;
   if(old&&!old.object&&row.operation==="delete")continue;
   const mapKey=mapKeyOf(key);
   const mapped=db.get("recovery",mapKey);
   if(!old&&mapped)throw Error("ENTITY_RECREATE_REVIEW_REQUIRED");
   const objectId=old?.object?.objectId||randomBytes(16).toString("hex");
   db.put("recovery",mapKey,objectId);
   changes.push({row,was:old?.row.fields.sort_rank,change:{objectId,baseVersion:old?.object?.version||"0",deleted:row.operation==="delete",
    fields:row.operation==="delete"?[]:[{slot:0,value:row}]}});
  }
  if(!changes.length)return null;
  // The other objects of a row that is there twice go first, in drafts of their own: with the row
  // when it is deleted, or it would come back; else once the server has them all. Versions that
  // refuse two equal rows can then open this account again.
  const others=[];
  for(const [key,{object,row,joined,others:list}] of objects){
   const now=rows.get(key),gone=(list||[]).filter(other=>now?.operation==="delete"||(!other.pending&&db.get("confirmed",object.objectId)));
   // Taken off by this edit: off in every one, those that cannot be removed yet too.
   if(now!==row&&now?.entityType==="taskCategory"&&!now.fields.present)for(const other of list||[]){
    const value=other.fields[0].value;
    if(!gone.includes(other)&&value.fields.present)others.push({objectId:other.objectId,baseVersion:other.version,deleted:false,fields:[{slot:0,value:{...value,fields:{...value.fields,present:false,updated_at:now.fields.updated_at}}}]});
   }
   // What only another one says goes into the one that stays.
   if(gone.length&&joined&&now===row)others.push({objectId:object.objectId,baseVersion:object.version,deleted:false,fields:[{slot:0,value:clean(row)}]});
   for(const other of gone)others.push({objectId:other.objectId,baseVersion:other.version,deleted:true,fields:[]});
  }
  // A deleted secret category a task is still in is made again, unless this edit has changed it (then
  // it is among the changes) or taken the last task out of it.
  const there=[...rows.values()].filter(row=>{const old=objects.get(identity(row));return row.operation!=="delete"&&(!old||!!old.object||old.row!==row);});
  for(const row of missingSecrets(there,key=>db.get("recovery",key))){
   const objectId=randomBytes(16).toString("hex");db.put("recovery",mapKeyOf(identity(row)),objectId);
   others.push({objectId,baseVersion:"0",deleted:false,fields:[{slot:0,value:clean(row)}]});
  }
  // So do rows without their task or category (leftoverRows): released versions stop on those too.
  // Only when the server has deleted the missing one, not when it is still to come or its delete is
  // still queued here. A deleted object no longer says what it was, so this device must have written
  // the missing one, or else the row itself, which takes having both.
  const written=row=>db.get("recovery",mapKeyOf(identity(row))),changed=new Set(changes.map(item=>item.change.objectId));
  for(const [row,missing] of leftoverRows([...rows.values()])){
   const object=objects.get(identity(row))?.object,id=written(missing);
   if(object&&!object.pending&&!changed.has(object.objectId)&&(id?db.get("confirmed",id)?.deleted:written(row)))others.push({objectId:object.objectId,baseVersion:object.version,deleted:true,fields:[]});
  }
  if(others.length)this.replica.enqueueSplit(others);
  // A structural edit over 100 rows is rejected atomically rather than partially queued. One
  // that is too large in bytes (moving a task can rewrite others, long memos and all, for
  // their ranks) is split like a composite.
  if(!composite&&changes.length>100)throw Error("INVALID_DRAFT");
  // A composite (a category on 100+ tasks, a copy with 100+ subtasks) may not fit one
  // draft: enqueueSplit queues it as several, in order, in this same local transaction.
  return this.replica.enqueueSplit(sendOrder(changes)).at(-1);
 }
}
module.exports={ApplicationAdapter,sendOrder,mutationTopics,compositeTopics};
