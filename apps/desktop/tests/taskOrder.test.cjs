const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
require("../public/electron/e2ee/platform");
const {optimistic,identity}=require("@thread/e2ee/src/model/optimistic");
const {command,expand,entityLists}=require("@thread/e2ee/src/model/entities");
const {completeRecurring}=require("@thread/e2ee/src/recurrence");

const GAP=4294967296n,DAY=86400000,due=Date.parse("2026-10-21T14:59:00Z");
// An edit that is not a composite may change this many objects (replica.enqueue).
const LIMIT=100;
// Synthetic local vault; no network, no user data.
function adapter(t,now){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-task-order-"));
 const scope={environment:"development",accountId:"fixture",vaultId:"vault"};
 const store=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,2),scope,create:true});
 t.after(()=>{store.close();fs.rmSync(dir,{recursive:true,force:true});});
 const replica=new EncryptedReplica(store,{vaultId:"vault",epoch:"1",deviceId:"owner"});
 return {app:new ApplicationAdapter(replica,now?{now}:{}),replica,store};
}
const tid=i=>"t"+String(i).padStart(4,"0");
const taskRow=(id,rank,fields)=>({entityType:"task",entityId:id,operation:"upsert",version:"1",
 fields:{title:id,memo:"",done:false,done_at:0,due_date:0,repeat_period:"",repeat_start_at:0,recurrence_generation:"0",created_at:1,updated_at:1,sort_rank:String(rank),...fields}});
// `count` tasks ranked as the released versions leave them: (i+1)*GAP. repeat: positions of daily tasks.
const released=(count,repeat=[])=>Array.from({length:count},(_,i)=>taskRow(tid(i),BigInt(i+1)*GAP,repeat.includes(i)?{due_date:due,repeat_period:"day",repeat_start_at:due}:{}));
// Puts rows in the vault as already synced ones, so a big list needs no thousands of edits.
function seed(store,rows){
 store.transaction(db=>rows.forEach((row,i)=>{
  const objectId=i.toString(16).padStart(32,"0"),value={objectId,version:"1",deleted:false,fields:[{slot:0,value:row}]};
  db.put("confirmed",objectId,value);db.put("visible",objectId,{...value,pending:false});
 }));
}
const order=app=>app.lists().tasks.map(row=>row.tid);
const task=(app,id)=>app.lists().tasks.find(row=>row.tid===id);
const changedRows=replica=>replica.pending().at(-1).value.changes.length;

// The same edits on a plain row map, without encryption, for long sequences. Counts the rows each edit changes.
function model(rows,accountId="fixture"){
 const map=new Map(rows.map(row=>[identity(row),row]));let clock=due;
 const view=()=>({rows:[...map.values()]});
 const run=(topic,args)=>{
  const before=new Map(map),action=command(topic,args,view());
  if(action.operation==="completeRecurringTask")completeRecurring(map,action,accountId,clock);
  else optimistic(map,{...action,localTime:clock});
  let changed=0;for(const [key,row] of map)if(before.get(key)!==row)changed++;
  return changed;
 };
 return {map,view,run,
  // completeRecurring edits the completed row in place (the adapter hands it copies).
  complete(id){
   const key=identity({entityType:"task",entityId:id}),row=map.get(key);
   map.set(key,{...row,fields:{...row.fields}});clock=row.fields.due_date;
   const before=new Map([...map].map(([k,r])=>[k,JSON.stringify(r.fields)]));
   run("task/updateTaskDone",[id,true]);
   let changed=0;for(const [k,r] of map)if(before.get(k)!==JSON.stringify(r.fields))changed++;
   return changed;
  },
  undo(id,dueDate){for(const [topic,args] of expand("task/undoRecurringCompletion",[id,{due_date:dueDate}],view(),clock,{accountId}))optimistic(map,{...command(topic,args,view()),localTime:clock});},
  drop(id){run("task/deleteTask",[id]);map.delete(identity({entityType:"task",entityId:id}));},
  order(){return entityLists(view()).tasks.map(row=>row.tid);},
  ranks(){return entityLists(view()).tasks.map(row=>BigInt(row.sort_rank));}};
}
// Names the first wrong row; a diff of thousands of rows would take minutes to build.
function sameOrder(list,expected,label=""){
 const at=expected.findIndex((id,i)=>id!==list[i]);
 assert.ok(at<0&&list.length===expected.length,`${label} row ${at}: ${list.slice(Math.max(0,at-2),at+3)} instead of ${expected.slice(Math.max(0,at-2),at+3)} (${list.length}/${expected.length} rows)`);
}
const strict=ranks=>ranks.every((rank,i)=>rank>(i?ranks[i-1]:0n));

