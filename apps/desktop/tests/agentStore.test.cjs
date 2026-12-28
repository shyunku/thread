const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs"),{agent,connection,READS,clone}=require("./agentWorld.cjs");
const {sendOrder}=require("@thread/e2ee/src/applicationAdapter"),{identity}=require("@thread/e2ee/src/model/optimistic"),{prepareSchedule}=require("@thread/e2ee/src/recurrence"),{createHash,randomBytes}=require("node:crypto");
const p=require("../public/electron/e2ee/protocol");

// The rules on real encrypted stores of two devices (#117): rows out of the store, changed rows
// into its queue, the record next to them, all in one transaction, as index.js asks for. commit()
// stands in for the adapter's coming method, and the "recovery" bucket for the coming "agent" one.
const mapKey=key=>"$application-object-"+createHash("sha256").update(key).digest("hex"),PLACE="agent/";
function history(store){const all=[];for(let after=PLACE;;){const page=store.entries("recovery",after,256).filter(e=>e.id.startsWith(PLACE+"change/"));all.push(...page);if(page.length<256)break;after=page.at(-1).id;}return agent.fromRows(all.map(({id,value})=>({id:id.slice(PLACE.length),value})));}
function commit(device,work){
 const {replica,store,app}=device;
 return store.transaction(db=>{
  const objects=app.objects(),before=new Map([...objects].map(([key,item])=>[key,item.row])),done=work(before,history(store)),changes=[];
  for(const [key,raw] of done.rows){
   const old=objects.get(key);if(old&&raw===old.row)continue;
   const row=clone(raw);prepareSchedule(row);
   if(old&&p.encode(clone(old.row)).equals(p.encode(row)))continue;
   assert.ok(old||!db.get("recovery",mapKey(key)),"an id is never made twice");
   const objectId=old?.object.objectId||randomBytes(16).toString("hex"),deleted=row.operation==="delete";
   db.put("recovery",mapKey(key),objectId);changes.push({row,change:{objectId,baseVersion:old?.object.version||"0",deleted,fields:deleted?[]:[{slot:0,value:row}]}});
  }
  if(changes.length)replica.enqueueSplit(sendOrder(changes));
  // An undo writes the head again, the parts never change.
  if(done.record)for(const {id,value} of done.stored??agent.toRows(done.record))db.put("recovery",PLACE+id,value);
  if(done.fail)throw Error("STOP");
  return done;
 });
}
const NOW=Date.UTC(2026,11,28,5);
function client(device,clock){
 const ctx=(rows,list,conn)=>({rows,connection:conn,history:list,accountId:"fixture",now:clock.now+=1000});
 const call=(tool,args={},conn=connection())=>{
  try{
   const input=agent.check(tool,args);
   if(READS.includes(tool))return agent.read(tool,input,ctx(new Map([...device.app.objects()].map(([key,item])=>[key,item.row])),[],conn)).reply;
   return commit(device,(rows,list)=>{const done=agent.change(tool,input,ctx(rows,list,conn));return tool==="undo_change"?{...done,stored:agent.toRows(done.record).slice(0,1)}:done;}).reply;
  }catch(error){if(!error.agent)throw error;return agent.refusal(error);}
 };
 return {call,ok:(...args)=>{const reply=call(...args);assert.equal(reply.error,undefined,JSON.stringify(reply));return reply;},
  undo:id=>commit(device,(rows,list)=>{const done=agent.undo(id,ctx(rows,list,null));return {...done,stored:agent.toRows(done.record).slice(0,1)};}).result};
}
const shape=lists=>JSON.stringify(lists,(key,value)=>["version","updated_at"].includes(key)?undefined:value);

