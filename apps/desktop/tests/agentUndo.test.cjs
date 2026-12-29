const {test}=require("node:test"),assert=require("node:assert/strict");
const {agent,World,connection,edit,rng,DAY}=require("./agentWorld.cjs");
const {record,norm,nextSeq,entriesOf}=require("@thread/e2ee/src/agent/record"),{indexRows}=require("@thread/e2ee/src/agent/view"),{Names,states}=require("@thread/e2ee/src/agent/undo");
const p=require("../public/electron/e2ee/protocol");

// Taking back what an AI app changed (#117, design 7). Synthetic data in memory.
const open=w=>w.activity().filter(c=>c.state==="open").map(c=>w.history.findIndex(h=>h.id===c.id)+1).sort();

test("the user's example: only the newest of the changes that overlap can be undone",()=>{
 const w=new World();
 const a=w.ok("create_tasks",{tasks:[{title:"A"}]}).tasks[0].task_id,b=w.ok("create_tasks",{tasks:[{title:"B",due_date:"2026-12-30"}]}).tasks[0].task_id;
 w.ok("update_tasks",{tasks:[{task_id:a,title:"A2"}]});w.ok("delete_tasks",{task_ids:[a]});w.ok("update_tasks",{tasks:[{task_id:b,repeat:"week"}]});
 const ids=w.history.map(c=>c.id);
 assert.deepEqual(open(w),[4,5]);
 assert.deepEqual(w.activity().find(c=>c.id===ids[0]).first,[ids[3]]);
 assert.throws(()=>w.undo(ids[2]),error=>error.message==="CHANGE_LOCKED"&&error.first[0]===ids[3]);
 w.undo(ids[3]);assert.deepEqual(open(w),[3,5]);
 const back=w.ok("list_tasks").tasks.find(t=>t.title==="A2");
 assert.notEqual(back.task_id,a);
 w.undo(ids[2]);assert.deepEqual(open(w),[1,5]);
 assert.equal(w.row("task",back.task_id).title,"A");
 w.undo(ids[4]);assert.deepEqual(open(w),[1,2]);
 w.undo(ids[1]);w.undo(ids[0]);assert.deepEqual(open(w),[]);
 assert.equal(w.ok("list_tasks",{status:"any"}).total,0);
});

test("different fields of a task are undone apart; two tasks made together do not lock each other's edits",()=>{
 const w=new World(),[a,b]=w.ok("create_tasks",{tasks:[{title:"A"},{title:"B"}]}).tasks.map(t=>t.task_id);
 const one=w.ok("update_tasks",{tasks:[{task_id:a,title:"A2"}]}).change_id,memo=w.ok("update_tasks",{tasks:[{task_id:a,memo:"m"}]}).change_id,two=w.ok("update_tasks",{tasks:[{task_id:b,title:"B2"}]}).change_id;
 assert.deepEqual(open(w),[2,3,4]);
 w.undo(one);assert.equal(w.row("task",a).title,"A");assert.equal(w.row("task",a).memo,"m");
 w.undo(two);w.undo(memo);assert.equal(w.row("task",a).memo,"");assert.deepEqual(open(w),[1]);
});

test("what the user edited stays, the rest goes back, and the same value counts as untouched",()=>{
 const w=new World(),[a,b,c]=w.ok("create_tasks",{tasks:["A","B","C"].map(title=>({title,due_date:"2026-12-30"}))}).tasks.map(t=>t.task_id);
 const move=w.ok("update_tasks",{tasks:[a,b,c].map(task_id=>({task_id,due_date:"2027-01-05"}))}).change_id,due=w.row("task",a).due_date;
 w.user(["task/updateTaskDueDate",[a,due+DAY]],["task/deleteTask",[b]]).user(["task/updateTaskDueDate",[c,due+DAY]]).user(["task/updateTaskDueDate",[c,due]]);
 const result=w.undo(move);
 assert.deepEqual(result.map(r=>[r.id,r.result,r.why]),[[a,"kept","changed"],[b,"kept","gone"],[c,"back",undefined]]);
 assert.equal(w.row("task",a).due_date,due+DAY);
 assert.equal(w.ok("get_task",{task_id:c}).due_date,"2026-12-30");
 // Everything overwritten: nothing to undo, and it does not lock the one before.
 const first=w.ok("update_tasks",{tasks:[{task_id:a,memo:"x"}]}).change_id,t1=w.ok("update_tasks",{tasks:[{task_id:a,title:"T1",memo:"y"}]}).change_id;
 w.user(["task/updateTaskTitle",[a,"mine"]],["task/updateTaskMemo",[a,"mine"]]);
 assert.equal(w.states()[t1],"finished");assert.equal(w.states()[first],"finished");
 assert.throws(()=>w.undo(t1),/CHANGE_FINISHED/);
});

test("date, start, repeat and done go back as one: a repeat never comes back to a due the user chose",()=>{
 const due=new Date(2026,11,30,23,59,59).getTime(),w=new World().user(...["a","b"].map(tid=>["task/addTask",[{tid,title:tid,due_date:due,repeat_period:"week",start_offset:DAY}]]),["task/addTask",[{tid:"d",title:"d",done:true}]]);
 const before=JSON.stringify(w.ok("get_task",{task_id:"b"})),clear=w.ok("update_tasks",{tasks:["a","b"].map(task_id=>({task_id,due_date:null}))}).change_id;
 w.user(["task/updateTaskDueDate",["a",due+3*DAY]]);
 assert.deepEqual(w.undo(clear).map(r=>[r.id,r.result]),[["a","kept"],["b","back"]]);
 assert.deepEqual([w.row("task","a").due_date,w.row("task","a").repeat_period,w.row("task","a").start_offset||0],[due+3*DAY,"",0]);assert.equal(JSON.stringify(w.ok("get_task",{task_id:"b"})),before);
 // So a later change of the repeat locks one of the date.
 const move=w.ok("update_tasks",{tasks:[{task_id:"b",due_date:"2027-02-01"}]}).change_id;w.ok("update_tasks",{tasks:[{task_id:"b",repeat:"day"}]});assert.equal(w.states()[move],"locked");
 // A done task without a time of it (older versions) goes back without one.
 const [key,row]=[...w.rows].find(([,r])=>r.entityId==="d");w.rows=new Map(w.rows).set(key,{...row,fields:{...row.fields,done_at:0}});
 w.undo(w.ok("complete_tasks",{tasks:[{task_id:"d"}],done:false}).change_id);assert.deepEqual([w.row("task","d").done,w.row("task","d").done_at],[true,0]);
});

