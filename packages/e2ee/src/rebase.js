const p=require("./protocol"),{mergePhotos}=require("./model/photos");
const {identity}=require("./model/optimistic"),{bucketRows}=require("./bucketCache");
// Conflict policy (task 94): re-apply only what this device changed onto the latest
// version. A value changed on both sides keeps the version that reached the server
// first; a deleted object stays deleted. Nothing is merged on the server (E2EE).
const same=(a,b)=>p.encode(a??null).equals(p.encode(b??null));
const plain=value=>!!value&&typeof value==="object"&&!Array.isArray(value)&&!Buffer.isBuffer(value)&&!(value instanceof Uint8Array);
// recurrence_generation as a number, or null.
const count=value=>typeof value==="string"&&/^(0|[1-9][0-9]*)$/.test(value)?BigInt(value):null;
function pick(base,local,current){return same(local,base)||!same(current,base)?current:local;}
function mergeEntries(base,local,current,special){
 const out={};
 for(const key of [...new Set([...Object.keys(base),...Object.keys(current),...Object.keys(local)])].sort()){
  const value=special?.(key,base[key],local[key],current[key])??pick(base[key],local[key],current[key]);
  if(value!==undefined)out[key]=value;
 }
 return out;
}
// Application rows: {entityType, entityId, operation, fields:{...}, ...}. Merge one level into fields.
// A task's photos (#114) merge by photo id, so two devices adding photos keep both.
function mergeRow(base,local,current){
 const task=local?.entityType==="task"&&current?.entityType==="task";
 const row=mergeEntries(base,local,current,(key,b,l,c)=>{
  if(key==="version")return c;
  if(key!=="fields"||!plain(l)||!plain(c))return undefined;
  // A category put on a task that had no row for it: before that it was not on the task.
  const from=plain(b)?b:local.entityType==="taskCategory"?{present:false}:{};
  return mergeEntries(from,l,c,(field,bv,lv,cv)=>
   // It only goes up, or this device would name a second completion like an earlier one.
   task&&field==="recurrence_generation"&&count(lv)!==null&&count(cv)!==null?(count(lv)>count(cv)?lv:cv):
   field==="updated_at"&&Number.isFinite(lv)&&Number.isFinite(cv)?Math.max(lv,cv):
   task&&field==="photos"&&(Array.isArray(lv)||Array.isArray(cv))?mergePhotos(bv,lv,cv,same):undefined);
 });
 // One device cleared the due, the other set a repeat: without a due there is none (model/entities.js
 // dueChanges). Kept, no edit could save this row again (recurrence.js prepareSchedule).
 if(task&&plain(row.fields)&&row.fields.repeat_period&&!row.fields.due_date)row.fields={...row.fields,repeat_period:"",repeat_start_at:0};
 return row;
}
function mergeFields(base,local,current){
 const map=list=>new Map((list||[]).map(field=>[field.slot,field.value]));
 const b=map(base),l=map(local),c=map(current),out=[];
 for(const slot of [...new Set([...b.keys(),...c.keys(),...l.keys()])].sort((x,y)=>x-y)){
  const bv=b.get(slot),lv=l.get(slot),cv=c.get(slot);
  const value=plain(lv)&&plain(cv)&&!same(lv,cv)?mergeRow(plain(bv)?bv:{},lv,cv):pick(bv,lv,cv);
  if(value!==undefined)out.push({slot,value});
 }
 return out;
}
// base: the object this change was made on (null for a create); current: the latest
// local view of the object (confirmed, or an earlier pending edit's overlay).
// Returns the change to queue against current, or null when nothing is left to send.
function rebaseChange(base,change,current){
 if(!current){if(change.baseVersion==="0")return change;throw Error("REBASE_CURRENT_MISSING");}
 if(current.deleted)return null;
 const head={objectId:change.objectId,baseVersion:current.version};
 if(change.deleted)return {...head,deleted:true,fields:[]};
 const fields=mergeFields(base&&!base.deleted?base.fields:[],change.fields,current.fields);
 if(!fields.length||same(fields,current.fields))return null;
 return {...head,deleted:false,fields};
}
// The application row an object holds, for the types that may have one object only.
const SINGLE=["task","category","subtask","taskCategory"];
function rowOf(object){
 const row=!object.deleted&&object.fields?.length===1&&object.fields[0].slot===0?object.fields[0].value:null;
 return plain(row)&&SINGLE.includes(row.entityType)&&typeof row.entityId==="string"&&plain(row.fields)?row:null;
}
// Rows whose ids are not random can be made on two devices before they sync: the done copy of a
// completed occurrence and what belongs to it, a category on a task. Object ids are random, so the
// server takes the second create as another object. Finds the creates among these changes whose row
// another device has already sent: Map of their object id -> that row's object id.
function sentElsewhere(db,changes){
 const made=new Map(),ids=new Set(),found=new Map();
 for(const change of changes){
  const row=change.baseVersion==="0"?rowOf(change):null;
  if(row&&!db.get("confirmed",change.objectId)){made.set(identity(row),change.objectId);ids.add(row.entityId);}
 }
 // In object id order: with two of them the first is the one every device reads (applicationAdapter).
 if(made.size)for(const {id,value} of bucketRows(db,"visible")){
  if(!ids.has(value.fields?.[0]?.value?.entityId))continue;
  const row=rowOf(value),own=row&&made.get(identity(row));
  // Not one the server has deleted: a deleted object stays deleted, and this row would go with it.
  if(own&&own!==id&&!found.has(own)&&db.get("confirmed",id)?.deleted===false)found.set(own,id);
 }
 return found;
}
// Of the changes of one edit, the task a taken back completion (task/undoRecurringCompletion) opens
// again: its due date goes back to that of a done task the same edit deletes. baseOf: the object a
// change was made on.
function reopened(changes,baseOf){
 const row=object=>object?rowOf(object):null,days=new Set();
 for(const change of changes)if(change.deleted){const was=row(baseOf(change));if(was?.entityType==="task"&&was.fields.done===true)days.add(was.fields.due_date);}
 return days.size&&changes.find(change=>{
  const now=row(change),was=now&&row(baseOf(change));
  return now?.entityType==="task"&&!!now.fields.repeat_period&&!!was&&was.fields.due_date!==now.fields.due_date&&days.has(now.fields.due_date);
 })||null;
}
module.exports={rebaseChange,mergeRow,rowOf,sentElsewhere,reopened};