test("adding a task changes one row after an insert in the middle or a delete",t=>{
 const {app,replica,store}=adapter(t,()=>due);
 seed(store,released(150,[130]));
 app.mutate("task/deleteTask",[tid(125)]);
 app.mutate("task/addTask",[{tid:"new1",title:"after a delete"}]);
 assert.equal(changedRows(replica),1);
 app.mutate("task/updateTaskDone",[tid(130),true]);
 // The done copy and the task itself.
 assert.equal(changedRows(replica),2);
 app.mutate("task/addTask",[{tid:"new2",title:"after a completion"}]);
 assert.equal(changedRows(replica),1);
 assert.deepEqual(order(app).slice(-3),[tid(149),"new1","new2"]);
 assert.equal(order(app).length,152);
});

// Long sequences run on the plain model below; this one checks the vault takes every edit.
for(const [count,rounds] of [[150,6],[500,3],[2000,1]])test(`${count} tasks: add, complete, undo, move, delete and restore are never refused`,async t=>{
 let clock=due;const {app,replica,store}=adapter(t,()=>clock);
 seed(store,released(count,[0,20,count-1]));
 const expected=released(count).map(row=>row.entityId);
 const same=label=>sameOrder(order(app),expected,label);
 const step=(label,topic,args,max)=>{app.mutate(topic,args);const rows=changedRows(replica);assert.ok(rows<=max,label+" changed "+rows+" rows");};
 for(let round=0;round<rounds;round++)for(const [i,id] of [tid(0),tid(20),tid(count-1)].entries()){
  // The buffers of encoded rows are only freed between events.
  await new Promise(setImmediate);
  const before=task(app,id);clock=before.due_date;
  step("complete","task/updateTaskDone",[id,true],LIMIT);
  const copy=order(app)[order(app).indexOf(id)-1];
  assert.equal(task(app,copy).done,true);expected.splice(expected.indexOf(id),0,copy);same("complete");
  if((round+i)%3===1){app.mutate("task/undoRecurringCompletion",[id,{due_date:before.due_date}]);expected.splice(expected.indexOf(copy),1);same("undo");assert.equal(task(app,id).due_date,before.due_date);}
  const added="n"+round+id;step("add","task/addTask",[{tid:added,title:added}],LIMIT);expected.push(added);same("add");
  step("move","task/updateTaskOrder",[added,tid(1),false],LIMIT);expected.pop();expected.splice(expected.indexOf(tid(1)),0,added);same("move");
 }
 // Delete one and take it back with the undo notice: a new id in the old place.
 app.mutate("task/deleteTask",[tid(50)]);
 app.mutate("task/restoreTask",[{tid:"back",title:"back",prevId:tid(49),nextId:tid(51)}]);
 expected.splice(expected.indexOf(tid(50)),1,"back");same("restore");
});

test("completing one repeating task for years stays within the limit and keeps every copy just before it",()=>{
 // Long enough that the ranks are not put back (LOST), so only making room changes other rows.
 const m=model(released(500,[20]));
 let most=0,extra=0;const copies=[];
 for(let i=0;i<800;i++){
  const changed=m.complete(tid(20)),list=m.order(),at=list.indexOf(tid(20));
  most=Math.max(most,changed);extra+=changed-2;copies.push(list[at-1]);
 }
 assert.ok(most<=LIMIT,"changed "+most);
 // Two rows are the completion itself; making room is rare and local.
 assert.ok(extra<80,"extra rows "+extra);
 const list=m.order();
 sameOrder(list,[...released(20).map(row=>row.entityId),...copies,...released(500).slice(20).map(row=>row.entityId)]);
 assert.ok(strict(m.ranks()));
});