test("a task the AI app made is kept whole once the user touched anything in it",()=>{
 const touches={
  title:(w,t)=>w.user(["task/updateTaskTitle",[t.id,"mine"]]),
  subtask:(w,t)=>w.user(["task/updateSubtaskDone",[t.id,t.sub,true,1]]),
  "a new subtask":(w,t)=>w.user(["task/createSubtask",[{sid:"own",title:"own"},t.id]]),
  "a deleted subtask":(w,t)=>w.user(["task/deleteSubtask",[t.id,t.sub]]),
  category:(w,t)=>w.user(["task/deleteTaskCategory",[t.id,"k"]]),
 };
 for(const [name,touch] of Object.entries(touches)){
  const w=new World().user(["category/createCategory",[{cid:"k",title:"K"}]]);
  const {change_id,tasks:[{task_id:id},{task_id:other}]}=w.ok("create_tasks",{tasks:[{title:"T",subtasks:["s"],category_ids:["k"]},{title:"U"}]});
  touch(w,{id,sub:w.ok("get_task",{task_id:id}).subtasks[0].subtask_id});
  const before=JSON.stringify(w.call("get_task",{task_id:id}));
  assert.deepEqual(w.undo(change_id).map(r=>[r.id,r.result]),[[id,"kept"],[other,"back"]],name);
  assert.equal(JSON.stringify(w.call("get_task",{task_id:id})),before,name);assert.equal(w.row("task",other),undefined);
 }
 // The same for a category the user has put on a task.
 const w=new World().user(["task/addTask",[{tid:"t",title:"T"}]]),made=w.ok("create_category",{name:"N"});
 w.user(["task/addTaskCategory",["t",made.category.category_id]]);
 assert.equal(w.states()[made.change_id],"finished");
});

test("a deleted task comes back as it was, in its place, with its own order and links",()=>{
 const w=new World(),at=new Date(2026,10,3,9).getTime();
 w.user(["category/createCategory",[{cid:"k",title:"K"}]],...["a","b","c","d","e"].map(tid=>["task/addTask",[{tid,title:tid,created_at:at}]]));
 w.user(["task/updateTaskPeriod",["b",{due:at+5*DAY,start:at+DAY}]],["task/updateTaskRepeatPeriod",["b","month"]],["task/updateTaskAlert",["b","end","off"]],["task/updateTaskImportant",["b",true]],
  ["task/addTaskCategory",["b","k"]],...["x","y","z"].map((sid,i)=>["task/createSubtask",[{sid,title:sid,created_at:at+i,done:sid==="y",done_at:sid==="y"?at:0},"b"]]),["task/updateSubtaskOrder",["b","z","x",false]],["task/updateTaskDone",["c",true,at]]);
 const strip=reply=>JSON.stringify(reply).replace(/"(subtask|task)_id":"[^"]*"/g,'""'),order=()=>[...indexRows(w.rows).tasks.values()].sort((x,y)=>Number(BigInt(x.fields.sort_rank)-BigInt(y.fields.sort_rank))).map(r=>r.fields.title).join("");
 const was=["b","c","d"].map(task_id=>strip(w.ok("get_task",{task_id})));assert.equal(order(),"abcde");
 const gone=w.ok("delete_tasks",{task_ids:["d","b","c"]}).change_id;assert.equal(order(),"ae");
 const reply=w.ok("undo_change",{change_id:gone});
 assert.deepEqual(reply.items.map(i=>i.old_task_id).sort(),["b","c","d"]);
 const now=Object.fromEntries(reply.items.map(i=>[i.old_task_id,i.task_id]));
 assert.deepEqual(["b","c","d"].map(id=>strip(w.ok("get_task",{task_id:now[id]}))),was);
 assert.equal(order(),"abcde");
 assert.equal(w.row("task",now.b).created_at,at);assert.equal(w.row("task",now.c).done_at,at);
});

test("a deleted category comes back under a new id on the tasks that had it",()=>{
 const w=new World().user(["category/createCategory",[{cid:"k",title:"K",color:"#112233"}]]).user(["category/createCategory",[{cid:"m",title:"M"}]],...["a","b","c"].map(tid=>["task/addTask",[{tid,title:tid,categories:tid==="c"?["m"]:["k","m"]}]]));
 const gone=w.ok("delete_category",{category_id:"k"});assert.equal(gone.tasks_that_had_it,2);
 w.user(["task/deleteTask",["b"]]);
 const reply=w.ok("undo_change",{change_id:gone.change_id}),id=reply.items.find(i=>i.old_category_id==="k").category_id;
 assert.deepEqual(w.ok("list_categories").categories.map(c=>[c.category_id,c.name,c.color]),[[id,"K","#112233"],["m","M",undefined]]);
 assert.deepEqual([w.has("a",id),w.has("c",id)],[true,false]);
 // In the side bar too, which goes by rank.
 assert.ok(BigInt(w.row("category",id).sort_rank)<BigInt(w.row("category","m").sort_rank));
 assert.deepEqual(reply.items.filter(i=>i.task_id).map(i=>[i.task_id,i.result,i.why]),[["b","kept","gone"],["a","back",undefined]]);
});

test("a repeating task finished three times goes back round by round, and its generation only grows",()=>{
 const w=new World().user(["task/addTask",[{tid:"r",title:"R",due_date:new Date(2026,11,20,23,59,59).getTime(),repeat_period:"day"}]],["task/createSubtask",[{sid:"s",title:"s",done:true,done_at:5},"r"]]);
 const due=()=>w.ok("get_task",{task_id:"r"}).due_date,dues=[due()],ids=[],generation=()=>BigInt(w.row("task","r").recurrence_generation);
 for(let i=0;i<3;i++){ids.push(w.ok("complete_tasks",{tasks:[{task_id:"r",expected_due_date:due()}]}).change_id);dues.push(due());}
 assert.equal(w.ok("list_tasks",{status:"done"}).total,3);
 for(const id of [...ids].reverse()){const g=generation();dues.pop();assert.equal(w.ok("undo_change",{change_id:id}).items.length,1);assert.equal(due(),dues.at(-1));assert.ok(generation()>g);}
 assert.equal(w.ok("list_tasks",{status:"done"}).total,0);assert.equal(w.row("subtask","s","r").done_at,5);
 // Finishing the round again makes a new copy instead of meeting the deleted one.
 w.ok("complete_tasks",{tasks:[{task_id:"r",expected_due_date:due()}]});
 // A copy the user wrote in is kept, the task itself goes back.
 const copy=w.ok("list_tasks",{status:"done"}).tasks[0].task_id;w.user(["task/updateTaskMemo",[copy,"mine"]]);
 assert.deepEqual(w.undo(w.history.at(-1).id).map(r=>[r.id,r.result]),[["r","back"],[copy,"kept"]]);
});

