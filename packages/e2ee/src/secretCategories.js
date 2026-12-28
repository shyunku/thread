// Secret categories deleted on another device (#117.5). A deleted object says nothing any more, but a
// task can still be in the category: another device, offline, put it there. Without the category that
// task would be listed as an ordinary one. So a device keeps what a deleted secret category was, and
// goes on listing it as long as a task is in it; the next edit sends it as a new object with the same
// entity id (applicationAdapter), so that every device, released versions too, has it back.
const {createHash}=require("./platform");
const PREFIX="$secret-category-";
const keyOf=cid=>PREFIX+createHash("sha256").update(cid).digest("hex");
// The application row an object holds, as far as it is one.
const rowIn=object=>object?.fields?.length===1&&object.fields[0].slot===0?object.fields[0].value:null;
// Call before the object is stored as deleted.
function rememberDeleted(db,objectId){
 const row=[db.get("visible",objectId),db.get("confirmed",objectId)].map(rowIn).find(Boolean);
 if(row?.entityType!=="category"||typeof row.entityId!=="string"||!row.fields)return;
 if(row.fields.secret===true)db.put("recovery",keyOf(row.entityId),row);
 // It was made an ordinary one before it was deleted.
 else if(db.get("recovery",keyOf(row.entityId)))db.delete("recovery",keyOf(row.entityId));
}
// The categories these rows miss although a task is in them, as they were: [row]. get(key): what
// rememberDeleted has stored under that key.
function missingSecrets(rows,get){
 const live={task:new Set(),category:new Set()},found=new Map();
 for(const row of rows)live[row.entityType]?.add(row.entityId);
 for(const row of rows)if(row.entityType==="taskCategory"&&row.fields.present&&!live.category.has(row.entityId)&&live.task.has(row.parentId)&&!found.has(row.entityId))
  found.set(row.entityId,get(keyOf(row.entityId))||null);
 return [...found.values()].filter(Boolean).map(row=>({...row,operation:"upsert",version:"0"}));
}
module.exports={PREFIX,rememberDeleted,missingSecrets};