// A daily task whose completion already writes 100 rows, all one edit may hold: 1 copy + the task +
// 48 subtask copies + 48 subtasks + 2 relations.
const fullCompletion=id=>[...["c1","c2"].flatMap(cid=>[{entityType:"category",entityId:cid,operation:"upsert",version:"1",fields:{title:cid,created_at:1}},
  {entityType:"taskCategory",entityId:cid,parentId:id,operation:"upsert",version:"1",fields:{present:true}}]),
 ...Array.from({length:48},(_,i)=>({entityType:"subtask",entityId:"s"+i,parentId:id,operation:"upsert",version:"1",fields:{title:"s"+i,done:false,done_at:0,due_date:0,created_at:i+1}}))];
test("completing a task with many subtasks and categories is not refused because of ranks",()=>{
 const m=model([...released(150,[20]),...fullCompletion(tid(20))]);
 for(let i=0;i<200;i++){
  const changed=m.complete(tid(20)),list=m.order();
  assert.ok(changed<=LIMIT,"completion "+i+" changed "+changed);
  assert.ok(m.map.get(identity({entityType:"task",entityId:list[list.indexOf(tid(20))-1]})).fields.done);
 }
 assert.ok(strict(m.ranks()));
});

test("with no row left to change and no room around it, a done copy goes to the nearest place that has room",()=>{
 // 101 tasks without space between them, the completed one in the middle.
 const rows=Array.from({length:101},(_,i)=>taskRow(tid(i),1000+i,i===50?{due_date:due,repeat_period:"day",repeat_start_at:due}:{}));
 const m=model([...rows,...fullCompletion(tid(50))]),before=m.order();
 assert.ok(m.complete(tid(50))<=LIMIT);
 const list=m.order();
 assert.equal(list.length,102);assert.ok(!before.includes(list[0]));
 sameOrder(list.slice(1),before);
});

test("dragging in a long list changes one row at the top, in the middle and at the end",t=>{
 // Each in a list of its own: together they would bring most ranks back and the rest be put back (LOST).
 for(const [id,anchor,after] of [[tid(800),tid(0),false],[tid(900),tid(250),true],[tid(400),tid(999),true],[tid(500),tid(999),false],[tid(999),tid(0),false]]){
  const {app,replica,store}=adapter(t);
  seed(store,released(1000));
  const expected=released(1000).map(row=>row.entityId);
  app.mutate("task/updateTaskOrder",[id,anchor,after]);
  expected.splice(expected.indexOf(id),1);expected.splice(expected.indexOf(anchor)+(after?1:0),0,id);
  sameOrder(order(app),expected);assert.equal(changedRows(replica),1);
 }
});

for(const count of [150,500,2000])test(`${count} tasks: a thousand moves to the same places keep the order, a bounded number of rows each`,()=>{
 for(const places of [[0],[0,3,6,9,count>>2,count-2]]){
  const m=model(released(count)),expected=m.order(),moves=1500;let single=0;
  for(let i=0;i<moves;i++){
   const id=expected.pop(),place=places[i%places.length],anchor=expected[place];
   const changed=m.run("task/updateTaskOrder",[id,anchor,false]);
   expected.splice(place,0,id);
   assert.ok(changed<=LIMIT,"move "+i+" changed "+changed);
   if(changed===1)single++;
   if(changed>1||i%100===0)sameOrder(m.order(),expected,"move "+i);
  }
  sameOrder(m.order(),expected);assert.ok(strict(m.ranks()));
  // Most of them still touch only the moved row, unless they also put ranks back.
  if(count===2000)assert.ok(single>moves*0.7,"one-row moves "+single+" of "+moves);
 }
});

