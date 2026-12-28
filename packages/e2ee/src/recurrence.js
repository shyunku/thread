const {v5}=require("./uuid");
const {identity,optimistic}=require("./model/optimistic");
const MAX_TIME=253402300799999,MAX_GENERATION=18446744073709551615n;
function timestamp(value,positive=false){
 if(!Number.isSafeInteger(value)||value<(positive?1:0)||value>MAX_TIME)throw Error("RECURRENCE_RANGE");
 return value;
}
// Calendar steps from the anchor in this device's time zone, the one the due date is chosen and shown
// in: in UTC the 1st at 08:00 in Seoul is still the last day of the month before, and a monthly
// repeat went from 1 March to 29 March. A day the month does not have runs over and stays there
// (31 Oct, 1 Dec, 1 Jan). The time of day is set again after each step, for days that skip it (DST).
// A step within SAME_ROUND of the due is the due itself: older versions stepped in UTC, and a device
// can be in another time zone, so a due can be an hour or two off this device's steps.
const SAME_ROUND=3*3600000;
function nextDue(start,due,period,now){
 if(!["day","week","month","year"].includes(period))throw Error("INVALID_REPEAT_PERIOD");
 timestamp(start,true);timestamp(due,true);timestamp(now);
 const date=new Date(start),clock=[date.getHours(),date.getMinutes(),date.getSeconds(),date.getMilliseconds()];
 for(let i=0;i<100000;i++){
  const value=date.getTime();timestamp(value,true);
  if(value>=now&&value-due>SAME_ROUND)return value;
  if(period==="day"||period==="week")date.setDate(date.getDate()+(period==="day"?1:7));
  else if(period==="month")date.setMonth(date.getMonth()+1);
  else date.setFullYear(date.getFullYear()+1);
  date.setHours(...clock);
 }
 throw Error("RECURRENCE_RANGE");
}
// Names the rows a completion makes, so that two devices completing the same occurrence before they
// sync make the same row. The generation counts changes, not days: devices that did different things
// reach one number for different days, so the day (its due) is part of the name (#117.5).
function occurrenceID(accountId,taskId,generation,child,due){
 // Match Go json.Marshal string escaping and uuid.NameSpaceOID.
 const text=JSON.stringify([accountId,taskId,generation,child,...(due===undefined?[]:[due])]).replace(/[<>&\u2028\u2029]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
 return v5(text,"6ba7b812-9dad-11d1-80b4-00c04fd430c8");
}
function prepareSchedule(row){
 if(row.entityType!=="task"||row.operation==="delete"||!row.fields.repeat_period)return;
 const f=row.fields;
 if(!["day","week","month","year"].includes(f.repeat_period))throw Error("INVALID_REPEAT_PERIOD");
 if(!f.repeat_start_at)f.repeat_start_at=f.due_date;
 timestamp(f.repeat_start_at,true);timestamp(f.due_date,true);
}
function completeRecurring(rows,action,accountId,now){
 timestamp(now);
 const key=identity(action),task=rows.get(key),f=task?.fields;
 if(!task||task.operation==="delete"||f.deleted_at!=null||!f.repeat_period)throw Error("NOT_RECURRING");
 const generation=f.recurrence_generation;
 if(typeof generation!=="string"||!/^(0|[1-9][0-9]*)$/.test(generation)||BigInt(generation)>=MAX_GENERATION||action.generation!==generation)throw Error("STALE_OCCURRENCE");
 prepareSchedule(task);
 const due=nextDue(f.repeat_start_at,f.due_date,f.repeat_period,now),delta=due-f.due_date;
 const occurrence=child=>occurrenceID(accountId,task.entityId,generation,child,f.due_date),cloneId=occurrence("task");
 // Another device's copy of this occurrence can have arrived while this device's own changes to the
 // task still wait for a sync. It is the copy: only the task moves on.
 const copied=!!rows.get(identity({entityType:"task",entityId:cloneId}));
 const children=[...rows.values()].filter(row=>row.parentId===task.entityId&&row.entityType==="subtask"&&row.operation!=="delete"&&row.fields.deleted_at==null);
 // Another device can have deleted one of its categories (entities.js leftoverRows).
 const categories=[...rows.values()].filter(row=>row.parentId===task.entityId&&row.entityType==="taskCategory"&&row.fields.present&&
  rows.has(identity({entityType:"category",entityId:row.entityId}))).map(row=>row.entityId);
 for(const child of children)if(child.fields.due_date)timestamp(child.fields.due_date+delta,true);
 // The copy goes just before the task. Making room there may change only as many rows (the task
 // among them) as the 100 of one edit leave beside the copy, its relations and both sets of subtasks.
 const maxRanked=Math.max(0,Math.min(80,99-categories.length-2*children.length));
 if(!copied)optimistic(rows,{entityType:"task",entityId:cloneId,operation:"create",localTime:now,anchorId:task.entityId,after:false,maxRanked,categoryIds:categories,
  changes:{...f,done:true,done_at:now,repeat_period:"",repeat_start_at:0,recurrence_generation:"0"}});
 for(const child of children){
  if(!copied)optimistic(rows,{entityType:"subtask",entityId:occurrence("subtask:"+child.entityId),parentId:cloneId,operation:"create",localTime:now,changes:{...child.fields}});
  optimistic(rows,{entityType:"subtask",entityId:child.entityId,parentId:task.entityId,operation:"patch",localTime:now,
   changes:{done:false,done_at:0,due_date:child.fields.due_date?child.fields.due_date+delta:0}});
 }
 optimistic(rows,{...action,operation:"patch",localTime:now,changes:{done:false,done_at:0,due_date:due}});
}
module.exports={nextDue,occurrenceID,prepareSchedule,completeRecurring};
