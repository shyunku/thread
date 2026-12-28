const {test,after}=require("node:test"),assert=require("node:assert/strict");
const {agent,World}=require("./agentWorld.cjs");
const {schedule,parts,readDay,dateText}=require("@thread/e2ee/src/agent/dates");

// Dates of an AI app against the times the app stores (#117), in time zones whose clocks change.
// Node reads TZ again when it is set. Synthetic data in memory.
const zone=process.env.TZ;after(()=>{if(zone===undefined)delete process.env.TZ;else process.env.TZ=zone;});
const local=(...a)=>new Date(...a).getTime();
const ZONES=["Asia/Seoul","America/New_York","Europe/London","America/Santiago","Pacific/Apia","UTC"];
const why=(fn,where)=>{let error;try{fn();}catch(e){error=e;}assert.equal(error?.agent?.error,"invalid_input");assert.ok(error.agent.message.startsWith(where),error.agent.message);return error.agent.message;};

test("what is written is read back, every day of four years, in every zone",()=>{
 for(const tz of ZONES){
  process.env.TZ=tz;
  for(let n=0;n<1461;n++){
   const day=new Date(2026,0,1+n,12),date=dateText(day),ask={due_date:date};
   const {due,start}=schedule({},ask,"t");assert.deepEqual([parts("due",due),start],[{date,time:null},0],tz);assert.equal(due,local(day.getFullYear(),day.getMonth(),day.getDate(),23,59,59));
   const one=schedule({},{due_date:date,start_date:date},"t");assert.deepEqual(parts("start",one.start),{date,time:null},tz+date);assert.equal(one.start,new Date(day).setHours(0,0,0,0));
   if(n%3)continue;
   const timed=schedule({},{due_date:date,due_time:"18:05",start_date:date,start_time:"09:30"},"t");assert.deepEqual([parts("due",timed.due),parts("start",timed.start)],[{date,time:"18:05"},{date,time:"09:30"}]);
  }
 }
});

test("midnight, the last minute and the ends of the range",()=>{
 process.env.TZ="Asia/Seoul";
 const day={due_date:"2027-01-02"},at=schedule({}, {...day,start_date:"2027-01-02",start_time:"00:00"},"t");
 assert.equal(at.start,local(2027,0,2,0,0,0,1));assert.equal(parts("start",at.start).time,"00:00");
 assert.deepEqual(parts("due",schedule({}, {...day,due_time:"00:00"},"t").due),{date:"2027-01-02",time:"00:00"});
 // The app stores no time as 23:59:59, so 23:59 means the end of the day.
 assert.equal(schedule({}, {...day,due_time:"23:59"},"t").due,schedule({},day,"t").due);
 for(const date of ["1971-01-01","2200-12-31","2028-02-29"])assert.equal(parts("due",schedule({}, {due_date:date},"t").due).date,date);
 for(const date of ["1970-12-31","2201-01-01","2027-02-29","2027-13-01","2027-00-10","2027-04-31","0000-01-01","+02027-01-01","2027-01-01T00:00"])assert.equal(readDay(date),null,date);
});

test("a clock time that does not exist that day is refused, a day without midnight is not",()=>{
 process.env.TZ="America/New_York";
 assert.match(why(()=>schedule({}, {due_date:"2027-03-14",due_time:"02:30"},"tasks[0]"),"tasks[0].due_time: "),/does not exist/);
 assert.equal(schedule({}, {due_date:"2027-03-14",due_time:"03:00"},"t").due,local(2027,2,14,3));
 // The hour that comes twice in autumn is its first one.
 assert.equal(parts("due",schedule({}, {due_date:"2027-11-07",due_time:"01:30"},"t").due).time,"01:30");
 // Moved onto that day the time it had does not exist either.
 why(()=>schedule({due:local(2027,2,13,2,30)},{due_date:"2027-03-14"},"t"),"t.due_time: ");
 // Santiago's day starts at 01:00 when the clocks go forward.
 process.env.TZ="America/Santiago";
 let gap=null;for(let n=0;n<366&&!gap;n++){const d=new Date(2027,0,1+n);if(d.getHours())gap=dateText(d);}
 assert.ok(gap,"this zone has a day without midnight");
 const s=schedule({}, {due_date:gap,start_date:gap},"t");assert.deepEqual(parts("start",s.start),{date:gap,time:null});assert.ok(s.start<s.due);
 why(()=>schedule({}, {due_date:gap,start_date:gap,start_time:"00:30"},"t"),"t.start_time: ");
});

