const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs");
const {mergeRow}=require("@thread/e2ee/src/rebase");

// One device clears the due of a task while another sets or changes its repeat (#117.3). Merged field
// by field that left a repeat without a due, and then every edit of the whole vault was refused with
// RECURRENCE_RANGE, on both devices. Synthetic vaults, keys and server only.
const NOW=Date.parse("2026-12-28T05:00:00Z"),DUE=NOW+3*86400000;
const schedule=row=>[row.due_date||0,row.repeat_period||"",row.repeat_start_at||0];
async function world(t,repeat){
 const f=await twoDevices(t,{now:()=>NOW});
 f.a.edit("task/addTask",{tid:"t",title:"T",due_date:DUE});if(repeat)f.a.edit("task/updateTaskRepeatPeriod","t",repeat);
 f.a.edit("task/addTask",{tid:"o",title:"other"});await f.settle();
 f.task=device=>device.lists().tasks.find(row=>row.tid==="t");
 return f;
}
// What a user does every day, on any other task.
function daily(device,name){
 device.edit("task/updateTaskTitle","o","renamed by "+name);device.edit("task/addTask",{tid:"n"+name,title:"new"});
 device.edit("task/updateTaskDone","n"+name,true,NOW);device.edit("task/deleteTask","n"+name);
}

for(const [name,first] of [["the new repeat reaches the server first","a"],["the cleared due does","b"]])test("a due cleared here and a repeat changed there: "+name,async t=>{
 const f=await world(t,"day"),{a,b}=f;
 b.edit("task/updateTaskDueDate","t",0);a.edit("task/updateTaskRepeatPeriod","t","week");
 await f.settle(...(first==="a"?[a,b,a]:[b,a,b]));
 for(const [name,device] of [["a",a],["b",b]]){
  assert.deepEqual(schedule(f.task(device)),[0,"",0]);daily(device,name);
  device.edit("task/updateTaskTitle","t","T "+name);await f.settle();
 }
 assert.deepEqual(a.lists(),b.lists());
});

test("a due cleared here and a first repeat set there: the task itself can still be edited",async t=>{
 const f=await world(t),{a,b}=f;
 b.edit("task/updateTaskDueDate","t",0);a.edit("task/updateTaskRepeatPeriod","t","day");await f.settle();
 for(const device of [a,b]){assert.deepEqual(schedule(f.task(device)),[0,"",0]);device.edit("task/updateTaskTitle","t","edited");await f.settle();}
 a.edit("task/updateTaskDueDate","t",DUE);a.edit("task/updateTaskRepeatPeriod","t","month");await f.settle();
 assert.deepEqual(schedule(f.task(b)),[DUE,"month",DUE]);
});

test("a vault that already has such a task, from an older app, takes every other edit",async t=>{
 const f=await world(t),{a,b}=f,{objectId,row}=a.confirmed().find(item=>item.row.entityId==="t");
 for(const repeat_start_at of [0,DUE]){
  const now=a.confirmed().find(item=>item.row.entityId==="t"),{version}=a.store.get("confirmed",objectId);
  a.replica.enqueue([{objectId,baseVersion:version,deleted:false,fields:[{slot:0,value:{...now.row,fields:{...row.fields,due_date:0,repeat_period:"week",repeat_start_at}}}]}]);await f.settle();
  for(const [name,device] of [["a",a],["b",b]]){daily(device,name+repeat_start_at);await f.settle();assert.deepEqual(schedule(f.task(device)),[0,"week",repeat_start_at],"nobody touched it");}
 }
 // An edit of the task itself takes the repeat off.
 b.edit("task/updateTaskTitle","t","renamed");await f.settle();
 for(const device of [a,b]){assert.equal(f.task(device).title,"renamed");assert.deepEqual(schedule(f.task(device)),[0,"",0]);}
});

test("such a task can be marked, moved and finished, and a list ranked around it",async t=>{
 const f=await world(t),{a}=f,{objectId,row}=a.confirmed().find(item=>item.row.entityId==="t");
 const breakIt=async()=>{const {version}=a.store.get("confirmed",objectId);a.replica.enqueue([{objectId,baseVersion:version,deleted:false,fields:[{slot:0,value:{...row,fields:{...row.fields,due_date:0,repeat_period:"week",repeat_start_at:0}}}]}]);await f.settle();assert.deepEqual(schedule(f.task(a)),[0,"week",0]);};
 for(const edit of [["task/updateTaskImportant","t",true],["task/updateTaskOrder","t","o",false],["task/updateTaskDone","t",true,NOW]]){await breakIt();a.edit(...edit);await f.settle();assert.deepEqual(schedule(f.task(f.b)),[0,"",0],edit[0]);}
 await breakIt();
 for(let n=0;n<60;n++){a.edit("task/addTask",{tid:"m"+n,title:"m"+n});a.edit("task/updateTaskOrder","m"+n,"t",false);}
 // A repeat without a due is still refused where the user asks for one.
 assert.throws(()=>a.edit("task/updateTaskRepeatPeriod","o","day"),/RECURRENCE_RANGE/);
});

test("the merge leaves every other schedule as it was",()=>{
 const row=fields=>({entityType:"task",entityId:"t",operation:"patch",version:"1",fields:{title:"T",...fields}});
 const base=row({due_date:DUE,repeat_period:"day",repeat_start_at:DUE}),moved=row({due_date:DUE+1,repeat_period:"day",repeat_start_at:DUE+1});
 assert.deepEqual(mergeRow(base,moved,row({due_date:DUE,repeat_period:"week",repeat_start_at:DUE})).fields,{due_date:DUE+1,repeat_period:"week",repeat_start_at:DUE+1,title:"T"});
 // No field is made up on a row that never had one.
 assert.deepEqual(mergeRow(row({}),row({memo:"m"}),row({})).fields,{memo:"m",title:"T"});
 const sub={entityType:"subtask",entityId:"s",parentId:"t",operation:"patch",version:"1",fields:{title:"s",repeat_period:"x"}};
 assert.deepEqual(mergeRow(sub,sub,{...sub,fields:{...sub.fields,title:"n"}}).fields,{repeat_period:"x",title:"n"});
});