test("tools, undo and sync on two real devices: both end with the same lists and nothing is left in conflict",async t=>{
 const clock={now:NOW},{a,b,settle}=await twoDevices(t,{now:()=>clock.now}),c=client(a,clock),same=async()=>{await settle();assert.equal(shape(a.lists()),shape(b.lists()));};
 const {category}=c.ok("create_category",{name:"일"});
 const made=c.ok("create_tasks",{tasks:[{title:"A",due_date:"2026-12-28",repeat:"day",category_ids:[category.category_id],subtasks:["a","b"],memo:"메모"},...Array.from({length:19},(_,i)=>({title:"t"+i,subtasks:["x","y","z"]}))]});
 await same();
 const [first,second]=made.tasks.map(x=>x.task_id);
 const done=[c.ok("complete_tasks",{tasks:[{task_id:first,expected_due_date:"2026-12-28"}]}).change_id];await same();
 done.push(c.ok("complete_tasks",{tasks:[{task_id:first,expected_due_date:c.ok("get_task",{task_id:first}).due_date}]}).change_id);
 // The phone edits something else at the same time.
 b.edit("task/updateTaskMemo",second,"폰에서");await same();
 const edited=c.ok("update_tasks",{tasks:[{task_id:first,title:"A2"},{task_id:second,title:"B2",memo:"덮어씀"}]}).change_id;await same();
 b.edit("task/updateTaskTitle",second,"폰 제목");await same();
 const gone=c.ok("delete_tasks",{task_ids:[first]}).change_id,cut=c.ok("delete_category",{category_id:category.category_id}).change_id;await same();
 // The deleted task had that category, so the later delete of it goes first, then the task's.
 assert.equal(c.call("undo_change",{change_id:done[1]}).undo_first,cut);
 assert.deepEqual(c.undo(cut).map(r=>r.result).sort(),["back","back","back"]);await same(); // the category and the two finished copies
 assert.equal(c.call("undo_change",{change_id:done[1]}).undo_first,gone);
 // What the task had when it went is there again: the category under its new id.
 const back=c.ok("undo_change",{change_id:gone}).items[0].task_id;await same();
 const task=c.ok("get_task",{task_id:back});assert.deepEqual([task.title,task.memo,task.repeat,task.subtasks.length],["A2","메모","day",2]);assert.deepEqual(task.category_ids,c.ok("list_categories").categories.map(x=>x.category_id));
 assert.deepEqual(Object.fromEntries(c.undo(edited).map(r=>[r.id,r.result])),{[back]:"back",[second]:"part"});await same();
 assert.deepEqual([c.ok("get_task",{task_id:second}).title,c.ok("get_task",{task_id:second}).memo],["폰 제목","폰에서"]);
 for(const id of done.reverse()){assert.deepEqual(c.undo(id).map(r=>r.result),["back"]);await same();}
 assert.equal(c.ok("get_task",{task_id:back}).due_date,"2026-12-28");assert.equal(c.ok("list_tasks",{status:"done"}).total,0);
 // The task the phone wrote in stays, the 19 others go.
 const result=c.undo(made.change_id);assert.deepEqual([result.filter(r=>r.result==="back").length,result.filter(r=>r.result==="kept").map(r=>r.id)],[19,[second]]);await same();
 assert.equal(b.lists().tasks.length,1);
});

test("a call that fails half way leaves neither a change nor a record",async t=>{
 const clock={now:NOW},{a}=await twoDevices(t,{now:()=>clock.now}),c=client(a,clock);
 c.ok("create_tasks",{tasks:[{title:"A"}]});const before=[shape(a.lists()),a.store.entries("outbox","",256).length,history(a.store).length];
 const ctx=(rows,list)=>({rows,connection:connection(),history:list,accountId:"fixture",now:clock.now+=1000});
 assert.throws(()=>commit(a,(rows,list)=>({...agent.change("create_tasks",agent.check("create_tasks",{tasks:[{title:"B"}]}),ctx(rows,list)),fail:true})),/STOP/);
 assert.deepEqual([shape(a.lists()),a.store.entries("outbox","",256).length,history(a.store).length],before);
 // Cut while it waited: the rights are read again inside.
 assert.throws(()=>commit(a,(rows,list)=>agent.change("create_tasks",{tasks:[{title:"B"}]},{...ctx(rows,list),connection:null})),e=>e.agent.error==="not_allowed");
 assert.equal(a.lists().tasks.length,1);
});

test("a secret task stays hidden when another device deletes its category meanwhile",async t=>{
 const clock={now:NOW},{a,b,settle}=await twoDevices(t,{now:()=>clock.now}),c=client(a,clock);
 a.edit("category/createCategory",{cid:"S",title:"Diary",secret:true,locked:true});a.edit("task/addTask",{tid:"old",title:"SECRET old",categories:["S"]});await settle();
 a.edit("task/addTask",{tid:"new",title:"SECRET new",memo:"SECRET memo",categories:["S"]});b.edit("category/deleteCategoryWithTasks","S");
 const hidden=()=>{assert.equal(c.ok("list_tasks",{status:"any"}).tasks.some(x=>/SECRET/.test(x.title)),false);assert.equal(c.call("get_task",{task_id:"new"}).error,"not_found");assert.ok(!JSON.stringify(c.ok("list_categories")).includes("Diary"));};
 await settle();hidden();
 // Also after the next edit, which sends the category again.
 c.ok("create_tasks",{tasks:[{title:"other"}]});hidden();await settle();hidden();
 assert.equal(a.lists().tasks.some(x=>x.tid==="new"),true);
});