test("a new due day keeps the time and moves the start by as many days",()=>{
 for(const tz of ZONES){
  process.env.TZ=tz;
  const old={due:local(2027,2,10,17,45),start:local(2027,2,8,9,15)},next=schedule(old,{due_date:"2027-03-31"},"t");
  assert.deepEqual([parts("due",next.due),parts("start",next.start)],[{date:"2027-03-31",time:"17:45"},{date:"2027-03-29",time:"09:15"}],tz);
  const plain=schedule({due:local(2027,2,10,23,59,59),start:local(2027,2,8)},{due_date:"2027-11-30"},"t");
  assert.deepEqual([parts("due",plain.due),parts("start",plain.start)],[{date:"2027-11-30",time:null},{date:"2027-11-28",time:null}],tz);
 }
 process.env.TZ="Asia/Seoul";
 const old={due:local(2027,0,10,17,45),start:local(2027,0,8,9,15)};
 // Named apart, each part changes alone.
 assert.deepEqual(schedule(old,{due_time:"18:00"},"t"),{due:local(2027,0,10,18),start:old.start});assert.deepEqual(schedule(old,{due_time:null},"t"),{due:local(2027,0,10,23,59,59),start:old.start});
 assert.deepEqual(schedule(old,{start_time:null},"t"),{due:old.due,start:local(2027,0,8)});assert.deepEqual(schedule(old,{start_date:null},"t"),{due:old.due,start:0});assert.deepEqual(schedule(old,{due_date:null},"t"),{due:0,start:0});
 assert.deepEqual(schedule(old,{due_date:"2027-01-20",start_date:"2027-01-20"},"t"),{due:local(2027,0,20,17,45),start:local(2027,0,20,9,15)});
 why(()=>schedule(old,{start_date:"2027-01-11"},"t"),"t.start_date: ");why(()=>schedule(old,{due_date:"2027-01-10",due_time:"09:00",start_date:"2027-01-10"},"t"),"t.start_date: ");why(()=>schedule({},{start_date:"2027-01-10"},"t"),"t.start_date: ");
 // The same day again leaves the exact time an older version stored.
 const legacy={due:local(2027,0,10,23,59,59,999),start:0};assert.deepEqual(schedule(legacy,{due_date:"2027-01-10"},"t"),legacy);
});

test("through the tools: lists use local days, and a repeat goes on as it does in the app",()=>{
 process.env.TZ="America/New_York";
 const w=new World({now:local(2027,2,13,20)}),[t]=w.ok("create_tasks",{tasks:[{title:"T",due_date:"2027-03-13",due_time:"21:00",repeat:"day"}]}).tasks;
 const app=new World({now:w.now});app.rows=w.rows;app.user(["task/updateTaskDone",[t.task_id,true]]);
 const reply=w.ok("complete_tasks",{tasks:[{task_id:t.task_id,expected_due_date:"2027-03-13"}]}).tasks[0];
 // recurrence.js counts in UTC, so over this change of the clocks the app's own time moves by an hour.
 assert.equal(reply.due_date,"2027-03-14");assert.equal(w.row("task",t.task_id).due_date,app.row("task",t.task_id).due_date);
 assert.equal(w.ok("list_tasks",{view:"today"}).total,0);assert.equal(w.ok("list_tasks",{due_from:"2027-03-14",due_to:"2027-03-14"}).total,1);
 w.now=local(2027,2,14,0,5);assert.equal(w.ok("list_tasks",{view:"today"}).total,1);assert.equal(w.ok("list_tasks").today,"2027-03-14");
});
