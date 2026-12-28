const {test}=require("node:test"),assert=require("node:assert/strict");
const {twoDevices}=require("./twoDevices.cjs");

// An edit sent in several parts (#117.5), as the other device sees it after each part: the sending
// device may go offline in between. Deleting a secret category with its tasks took the tasks out of
// the category in the first part and deleted them in later ones, so the other device listed them as
// ordinary tasks until then. Synthetic data only.
const MEMO="가".repeat(10000);
// What b lists after every request a sends.
async function watched(f){
 const seen=[];
 f.server.onPush=async(record,accept)=>{const result=accept();await f.b.sync();seen.push(f.b.lists());return result;};
 await f.settle(f.a);f.server.onPush=null;return seen;
}
// Every subtask and every category on a task has its task and its category (the PC's list needs both).
function whole(lists,label){
 const tasks=new Set(lists.tasks.map(task=>task.tid)),categories=new Set(lists.categories.map(item=>item.cid));
 assert.deepEqual(lists.subtasks.filter(item=>!tasks.has(item.tid)),[],label+": subtasks without a task");
 assert.deepEqual(lists.relations.filter(item=>!tasks.has(item.tid)||!categories.has(item.cid)),[],label+": relations without a task or category");
}

for(const [name,count,memo,subtasks] of [["60 tasks",60,"",1],["40 tasks with long memos",40,MEMO,1],["6 tasks with 45 subtasks",6,"",45]])
 test("a secret category deleted with its tasks in parts never shows a task outside it: "+name,{timeout:120000},async t=>{
  const f=await twoDevices(t);
  f.a.edit("category/createCategory",{cid:"secret",title:"Diary",secret:true,locked:true});f.a.edit("category/createCategory",{cid:"other",title:"Other"});
  f.a.edit("task/addTask",{tid:"kept",title:"kept",categories:["other"]});
  for(let i=0;i<count;i++){
   f.a.edit("task/addTask",{tid:"t"+i,title:"private "+i,memo,categories:i%3?["secret"]:["other","secret"]});
   for(let n=0;n<subtasks;n++)f.a.edit("task/createSubtask",{sid:"s"+i+"-"+n,title:"private"},"t"+i);
  }
  await f.settle();
  f.a.edit("category/deleteCategoryWithTasks","secret");
  const drafts=f.a.replica.pending().map(item=>item.value),parts=drafts.map(item=>item.changes);
  assert.ok(parts.length>1);assert.equal(parts.flat().filter(change=>change.deleted).length,count*(1+subtasks)+1);
  // Each later part waits for the ones before it (replica.prepare): they are one edit, and no row is sent twice.
  assert.ok(drafts[0].split);assert.ok(drafts.every(item=>item.split===drafts[0].split));
  assert.equal(new Set(parts.flat().map(change=>change.objectId)).size,parts.flat().length);
  const seen=await watched(f);
  assert.equal(seen.length,parts.length);
  seen.forEach((lists,i)=>{
   const secret=new Set(lists.relations.filter(item=>item.cid==="secret").map(item=>item.tid));
   assert.deepEqual(lists.tasks.filter(task=>task.tid!=="kept"&&!secret.has(task.tid)).map(task=>task.tid),[],"shown outside the secret category after part "+(i+1));
   whole(lists,"part "+(i+1));
  });
  for(let i=1;i<seen.length;i++)assert.ok(seen[i].tasks.length<=seen[i-1].tasks.length);
  assert.deepEqual([seen.at(-1).tasks.map(task=>task.tid),seen.at(-1).categories.map(item=>item.cid),seen.at(-1).subtasks],[["kept"],["other"],[]]);
 });

// Tasks in the order they are listed in when nothing else sorts them.
const listed=lists=>[...lists.tasks].sort((x,y)=>BigInt(x.sort_rank)<BigInt(y.sort_rank)?-1:1).map(task=>task.tid);
for(const [name,count,memo,edit] of [
 ["an add among long memos",75,i=>i%5?"":MEMO,f=>f.a.edit("task/addTask",{tid:"new",title:"new"})],
 ["a delete taken back in a list of 170",170,()=>"",f=>f.a.edit("task/restoreTask",{tid:"new",title:"new",prevId:"t1",nextId:"t6"})],
 ["a move to the top among long memos",75,i=>i%5?"":MEMO,f=>f.a.edit("task/updateTaskOrder","t70","t0",false)]])
 test("tasks numbered again in parts are listed in the right order after each part: "+name,{timeout:120000},async t=>{
  const f=await twoDevices(t);
  for(let i=0;i<count;i++){f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i,memo:memo(i)});if(i%20===19)await new Promise(setImmediate);}
  for(const i of [2,3,4,5])f.a.edit("task/deleteTask","t"+i);
  await f.settle();
  const before=listed(f.b.lists());
  edit(f);const after=listed(f.a.lists()),parts=f.a.replica.pending().length;assert.ok(parts>1,"one part only");
  const seen=await watched(f);assert.equal(seen.length,parts);
  seen.forEach((lists,i)=>{
   const list=listed(lists),moved=name.startsWith("a move")?"t70":"new",rest=ids=>ids.filter(id=>id!==moved);
   assert.deepEqual(rest(list),rest(before),"part "+(i+1));
  });
  assert.deepEqual(listed(f.b.lists()),after);
 });

test("a category taken off many tasks in parts is deleted last",{timeout:60000},async t=>{
 const f=await twoDevices(t);
 f.a.edit("category/createCategory",{cid:"c",title:"C"});
 for(let i=0;i<120;i++)f.a.edit("task/addTask",{tid:"t"+i,title:"T"+i,categories:["c"]});
 await f.settle();
 f.a.edit("category/deleteCategoryInUse","c");
 const seen=await watched(f);
 assert.equal(seen.length,2);seen.forEach((lists,i)=>whole(lists,"part "+(i+1)));
 assert.deepEqual(seen.map(lists=>lists.categories.length),[1,0]);assert.equal(seen[1].tasks.length,120);
});