test("an AI app undoes only its own changes and hears of others' only that something changed",()=>{
 const w=new World(),other=connection({id:"c2",name:"Codex"}),t=w.ok("create_tasks",{tasks:[{title:"T"}]});
 const mine=w.ok("update_tasks",{tasks:[{task_id:t.tasks[0].task_id,title:"T1"}]}).change_id;
 assert.match(w.no("locked","undo_change",{change_id:t.change_id}),new RegExp(mine));
 const theirs=w.ok("update_tasks",{tasks:[{task_id:t.tasks[0].task_id,title:"T2"}]},other).change_id;
 assert.equal(w.no("not_found","undo_change",{change_id:theirs}),w.no("not_found","undo_change",{change_id:"nothing"}));
 for(const change_id of [t.change_id,mine]){const reply=w.call("undo_change",{change_id});assert.equal(reply.error,"locked");assert.equal(reply.undo_first,undefined);assert.ok(!JSON.stringify(reply).includes(theirs));}
 w.ok("undo_change",{change_id:theirs},other);w.no("nothing_left","undo_change",{change_id:theirs},other);w.ok("undo_change",{change_id:mine});
 // A cut connection's records stay for the user.
 assert.deepEqual(w.activity().map(c=>c.by.name),["Codex","Claude Code","Claude Code"]);
});

test("an AI app finds its own changes again, says what each did and takes one back without knowing its number",()=>{
 const w=new World(),X=connection(),Y=connection({id:"y",name:"Codex"}),day=n=>`2026-12-${n}`;
 w.user(["category/createCategory",[{cid:"W",title:"업무"}]],["task/addTask",[{tid:"r",title:"물 주기",due_date:new Date(2026,11,28,23,59,59).getTime(),repeat_period:"day",repeat_start_at:new Date(2026,11,28,23,59,59).getTime()}]]);
 const made=w.ok("create_tasks",{tasks:[{title:"장보기",due_date:day(31),category_ids:["W"]},{title:"청소"}]}),[a,b]=made.tasks.map(t=>t.task_id);
 const moved=w.ok("update_tasks",{tasks:[{task_id:a,title:"마트",due_date:day(30),due_time:"10:00",memo:"m"}]}),done=w.ok("complete_tasks",{tasks:[{task_id:"r",expected_due_date:day(28)}]});
 const subs=w.ok("update_subtasks",{task_id:b,add:["창문"]}),off=w.ok("delete_category",{category_id:"W"}),gone=w.ok("delete_tasks",{task_ids:[a]});
 const theirs=w.ok("update_tasks",{tasks:[{task_id:b,memo:"y"}]},Y);w.user(["task/updateTaskTitle",[b,"대청소"]]);
 const list=(args={},conn=X)=>w.ok("list_changes",args,conn),rows=list().changes,of=id=>{const {change_id,at,tool,...rest}=list().changes.find(c=>c.change_id===id);return rest;};
 assert.deepEqual(rows.map(c=>[c.change_id,c.tool]),[[gone,"delete_tasks"],[off,"delete_category"],[subs,"update_subtasks"],[done,"complete_tasks"],[moved,"update_tasks"],[made,"create_tasks"]].map(([c,tool])=>[c.change_id,tool]));
 assert.match(rows[0].at,/^2026-12-28 14:30$/);assert.deepEqual([list().today,list().time,list().total],["2026-12-28","14:30",6]);
 const first={undo:"locked",undo_first:gone.change_id};
 assert.deepEqual(of(gone.change_id),{undo:"ok",items:[{title:"마트",did:"deleted",gone:true}]});
 assert.deepEqual(of(off.change_id),{...first,items:[{name:"업무",did:"deleted",gone:true},{title:"마트",did:"changed",changed:["categories"],gone:true}]});
 assert.deepEqual(of(subs.change_id),{undo:"ok",items:[{task_id:b,title:"대청소",did:"changed",changed:["subtasks"],subtasks:{added:1,deleted:0,changed:0}}]});
 assert.deepEqual(of(done.change_id),{undo:"ok",items:[{task_id:"r",title:"물 주기",did:"completed",was:{due_date:day(28)}}]});
 assert.deepEqual(of(moved.change_id),{...first,items:[{title:"마트",did:"changed",changed:["due_date","memo","title"],was:{title:"장보기",due_date:day(31)},gone:true}]});
 assert.deepEqual(of(made.change_id).items.map(i=>[i.title,i.did]),[["대청소","created"],["마트","created"]]);
 // Another connection has its own list; what it changed is in the way without a number.
 assert.deepEqual(list({},Y).changes.map(c=>c.change_id),[theirs.change_id]);
 w.ok("undo_change",{change_id:gone.change_id});const back=of(gone.change_id);assert.equal(back.undo,"nothing_left");assert.equal(w.ok("get_task",{task_id:back.items[0].task_id}).title,"마트");
 w.ok("update_tasks",{tasks:[{task_id:back.items[0].task_id,title:"시장"}]},Y);assert.deepEqual([of(moved.change_id).undo,of(moved.change_id).undo_first],["locked",undefined]);
 // Page by page, and on from the same place when something was changed in between.
 const page=list({limit:4});assert.equal(page.changes.length,4);w.ok("create_category",{name:"새"});
 assert.deepEqual(list({limit:4,cursor:page.next_cursor}).changes.map(c=>c.change_id),[moved.change_id,made.change_id]);
 assert.match(w.no("invalid_input","list_changes",{cursor:theirs.change_id}),/^cursor: /);
 // Another day it is still there; after 14 days it is not.
 w.now+=13*DAY;assert.equal(list().total,7);w.now+=DAY;assert.deepEqual([list().total,list().changes,list().next_cursor],[0,[],undefined]);
 w.no("not_allowed","list_changes",{},connection({read:false}));
});

test("a page of changes fits one message of the helper",()=>{
 const w=new World(),title="가".repeat(490);
 for(let i=0;i<60;i++){const {tasks}=w.ok("create_tasks",{tasks:Array.from({length:20},(_,k)=>({title:k+title}))});w.ok("update_tasks",{tasks:tasks.map(t=>({task_id:t.task_id,title:"나".repeat(500),due_date:"2026-12-31"}))});}
 const seen=[];for(let reply={next_cursor:undefined},n=0;n===0||reply.next_cursor;n++){reply=w.ok("list_changes",{limit:50,...(n?{cursor:reply.next_cursor}:{})});assert.ok(Buffer.byteLength(JSON.stringify(reply))<200*1024);assert.ok(reply.changes.length>0);seen.push(...reply.changes.map(c=>c.change_id));}
 assert.deepEqual(seen,w.history.map(c=>c.id).reverse());
 // A category that was on very many tasks: some of them, and how many are left out.
 w.user(["category/createCategory",[{cid:"W",title:"W"}]],...w.ok("list_tasks",{limit:30}).tasks.map(t=>["task/addTaskCategory",[t.task_id,"W"]]));w.ok("delete_category",{category_id:"W"});
 const [last]=w.ok("list_changes",{limit:1}).changes;assert.deepEqual([last.items.length,last.items[0].name,last.items_left_out],[20,"W",11]);
});