test("a mixed sequence of adds, completions, undos, moves and deletes matches a plain list",()=>{
 let seedValue=7;const random=n=>{seedValue=(seedValue*1103515245+12345)%2147483648;return Math.floor(seedValue/2147483648*n);};
 const repeat=[0,1,75,149],m=model(released(150,repeat)),expected=m.order();let made=0;
 for(let i=0;i<1500;i++){
  const kind=random(10);let changed=0;
  if(kind<3){
   const id=tid(repeat[random(repeat.length)]),before=m.map.get(identity({entityType:"task",entityId:id})).fields.due_date;
   changed=m.complete(id);const list=m.order(),copy=list[list.indexOf(id)-1];
   if(random(3))expected.splice(expected.indexOf(id),0,copy);else m.undo(id,before);
  }else if(kind<5){const id="a"+made++;changed=m.run("task/addTask",[{tid:id,title:id}]);expected.push(id);}
  else if(kind<8){
   const id=expected[random(expected.length)],rest=expected.filter(other=>other!==id),anchor=rest[random(3)?random(4):random(rest.length)],after=!random(2);
   changed=m.run("task/updateTaskOrder",[id,anchor,after]);
   expected.splice(expected.indexOf(id),1);expected.splice(expected.indexOf(anchor)+(after?1:0),0,id);
  }else{
   const id=expected[random(expected.length)];if(repeat.some(at=>tid(at)===id)||expected.length<130)continue;
   m.drop(id);expected.splice(expected.indexOf(id),1);
  }
  assert.ok(changed<=LIMIT,"edit "+i+" changed "+changed);
  if(i%20===0)sameOrder(m.order(),expected,"edit "+i);
 }
 sameOrder(m.order(),expected);assert.ok(strict(m.ranks()));
});

test("ranks written by the released versions, equal ones and crowded ones keep their order",()=>{
 // Equal ranks (two devices adding at once) sort by id; a crowded run has no room anywhere in it.
 const rows=[taskRow("a",GAP),taskRow("c",2n*GAP),taskRow("b",2n*GAP),taskRow("d",2n*GAP),
  ...Array.from({length:300},(_,i)=>taskRow("e"+String(i).padStart(3,"0"),2n*GAP+1n+BigInt(i))),taskRow("f",9n*GAP)];
 const m=model(rows),before=m.order();
 assert.deepEqual(before.slice(0,4),["a","b","c","d"]);
 for(const [anchor,after] of [["b",true],["c",false],["d",false],["e299",true],["e298",true],["f",false],["a",false]]){
  const list=m.order(),expected=list.filter(id=>id!=="x");expected.splice(expected.indexOf(anchor)+(after?1:0),0,"x");
  const changed=list.includes("x")?m.run("task/updateTaskOrder",["x",anchor,after]):(m.run("task/addTask",[{tid:"x",title:"x"}]),m.run("task/updateTaskOrder",["x",anchor,after]));
  assert.ok(changed<=LIMIT);sameOrder(m.order(),expected);
 }
 sameOrder(m.order().filter(id=>id!=="x"),before);
});

// PC 2.7.0 and phone 2.2.0 put every rank back to (i+1)*GAP when they add a task: the rows that takes,
// the new one included. They refuse the edit above 100.
const olderAdd=m=>1+m.ranks().filter((rank,i)=>rank!==BigInt(i+1)*GAP).length;
test("the ranks stay close enough to the released numbering that an older phone can still add a task",()=>{
 const m=model(released(150)),expected=m.order();
 const add=id=>{const changed=m.run("task/addTask",[{tid:id,title:id}]);expected.push(id);sameOrder(m.order(),expected);assert.ok(changed<=81,"changed "+changed);return changed;};
 // After a delete near the top the older app has to change every row below it.
 m.drop(tid(5));expected.splice(5,1);assert.equal(olderAdd(m),145);
 add("a1");assert.ok(olderAdd(m)<=LIMIT);add("a2");assert.equal(olderAdd(m),1);
 // An even list, or nearly, is left alone.
 assert.equal(add("a3"),1);m.drop(tid(140));expected.splice(expected.indexOf(tid(140)),1);assert.equal(add("a4"),1);
 // A move to the top pushes all of them down; the same edit begins to put them back.
 m.run("task/updateTaskOrder",["a4",tid(0),false]);expected.pop();expected.unshift("a4");sameOrder(m.order(),expected);
 assert.ok(olderAdd(m)<=LIMIT);add("a5");assert.ok(olderAdd(m)<=40);assert.ok(strict(m.ranks()));
});