test("records go after 14 days, oldest first even when the clock was wrong",()=>{
 const w=new World(),a=w.ok("create_tasks",{tasks:[{title:"A"}]}),start=w.now;
 w.now=start+400*DAY;w.ok("create_tasks",{tasks:[{title:"future"}]});w.now=start+DAY;const b=w.ok("create_tasks",{tasks:[{title:"B"}]});
 const seq=now=>agent.expired(w.history,now).map(c=>c.seq);
 assert.deepEqual(seq(start+14*DAY-1),[]);assert.deepEqual(seq(start+14*DAY),[1]);assert.deepEqual(seq(start+15*DAY+1000),[1,2,3]);
 w.now=start+14*DAY;w.no("not_found","undo_change",{change_id:a.change_id});assert.throws(()=>w.undo(a.change_id),/CHANGE_NOT_FOUND/);
 w.ok("undo_change",{change_id:b.change_id});
});

test("one change made while the clock was behind takes no newer record with it",()=>{
 const w=new World().user(["task/addTask",[{tid:"x",title:"X"}]]),gone=w.ok("delete_tasks",{task_ids:["x"]}),start=w.now;
 w.now=start-30*DAY;const late=w.ok("create_tasks",{tasks:[{title:"B"}]});w.now=start+60000;
 assert.deepEqual(w.activity().map(c=>[c.id,c.state]),[[late.change_id,"open"],[gone.change_id,"open"]]);
 assert.deepEqual(agent.expired(w.history,w.now),[]);assert.deepEqual(w.undo(gone.change_id).map(r=>r.result),["back"]);
 // It is as old as the newest record before it, and goes with that one.
 assert.deepEqual(agent.expired(w.history,start+14*DAY-1),[]);assert.deepEqual(agent.expired(w.history,start+14*DAY).map(c=>c.seq),[1,2]);
 // The order they are given in says nothing.
 assert.deepEqual(agent.expired([...w.history].reverse(),start+60000),[]);
});

test("a record is stored in rows under 1 MiB and read back the same; a full history refuses changes",()=>{
 const w=new World();
 w.user(["task/addTask",[{tid:"big",title:"big",memo:"가".repeat(60000)}]],...Array.from({length:40},(_,i)=>["task/createSubtask",[{sid:"s"+i,title:"나".repeat(20000)},"big"]]));
 w.ok("delete_tasks",{task_ids:["big"]});w.ok("create_tasks",{tasks:Array.from({length:20},(_,i)=>({title:"t"+i,subtasks:["x"]}))});
 const stored=w.history.flatMap(agent.toRows);
 for(const row of stored){assert.ok(p.encode(row.value).length<1024*1024);assert.ok(row.id.length<256);}
 assert.equal(stored.filter(row=>row.id.startsWith(agent.keyOf(w.history[1]))).length,21);
 const back=agent.fromRows([...stored].sort((a,b)=>a.id<b.id?-1:1).map(row=>({id:row.id,value:p.decode(p.encode(row.value))})));
 assert.deepEqual(back,w.history);
 // Undone from the stored form.
 w.history=back;assert.deepEqual(w.undo(back[0].id).map(r=>r.result),["back"]);
 assert.equal(agent.toRows(w.history[0])[0].value.undone.alias.length,41);
 w.history=[{...w.history[1],bytes:agent.HISTORY_BYTES}];
 w.no("history_full","create_tasks",{tasks:[{title:"one more"}]});w.ok("list_tasks");
});

/* ------------------------------ Random histories ------------------------------ */
// The simulator the rule was proved with (#117.2), on the real module: AGENT_HISTORIES and
// AGENT_SEED run more of them, up to about 1000 at once: the CBOR codec lets go of its memory only
// when a test is over.
const HISTORIES=+process.env.AGENT_HISTORIES||120,SEED=+process.env.AGENT_SEED||7,T0=Date.UTC(2026,11,1);
const ORDER=["title","memo","due","period","nodue","repeat","norepeat","important","addcat","delcat","alert"];
function world(rnd){
 const w=Object.assign(new World({now:T0}),{orders:new Map()}),pick=list=>list[rnd(list.length)],id=prefix=>prefix+w.newId();let stamp=T0;const made=()=>++stamp;
 const live=()=>[...indexRows(w.rows).at.values()];
 // Steps like the tools make them, and some a tool never would.
 w.random=(prefix="")=>{
  const rows=live(),of=type=>rows.filter(r=>r.entityType===type),tasks=of("task"),cats=of("category"),subs=of("subtask"),steps=[],some=(list,n)=>[...list].sort(()=>rnd(3)-1).slice(0,1+rnd(n));
  const kind=pick(["create","create","update","update","update","update","complete","complete","subs","subs","cat","cat","catedit","delete","delsub","delsub","delcat","order","order","suborder","suborder"]);
  if(kind==="create")for(let i=0;i<=rnd(3);i++){const tid=id("t"),due=rnd(3)?T0+DAY*(1+rnd(9)):0;steps.push(["task/addTask",[{tid,title:prefix+tid,memo:rnd(2)?"m":"",due_date:due,repeat_period:due&&!rnd(2)?pick(["day","week"]):"",important:!rnd(3),categories:cats.filter(()=>!rnd(3)).map(c=>c.entityId)}]]);for(let k=rnd(3);k--;)steps.push(["task/createSubtask",[{sid:id("s"),title:"s"+k,created_at:made()},tid]]);}
  if(kind==="update")for(const t of some(tasks,4)){const f=t.fields,a=t.entityId;for(const what of new Set([pick(ORDER),pick(["title","due","addcat","delcat"])])){
   if(what==="title")steps.push(["task/updateTaskTitle",[a,prefix+id("n")]]);if(what==="memo")steps.push(["task/updateTaskMemo",[a,prefix+id("m")]]);
   if(what==="due")steps.push(["task/updateTaskDueDate",[a,T0+DAY*(1+rnd(9))]]);if(what==="period"){const due=T0+DAY*(3+rnd(9));steps.push(["task/updateTaskPeriod",[a,{due,start:due-DAY}]]);}
   if(what==="nodue")steps.push(["task/updateTaskDueDate",[a,0]]);if(what==="repeat"&&f.due_date&&!steps.some(s=>s[1][0]===a))steps.push(["task/updateTaskRepeatPeriod",[a,pick(["day","week","month"])]]);if(what==="norepeat")steps.push(["task/updateTaskRepeatPeriod",[a,""]]);
   if(what==="important")steps.push(["task/updateTaskImportant",[a,!f.important]]);if(what==="alert")steps.push(["task/updateTaskAlert",[a,"end",pick(["on","off"])]]);
   if(what==="addcat"&&cats.length)steps.push(["task/addTaskCategory",[a,pick(cats).entityId]]);
   if(what==="delcat"){const r=rows.find(x=>x.entityType==="taskCategory"&&x.parentId===a);if(r)steps.push(["task/deleteTaskCategory",[a,r.entityId]]);}}}
  if(kind==="complete")for(const t of some(tasks,3))steps.push(["task/updateTaskDone",[t.entityId,t.fields.repeat_period?true:!t.fields.done]]);
  if(kind==="subs"&&tasks.length){const a=pick(tasks).entityId;steps.push(["task/createSubtask",[{sid:id("s"),title:"s",created_at:made()},a]]);for(const s of subs.filter(x=>x.parentId===a))if(rnd(2))steps.push(rnd(2)?["task/updateSubtaskDone",[a,s.entityId,!s.fields.done]]:["task/updateSubtaskTitle",[a,s.entityId,prefix+id("n")]]);}
  if(kind==="cat")steps.push(["category/createCategory",[{cid:id("c"),title:"c"}]]);
  if(kind==="catedit"&&cats.length)steps.push(rnd(2)?["category/updateCategoryTitle",[pick(cats).entityId,prefix+id("n")]]:["category/updateCategoryColor",[pick(cats).entityId,prefix+id("#")]]);
  if(kind==="delete")for(const t of some(tasks,2))steps.push(["task/deleteTask",[t.entityId]]);
  if(kind==="delsub"&&subs.length){const s=pick(subs);steps.push(["task/deleteSubtask",[s.parentId,s.entityId]]);}
  if(kind==="order"&&cats.length)steps.push(["order",[cats.map(c=>c.entityId).sort(()=>rnd(3)-1)]]);
  if(kind==="suborder"&&subs.length){const tid=pick(subs).parentId;steps.push(["order",[subs.filter(s=>s.parentId===tid).map(s=>s.entityId).sort(()=>rnd(3)-1),tid]]);}
  if(kind==="delcat"&&cats.length)steps.push(["category/deleteCategoryInUse",[pick(cats).entityId]]);
  return steps;
 };
 // An AI app's change of these steps, recorded; now and then through the stored form.
 w.change=steps=>{
  if(!steps.length)return null;
  const next=edit(w.rows,steps,w.tick()),change=record(w.rows,next,{id:w.newId(),seq:nextSeq(w.history),at:w.now,by:{id:"c1",name:"x"},tool:"any"});
  w.rows=next;if(change){w.history=[...w.history,change];w.orders.set(change.id,lists(w));}
  if(!rnd(10)){w.history=agent.fromRows(w.history.flatMap(agent.toRows).map(row=>({id:row.id,value:p.decode(p.encode(row.value))})));w.rows=new Map([...w.rows].map(([key,row])=>[key,p.decode(p.encode(JSON.parse(JSON.stringify(row))))]));}
  return change;
 };
 w.standing=()=>states(w.history,indexRows(w.rows));
 return w;
}
// The list with every restored row under its first id.
function canon(w){const names=new Names(w.history);return live(w).map(r=>JSON.stringify([r.entityType,r.parentId?names.first(r.parentId):"",names.first(r.entityId),norm(r.entityType,r.fields)])).sort();}
const live=w=>[...indexRows(w.rows).at.values()];
// The categories and the subtasks of each task in their order, under their first ids.
function lists(w){
 const names=new Names(w.history),index=indexRows(w.rows),out={"":index.inOrder().map(r=>names.first(r.entityId))};
 for(const tid of index.subtasks.keys())out[names.first(tid)]=index.subtasksOf(tid).map(r=>names.first(r.entityId));
 return out;
}
// The same with only the changes that still stand: what is made goes last, and a new order is one of
// the rows it names, on the places they have.
function expectedLists(start,w){
 const names=new Names(w.history),out=Object.fromEntries(Object.entries(start).map(([key,ids])=>[key,[...ids]]));
 for(const c of w.history)if(!c.undone)for(const e of entriesOf(c)){
  const key=e.parent?names.first(e.parent):"",id=names.first(e.id);
  if(e.type==="order"){const ids=e.ids[1].map(x=>names.first(x)).filter(x=>out[key].includes(x)),next=ids.values();out[key]=out[key].map(x=>ids.includes(x)?next.next().value:x);}
  else if(e.type==="task"&&e.kind==="deleted")delete out[id];
  // The subtasks of a finished round go by their ids: as they stood then.
  else if(e.type==="task"&&e.kind==="created"&&!/^t/.test(id))out[id]=[...(w.orders.get(c.id)[id]??[])];
  else if(e.type==="category"||e.type==="subtask"){if(e.kind==="created"&&!out[key]?.includes(id))(out[key]??=[]).push(id);if(e.kind==="deleted"&&out[key])out[key]=out[key].filter(x=>x!==id);}
 }
 for(const key of Object.keys(out))if(key&&!out[key].length)delete out[key];
 return out;
}
// What the list should be with only the changes that still stand: every cell from its last writer.
function expected(start,w){
 const names=new Names(w.history),rows=new Map(start.map(text=>{const [type,parent,id,f]=JSON.parse(text);return [`${type}|${parent}|${id}`,f];}));
 for(const c of w.history)if(!c.undone)for(const e of entriesOf(c)){
  const key=`${e.type}|${e.parent?names.first(e.parent):""}|${names.first(e.id)}`;
  if(e.kind==="order")continue;
  if(e.kind==="deleted")rows.delete(key);else if(e.kind==="created")rows.set(key,norm(e.type,e.fields));
  else{const f={...rows.get(key)};for(const [name,[,after]] of Object.entries(e.cells))if(after===null)delete f[name];else f[name]=after;rows.set(key,norm(e.type,f));}
 }
 return [...rows].map(([key,f])=>{const [type,parent,id]=key.split("|");return JSON.stringify([type,parent,id,f]);}).sort();
}

test("a subtask deleted under 2.8.0, which kept no order, comes back by its age once the list was reordered",()=>{
 const w=new World().user(["task/addTask",[{tid:"t",title:"t"}]]),subs=()=>indexRows(w.rows).subtasksOf("t"),named=()=>subs().map(r=>r.fields.title).join("");
 w.ok("update_subtasks",{task_id:"t",add:[..."12345"]});
 const id=n=>subs().find(r=>r.fields.title===n).entityId,gone=w.ok("delete_subtasks",{task_id:"t",subtask_ids:[id("2")]}).change_id;
 for(const c of w.history)for(const part of c.parts)delete part.near;
 const swap=w.ok("update_subtasks",{task_id:"t",order:[..."1354"].map(id)}).change_id;
 w.undo(gone);assert.equal(named(),"12354");w.undo(swap);assert.equal(named(),"12345");
});