test("ranks that are both too high and too low, or equal, are put back without changing the order",()=>{
 let seedValue=11;const random=n=>{seedValue=(seedValue*1103515245+12345)%2147483648;return Math.floor(seedValue/2147483648*n);};
 for(let round=0;round<300;round++){
  const size=41+random(220);let rank=0n;
  // Runs of steps below, at and above GAP; now and then two equal ranks, as two devices adding at once leave.
  const step=[1000n,GAP/2n,GAP,2n*GAP,5n*GAP],rows=[];let kind=0;
  for(let i=0;i<size;i++){if(!random(12))kind=random(step.length);if(!i||random(25))rank+=step[kind];rows.push(taskRow(tid(i),rank));}
  const m=model(rows),expected=m.order();
  for(let i=0;i<6;i++){
   const id="x"+i,place=random(3)?expected.length:random(expected.length),anchor=expected[place];
   if(anchor){const moved=expected[(place+1+random(expected.length-1))%expected.length];if(moved===anchor)continue;
    assert.ok(m.run("task/updateTaskOrder",[moved,anchor,false])<=LIMIT);expected.splice(expected.indexOf(moved),1);expected.splice(expected.indexOf(anchor),0,moved);}
   else{assert.ok(m.run("task/addTask",[{tid:id,title:id}])<=LIMIT);expected.push(id);}
   sameOrder(m.order(),expected,`round ${round} edit ${i}`);
  }
 }
});

test("an edit that cannot put every rank back leaves them while an older phone can still add a task",()=>{
 // 88 of 90 off after two deletes at the top: more than one edit may change, few enough for the phone.
 const m=model(released(90));m.drop(tid(0));m.drop(tid(1));
 assert.equal(m.run("task/addTask",[{tid:"x",title:"x"}]),1);assert.ok(olderAdd(m)<=LIMIT);
});

test("putting ranks back never makes an edit too large: a task with many categories",t=>{
 const {app,replica,store}=adapter(t),cats=Array.from({length:40},(_,i)=>"c"+i);
 seed(store,[...released(150).slice(10),...cats.map(cid=>({entityType:"category",entityId:cid,operation:"upsert",version:"1",fields:{title:cid,created_at:1}}))]);
 app.mutate("task/addTask",[{tid:"new",title:"new",categories:cats}]);
 assert.equal(changedRows(replica),99);assert.equal(order(app).at(-1),"new");
 assert.equal(app.lists().relations.filter(row=>row.tid==="new").length,40);
});

test("two devices adding and moving at once show the same order after both edits land",()=>{
 const base=released(6),pc=model(base),phone=model(base);
 pc.run("task/addTask",[{tid:"p1",title:"p1"}]);phone.run("task/addTask",[{tid:"m1",title:"m1"}]);
 pc.run("task/updateTaskOrder",[tid(5),tid(0),false]);phone.run("task/updateTaskOrder",[tid(4),tid(0),false]);
 // Each device changed only its own rows, so both sets land; the row order they arrive in differs.
 const changed=device=>[...device.map].filter(([,row])=>!base.includes(row));
 const merge=(...sets)=>{const map=new Map(base.map(row=>[identity(row),row]));for(const set of sets)for(const [key,row] of set)map.set(key,row);return model([...map.values()]);};
 const one=merge(changed(pc),changed(phone)),other=merge(changed(phone),changed(pc));
 // The new last tasks have the same rank, and so have the two moved to the top: the id decides.
 assert.equal(one.map.get(identity({entityType:"task",entityId:"p1"})).fields.sort_rank,one.map.get(identity({entityType:"task",entityId:"m1"})).fields.sort_rank);
 assert.deepEqual(one.order(),[tid(4),tid(5),tid(0),tid(1),tid(2),tid(3),"m1","p1"]);
 assert.deepEqual(other.order(),one.order());
 // Moving a task between two equal ones and adding after them still works on either device.
 one.run("task/updateTaskOrder",[tid(2),"p1",false]);one.run("task/addTask",[{tid:"last",title:"last"}]);
 assert.deepEqual(one.order(),[tid(4),tid(5),tid(0),tid(1),tid(3),"m1",tid(2),"p1","last"]);
});