test("random histories: any allowed order of undos leaves exactly the changes that stand, down to the start",()=>{
 const rnd=rng(SEED),count={undos:0,locked:0,over:0,exact:0};
 // The one limit (design 7): a row whose making is taken back while a later order that names it stands. Its list can then be a little off.
 const named=(w,c)=>{const names=new Names(w.history),made=new Set(entriesOf(c,"created").map(e=>names.first(e.id)));return w.history.some(o=>!o.undone&&o.seq>c.seq&&entriesOf(o,"order").some(e=>e.ids[0].some(id=>made.has(names.first(id)))));};
 for(let h=0;h<HISTORIES;h++){
  let exact=true;const placed=(order,w,note)=>{if(exact){assert.deepEqual(lists(w),expectedLists(order,w),note);count.exact++;}};
  const w=world(rnd);for(let i=0;i<4;i++)w.change(w.random());
  w.history=[];const start=canon(w),order=lists(w);
  for(let i=0,n=3+rnd(12);i<n;i++)w.change(w.random());
  assert.deepEqual(canon(w),expected(start,w),"replay");assert.deepEqual(lists(w),expectedLists(order,w),`history ${h}, replay of the order`);
  for(let more=3;w.history.some(c=>!c.undone);){
   if(more&&!rnd(6)){more--;w.change(w.random());assert.deepEqual(canon(w),expected(start,w),"a new change after an undo");}
   const at=w.standing(),can=w.history.filter(c=>at.get(c.id).state==="open");
   count.locked+=[...at.values()].filter(s=>s.state==="locked").length;
   // Nobody else edited: only an order can be left with nothing, when what it moved was made before and that was taken back.
   const over=w.history.filter(c=>at.get(c.id).state==="finished");
   if(over.length){assert.ok(over.every(c=>entriesOf(c).every(e=>e.type==="order")),"nobody else edited");w.history=w.history.map(c=>over.includes(c)?{...c,undone:{alias:[],result:[]}}:c);count.over+=over.length;placed(order,w,`history ${h}, finished orders`);continue;}
   assert.ok(can.length,"never stuck");
   // By the user or by the AI app itself: with nothing hidden the two are the same.
   const c=can[rnd(can.length)];exact&&=!named(w,c);
   const result=rnd(3)?w.undo(c.id):w.ok("undo_change",{change_id:c.id}).items;count.undos++;
   assert.ok(result.every(r=>r.result==="back"),"nothing is left behind");
   assert.deepEqual(canon(w),expected(start,w),`history ${h}, undo ${c.seq}`);placed(order,w,`history ${h}, order after undo ${c.seq}`);
  }
  assert.deepEqual(canon(w),start,"all undone is the start");
 }
 assert.ok(count.undos>HISTORIES*3&&count.locked>HISTORIES&&count.exact>count.undos*0.8,JSON.stringify(count));
});

test("random histories with the user's edits in between: their values are never overwritten",()=>{
 const rnd=rng(SEED+1),count={own:0,undos:0,partial:0,finished:0};
 for(let h=0;h<HISTORIES;h++){
  const w=world(rnd),own=new Map();for(let i=0;i<3;i++)w.change(w.random());
  w.history=[];
  const cellsOf=(c,see)=>{const names=new Names(w.history);for(const e of entriesOf(c))see(e,`${e.type}|${names.first(e.id)}|`);};
  const drop=prefix=>{for(const key of [...own.keys()])if(key.startsWith(prefix))own.delete(key);};
  const user=()=>{
   const c=w.change(w.random("U-"));if(!c)return;
   w.history=w.history.filter(x=>x.id!==c.id);
   cellsOf(c,(e,at)=>{if(e.kind==="changed")for(const [name,[,after]] of Object.entries(e.cells))own.set(at+name,after);else if(e.kind==="deleted")drop(at);});
  };
  for(let i=0;i<9;i++)if(!rnd(3))user();else{const c=w.change(w.random());if(c)cellsOf(c,(e,at)=>{if(e.kind==="deleted")drop(at);if(e.kind==="changed")for(const name of Object.keys(e.cells))own.delete(at+name);});}
  const holds=note=>{
   const names=new Names(w.history),rows=new Map(live(w).map(r=>[`${r.entityType}|${names.first(r.entityId)}`,r]));
   for(const [key,value] of own){const [type,id,name]=key.split("|"),row=rows.get(`${type}|${id}`);count.own++;
    assert.ok(row,`${note}: a row the user edited is gone, ${key}`);assert.deepEqual(norm(type,row.fields)[name]??null,value,`${note}: ${key}`);}
  };
  holds("before");
  for(;;){
   if(!rnd(5))user();
   const at=w.standing(),can=w.history.filter(c=>at.get(c.id).state==="open");
   if(!can.length){assert.ok([...at.values()].every(s=>s.state==="undone"||s.state==="finished"),"never stuck");count.finished+=[...at.values()].filter(s=>s.state==="finished").length;break;}
   const c=can[rnd(can.length)];
   // A value the user set to what the change had left counts as the change's.
   cellsOf(c,(e,prefix)=>{for(const [key,value] of [...own])if(key.startsWith(prefix)){const name=key.slice(prefix.length),left=e.kind==="changed"?e.cells[name]?.[1]:e.kind==="created"?norm(e.type,e.fields)[name]??null:undefined;if(left!==undefined&&JSON.stringify(left)===JSON.stringify(value))own.delete(key);}});
   const result=w.undo(c.id);count.undos++;if(result.some(r=>r.result!=="back"))count.partial++;
   holds(`history ${h}, undo ${c.seq}`);
  }
 }
 assert.ok(count.own>HISTORIES&&count.partial&&count.finished,JSON.stringify(count));
});

test("a finished round whose task has moved on stays finished: its copy and the marks of the next round are left alone",()=>{
 const due=new Date(2026,11,28,23,59,59).getTime(),make=()=>new World().user(["task/addTask",[{tid:"r",title:"r",memo:"m",due_date:due,repeat_period:"day"}]],["task/createSubtask",[{sid:"s",title:"s"},"r"]],["task/updateSubtaskDone",["r","s",true]],["task/addTask",[{tid:"o",title:"o"}]]);
 const finish=(w,...more)=>w.ok("complete_tasks",{tasks:[{task_id:"r",expected_due_date:"2026-12-28"},...more]}).change_id,copies=w=>w.ok("list_tasks",{status:"done"}).tasks.filter(t=>t.title==="r").map(t=>t.due_date).sort();
 const ways={"the next round was finished":["task/updateTaskDone",["r",true]],"its date was moved":["task/updateTaskDueDate",["r",due+9*DAY]],"it was deleted":["task/deleteTask",["r"]]};
 for(const [way,step] of Object.entries(ways)){
  const w=make(),id=finish(w);w.user(step);const before=JSON.stringify([...w.rows]);
  assert.equal(w.states()[id],"finished",way);assert.throws(()=>w.undo(id),/CHANGE_FINISHED/);w.no("nothing_left","undo_change",{change_id:id});
  assert.equal(JSON.stringify([...w.rows]),before);assert.ok(copies(w).includes("2026-12-28"));
  // The rest of the same call still goes back, and only the task that moved on is named.
  const v=make(),both=finish(v,{task_id:"o"});v.user(step);
  assert.deepEqual(v.undo(both).map(r=>[r.id,r.result]).sort(),[["o","back"],["r","kept"]],way);assert.equal(v.row("task","o").done,false);assert.ok(copies(v).includes("2026-12-28"));
  if(way!=="it was deleted")assert.equal(v.row("subtask","s","r").done,false);
 }
 const w=make(),id=finish(w);assert.deepEqual(w.undo(id).map(r=>[r.id,r.result]),[["r","back"]]);
 assert.deepEqual(copies(w),[]);assert.equal(w.row("task","r").due_date,due);assert.equal(w.row("subtask","s","r").done,true);
});

test("two deletions taken back one after the other leave the order as it was",()=>{
 const names=["A","B","C","D","E"],order=(w,type)=>[...w.rows.values()].filter(r=>r.entityType===type).sort((a,b)=>Number(BigInt(a.fields.sort_rank)-BigInt(b.fields.sort_rank))).map(r=>r.fields.title).join("");
 const sets=names.flatMap((a,i)=>[[a],...names.slice(i+1).map(b=>[a,b])]);
 for(const one of sets)for(const two of sets.filter(s=>!s.some(x=>one.includes(x))))for(const back of [[1,0],[0,1]]){
  const w=new World().user(...names.map(t=>["task/addTask",[{tid:t,title:t}]])),ids=[one,two].map(task_ids=>w.ok("delete_tasks",{task_ids}).change_id);
  for(const n of back)w.undo(ids[n]);assert.equal(order(w,"task"),"ABCDE",one+" then "+two+", back "+back);
 }
 const w=new World().user(...["a","b","c"].map(c=>["category/createCategory",[{cid:c,title:c}]])),ids=["a","b","c"].map(category_id=>w.ok("delete_category",{category_id}).change_id);
 for(const id of ids.reverse())w.undo(id);assert.equal(order(w,"category"),"abc");
 // Its old place is taken: next to it.
 const v=new World().user(["task/addTask",[{tid:"x",title:"x"}]],["task/addTask",[{tid:"y",title:"y"}]]),gone=v.ok("delete_tasks",{task_ids:["y"]}).change_id;
 v.user(["task/addTask",[{tid:"z",title:"z"}]]);v.undo(gone);assert.equal(new Set([...v.rows.values()].map(r=>r.fields.sort_rank)).size,3);
});

test("a category or subtask that comes back finds its place in the order of today",()=>{
 const cats=w=>indexRows(w.rows).inOrder().map(r=>r.fields.title).join(""),subs=w=>indexRows(w.rows).subtasksOf("t").map(r=>r.fields.title).join("");
 for(const back of [[2,1,0],[1,0,2],[1,2,0]]){
  // Ordered, one deleted, ordered again. The deletion can go first, the first order only after the second.
  const w=new World().user(...["a","b","c"].map(cid=>["category/createCategory",[{cid,title:cid}]]),["task/addTask",[{tid:"t",title:"t"}]],...["a","b","c"].map(sid=>["task/createSubtask",[{sid,title:sid},"t"]]));
  const ids=[["reorder_categories",{category_ids:["c","b","a"]}],["delete_category",{category_id:"b"}],["reorder_categories",{category_ids:["a","c"]}]].map(([tool,args])=>w.ok(tool,args).change_id);
  const own=[["update_subtasks",{order:["c","b","a"]}],["delete_subtasks",{subtask_ids:["b"]}],["update_subtasks",{order:["a","c"]}]].map(([tool,args])=>w.ok(tool,{task_id:"t",...args}).change_id);
  const can=n=>n!==0||w.history.find(c=>c.id===ids[2]).undone;
  for(const n of back)if(can(n)){w.undo(ids[n]);w.ok("undo_change",{change_id:own[n]});}else{assert.throws(()=>w.undo(ids[n]),/CHANGE_LOCKED/);w.no("locked","undo_change",{change_id:own[n]});}
  if(back[1]===0){assert.deepEqual([cats(w),subs(w)],["cba","cba"]);w.undo(ids[0]);w.undo(own[0]);}
  assert.deepEqual([cats(w),subs(w)],["abc","abc"],"undone "+back);
 }
 // An order that only a deleted one is left of waits for it, and is over when its category was new and is gone for good.
 const w=new World().user(["category/createCategory",[{cid:"a",title:"a"}]]),made=w.ok("create_category",{name:"n"}),n=made.category.category_id,order=w.ok("reorder_categories",{category_ids:[n,"a"]}).change_id,gone=w.ok("delete_category",{category_id:n}).change_id;
 assert.deepEqual([w.states()[order],w.ok("list_changes").changes.find(c=>c.change_id===order).undo_first],["locked",gone]);
 w.undo(gone);assert.equal(cats(w),"na");assert.equal(w.states()[order],"open");
 w.undo(made.change_id);assert.equal(w.states()[order],"finished");assert.equal(w.ok("list_changes").changes.find(c=>c.change_id===order).undo,"nothing_left");
 // Subtasks of one moment have only their ids to go by, and a restored one has a new id.
 for(const tool of ["delete_subtasks","delete_tasks"]){
  const v=new World({prefix:"0"}).user(["task/addTask",[{tid:"t",title:"t"}]],...["p","q","r"].map(sid=>["task/createSubtask",[{sid,title:sid,created_at:7},"t"]]));
  const reply=v.ok(tool,tool==="delete_tasks"?{task_ids:["t"]}:{task_id:"t",subtask_ids:["q","r"]});v.prefix="z";let k=9;v.newId=()=>"0"+(k--);v.undo(reply.change_id);
  const tid=new Names(v.history).now("t");assert.equal(indexRows(v.rows).subtasksOf(tid).map(r=>r.fields.title).join(""),"pqr",tool);
 }
});

test("the order of the list is the one the changes that stand make, in whatever order they are taken back",()=>{
 const other=connection({id:"c2",name:"Codex"}),titles=(w,kind)=>(kind==="cats"?indexRows(w.rows).inOrder():indexRows(w.rows).subtasksOf(new Names(w.history).now("t"))).map(r=>r.fields.title).join("");
 // Steps on the list `names`: "=bac" a new order, "-b" a deletion, "+n" a new one, "u1" and "a1" the user and the AI app take back
 // the first change, ">bc" and "<bc" the user drags b behind or before c, "T" the task goes and comes back. A * is another AI app.
 const play=(kind,names,steps)=>{
  const w=new World().user(["task/addTask",[{tid:"t",title:"t"}]],...[...names].map(n=>kind==="cats"?["category/createCategory",[{cid:n,title:n}]]:["task/createSubtask",[{sid:n,title:n},"t"]]));
  const tid=()=>new Names(w.history).now("t"),id=n=>live(w).find(r=>(r.entityType==="category"||r.entityType==="subtask")&&r.fields.title===n).entityId,did=[];
  for(const text of steps.split(" ")){
   const conn=text.endsWith("*")?other:connection(),step=text.replace("*",""),rest=step.slice(1),ids=()=>[...rest].map(id);
   if(step[0]==="=")did.push(kind==="cats"?w.ok("reorder_categories",{category_ids:ids()},conn):w.ok("update_subtasks",{task_id:tid(),order:ids()},conn));
   if(step[0]==="-")did.push(kind==="cats"?w.ok("delete_category",{category_id:id(rest)},conn):w.ok("delete_subtasks",{task_id:tid(),subtask_ids:ids()},conn));
   if(step[0]==="+")did.push(kind==="cats"?w.ok("create_category",{name:rest},conn):w.ok("update_subtasks",{task_id:tid(),add:[rest]},conn));
   if(step[0]==="u")w.undo(did[rest-1].change_id);if(step[0]==="a")w.ok("undo_change",{change_id:did[rest-1].change_id},conn);
   if(step[0]===">"||step[0]==="<")w.user(kind==="cats"?["category/updateCategoryOrder",[id(rest[0]),id(rest[1]),step[0]===">"]]:["task/updateSubtaskOrder",[tid(),id(rest[0]),id(rest[1]),step[0]===">"]]);
   if(step==="N")w.user(kind==="cats"?["category/createCategory",[{cid:"u",title:"u"}]]:["task/createSubtask",[{sid:"u",title:"u"},tid()]]);
   if(step==="T")w.undo(w.ok("delete_tasks",{task_ids:[tid()]}).change_id);
  }
  return titles(w,kind);
 };
 for(const [names,steps,want] of [
  ["ab","=ba u1 =ba -b u3","ba"],["abcd","=dcba u1 =dcba -b a3","dcba"], // the first order was taken back before the deletion
  ["abcd","-b =cda -c u1 u2 u3","abcd"],["abcd","-b =cda -c u3 u2 u1","abcd"],
  ["ab","-b +n =na u1 u2 u3","ab"],["ab","-b N =ua u1 u2","abu"],["ab","-b N =ua u2 u1","abu"],
  ["abc","-c -b u1 =ca u2","cba"],["abc","=bca* -c u1 a2","abc"],["abc","=bca* -c u1 u2","abc"],["abcd","-c =bad* a1 u2","abcd"],
  ["abc","-b >ac u1","cab"],["abc","-b u1 >bc T","acb"], // where the user put them stays
 ])for(const kind of ["cats","subs"])assert.equal(play(kind,names,steps),want,`${kind} ${names}: ${steps}`);
 // Next to a secret category that the AI app does not see, a category comes back on the side of it where it was, whoever takes it back.
 for(const at of [1,2,3])for(const by of ["user","app"]){
  const names=["a","b","c"].toSpliced(at,0,"S"),w=new World().user(...names.map(cid=>["category/createCategory",[{cid,title:cid,secret:cid==="S"}]])),gone=w.ok("delete_category",{category_id:"b"}).change_id;
  if(by==="user")w.undo(gone);else w.ok("undo_change",{change_id:gone});assert.equal(titles(w,"cats"),names.join(""),by);
 }
 // An order with nothing left to put back waits only for a deletion that would change that.
 const w=new World().user(...["a","b","c"].map(cid=>["category/createCategory",[{cid,title:cid}]])),order=ids=>w.ok("reorder_categories",{category_ids:ids}).change_id;
 const one=order(["b","a","c"]),made=w.ok("create_category",{name:"n"}),two=order(["b","a",made.category.category_id,"c"]);w.undo(made.change_id);assert.deepEqual([w.states()[one],w.states()[two]],["open","finished"]);
 w.ok("delete_category",{category_id:"c"});assert.deepEqual([w.states()[one],w.states()[two]],["open","finished"]);
 // What another AI app did to a category that this one deleted since is in the way of its own order.
 const v=new World().user(...["a","b","c"].map(cid=>["category/createCategory",[{cid,title:cid}]])),mine=v.ok("reorder_categories",{category_ids:["b","a","c"]}).change_id;
 v.ok("reorder_categories",{category_ids:["b","c","a"]},other);v.ok("delete_category",{category_id:"c"});assert.equal(v.states()[mine],"locked");v.no("locked","undo_change",{change_id:mine});
});

test("deleted tasks come back to their place after a later edit has numbered the whole list again",()=>{
 const list=w=>[...w.rows.values()].filter(r=>r.entityType==="task").sort((a,b)=>BigInt(a.fields.sort_rank)<BigInt(b.fields.sort_rank)?-1:1),titles=w=>list(w).map(r=>r.fields.title).join(" ");
 for(const by of ["user","app","older app"])for(const [count,from,gone] of [[120,10,12],[120,10,1],[60,3,5],[120,0,4],[120,100,20]]){
  const all=Array.from({length:count},(_,i)=>"T"+i),w=new World();for(const t of all)w.user(["task/addTask",[{tid:t,title:t}]]);
  const id=w.ok("delete_tasks",{task_ids:all.slice(from,from+gone)}).change_id;
  if(by==="user")w.user(["task/addTask",[{tid:"new",title:"new"}]]);else if(by==="app")w.ok("create_tasks",{tasks:[{title:"new"}]});
  // Phone 2.2.0 and PC 2.7.0 number every task again when they add one.
  else{w.user(["task/addTask",[{tid:"new",title:"new"}]]);const now=list(w);w.rows=new Map([...w.rows].map(([key,r])=>{const at=now.findIndex(x=>x.entityId===r.entityId);return [key,r.entityType==="task"?{...r,fields:{...r.fields,sort_rank:String(4294967296n*BigInt(at+1))}}:r];}));}
  assert.ok(w.undo(id).every(r=>r.result==="back"));assert.equal(titles(w),[...all,"new"].join(" "),`${by}: ${gone} of ${count} from ${from}`);
 }
 // The last ones: what was made since goes after them, and one taken from between them goes back there.
 const v=new World();for(const t of ["W","X","Z","Y"])v.user(["task/addTask",[{tid:t,title:t}]]);
 const [z,xy]=[["Z"],["X","Y"]].map(task_ids=>v.ok("delete_tasks",{task_ids}).change_id);v.user(["task/addTask",[{tid:"n",title:"n"}]]);
 v.undo(xy);assert.equal(titles(v),"W X Y n");v.undo(z);assert.equal(titles(v),"W X Z Y n");
 // A neighbour has gone too: next to the other one, or a place further by its old rank.
 const w=new World();for(let i=0;i<100;i++)w.user(["task/addTask",[{tid:"T"+i,title:"T"+i}]]);
 const id=w.ok("delete_tasks",{task_ids:["T20"]}).change_id;w.user(["task/deleteTask",["T21"]],["task/addTask",[{tid:"n1",title:"n1"}]]);w.undo(id);
 assert.match(titles(w),/T19 (T22 )?T20 /);
});

test("a deletion that was never sent is not taken back a second time",()=>{
 // The user chose the other device's version in the conflict review: the rows are there again.
 const w=new World().user(["task/addTask",[{tid:"t",title:"t"}]],["task/createSubtask",[{sid:"s",title:"s"},"t"]]),rows=w.rows,id=w.ok("delete_tasks",{task_ids:["t"]}).change_id;
 w.rows=rows;assert.equal(w.states()[id],"finished");assert.throws(()=>w.undo(id),/CHANGE_FINISHED/);
});
