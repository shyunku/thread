const {test}=require("node:test"),assert=require("node:assert/strict");
const {agent,World,connection,rng,clone,DAY}=require("./agentWorld.cjs");
const {indexRows,visible}=require("@thread/e2ee/src/agent/view"),{identity}=require("@thread/e2ee/src/model/optimistic");

// Nothing an AI app is told may differ because of a secret category it was not allowed to see
// (#117). Two accounts that differ only in hidden data get the same calls; the answers must be the
// same byte for byte, errors, cursors and undo answers too. Synthetic data in memory.
const ALL=Object.keys(agent.TOOLS),X=connection(),Y=connection({id:"y",name:"Codex",grants:["S1","S2","W"]});
const at=days=>new Date(2026,11,28+days,23,59,59).getTime();
// A: with hidden data. B: the same account without it.
function pair(rnd){
 const A=new World(),B=new World(),both=(...steps)=>{A.user(...clone(steps));B.user(...clone(steps));};
 // The hidden side has its own ids, so the shared ones stay the same in both.
 const hidden=(...steps)=>{A.user(...steps);B.tick();};
 hidden(["category/createCategory",[{cid:"S1",title:"비밀 하나",secret:true,color:"#6294ff"}]]);
 both(["category/createCategory",[{cid:"W",title:"업무",color:"#4fc3d9"}]],["category/createCategory",[{cid:"V",title:"집"}]]);
 hidden(["category/createCategory",[{cid:"S2",title:"비밀 둘",secret:true,color:"#44c98b"}]]);
 let h=0;const here=cid=>indexRows(A.rows).categories.has(cid);
 const secretTask=()=>{const tid="H"+ ++h;hidden(["task/addTask",[{tid,title:"비밀 "+h,memo:"찾기 "+h,due_date:rnd(4)?at(rnd(9)-4):0,done:!rnd(4),repeat_period:"",important:!rnd(2),categories:[rnd(2)?"S1":"S2",...(rnd(2)&&here("W")?["W"]:[]),...(!rnd(3)&&here("V")?["V"]:[])]}]],["task/createSubtask",[{sid:"hs"+h,title:"찾기"},tid]]);};
 for(let i=0;i<8;i++){
  if(rnd(2))secretTask();
  const due=rnd(4)?at(rnd(9)-4):0;
  both(["task/addTask",[{tid:"v"+i,title:"할 일 "+i,memo:rnd(2)?"찾기":"",due_date:due,repeat_period:due&&!rnd(3)?"week":"",important:!rnd(3),categories:[...(rnd(2)?["W"]:[]),...(rnd(3)?[]:["V"])]}]],["task/createSubtask",[{sid:"vs"+i,title:"하위 "+i},"v"+i]]);
 }
 secretTask();
 return {A,B,both,hidden,secretTask};
}
const here=(w,cid)=>indexRows(w.rows).categories.has(cid);
const pick=(rnd,list)=>list[rnd(list.length)];
// A random call, made only from what the connection can see (the same in both accounts), from ids
// that exist only in the hidden part, and from ids that never existed.
function randomCall(rnd,B,sent){
 const view=visible(indexRows(B.rows),[]),tasks=[...view.tasks.keys()].sort(),cats=[...view.categories.keys()].sort();
 const odd=()=>pick(rnd,["H1","H2","S1","S2","nope","W","v0"]),task=()=>rnd(8)&&tasks.length?pick(rnd,tasks):odd(),cat=()=>rnd(6)&&cats.length?pick(rnd,cats):odd();
 const some=(make,n)=>[...new Set(Array.from({length:1+rnd(n)},make))],sub=tid=>pick(rnd,[...(view.subtasks.get(tid)??[]).map(r=>r.entityId).sort(),"hs1"]);
 const day=()=>{const d=new Date(at(rnd(12)-3));return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;};
 const dueOf=tid=>{const f=view.tasks.get(tid)?.fields;if(!f?.due_date)return undefined;const d=new Date(f.due_date);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;};
 const tool=pick(rnd,[...ALL,"list_tasks","list_tasks","update_tasks","undo_change","undo_change","undo_change"]);
 const make={
  list_tasks:()=>({view:pick(rnd,["all","all","today","overdue","next_7_days","important","no_date"]),status:pick(rnd,["open","done","any","any"]),limit:1+rnd(5),
   ...(rnd(3)?{}:{category_id:cat()}),...(rnd(3)?{}:{query:pick(rnd,["찾기","비밀","할 일","하위"])}),...(rnd(4)?{}:{due_from:day()})}),
  get_task:()=>({task_id:task()}),list_categories:()=>({}),request_secret_access:()=>({reason:"필요해요"}),list_changes:()=>({limit:1+rnd(4)}),
  create_tasks:()=>({tasks:Array.from({length:1+rnd(3)},(_,i)=>({title:"새 "+i,...(rnd(2)?{due_date:day(),repeat:pick(rnd,["day","month"])}:{}),...(rnd(2)?{category_ids:some(cat,2)}:{}),...(rnd(2)?{subtasks:["a","b"]}:{})}))}),
  update_tasks:()=>({tasks:some(task,3).map(task_id=>({task_id,...pick(rnd,[{title:"고침 "+rnd(99)},{memo:"메모 "+rnd(99)},{due_date:day()},{due_date:null},{add_category_ids:[cat()]},{remove_category_ids:[cat()]},{append_memo:"더"},{important:!rnd(2)},{remind:"on"}])}))}),
  complete_tasks:()=>({tasks:some(task,3).map(task_id=>({task_id,...(rnd(6)&&dueOf(task_id)?{expected_due_date:rnd(6)?dueOf(task_id):"2026-01-01"}:{})})),done:!!rnd(3)}),
  update_subtasks:()=>{const task_id=task();return {task_id,add:["하위"],change:[{subtask_id:sub(task_id),done:!!rnd(2)}]};},
  create_category:()=>({name:"분류 "+rnd(9)}),update_category:()=>({category_id:cat(),name:"이름 "+rnd(9)}),
  undo_change:()=>({change_id:rnd(5)&&sent.length?pick(rnd,sent.slice(-6)):pick(rnd,["none",...sent])}),
  delete_tasks:()=>({task_ids:some(task,2)}),delete_subtasks:()=>{const task_id=task();return {task_id,subtask_ids:[sub(task_id)]};},delete_category:()=>({category_id:cat()}),
 };
 return [tool,make[tool]()];
}
function play(seed,{hide}){
 const rnd=rng(seed),{A,B,both,hidden,secretTask}=pair(rnd),sent=[],used=new Map(),codes=new Set();let quiet=0,split=false;
 let i=0;
 // What a question to the user says of the call (#117.6).
 const says=(w,tool,args,conn)=>{try{return JSON.stringify(agent.outline(tool,agent.check(tool,clone(args)),{rows:w.rows,connection:conn}));}catch(error){if(!error.agent)throw error;return error.agent.error;}};
 const same=(tool,args,conn=X)=>{
  assert.equal(says(A,tool,args,conn),says(B,tool,args,conn),`seed ${seed}: asked of ${tool} ${JSON.stringify(args)}`);
  const a=A.call(tool,clone(args),conn),b=B.call(tool,clone(args),conn);
  assert.equal(JSON.stringify(a),JSON.stringify(b),`seed ${seed}: ${tool} ${JSON.stringify(args)}`);
  const text=JSON.stringify(a);for(const word of ["비밀 하나","비밀 둘","비밀 1","S1","hs","z"+i+"-"])if(!JSON.stringify(args).includes(word))assert.ok(!text.includes(word),text);
  used.set(tool,(used.get(tool)??0)+(a.error?0:1));if(a.error)codes.add(a.error);
  return a;
 };
 for(;i<45;i++){
  const kind=rnd(10),view=visible(indexRows(B.rows),[]),tasks=[...view.tasks.keys()].sort(),t=tasks.length?pick(rnd,tasks):null;
  // What the user, and a connection that may see the secret ones, do only in the hidden part.
  if(kind===0)secretTask();
  if(kind===1){const own=[...indexRows(A.rows).tasks.keys()].filter(id=>/^H/.test(id)&&A.rows.has(identity({entityType:"task",entityId:id})));if(own.length){const id=pick(rnd,own);hidden(["task/updateTaskTitle",[id,"비밀 "+rnd(99)]],[rnd(3)?"task/updateTaskDone":"task/updateTaskImportant",[id,!!rnd(2)]]);}}
  if(kind===2){
   const ids=[...indexRows(A.rows).tasks.keys()].filter(id=>!view.tasks.has(id)),made=A.newId;let own=0;
   // Its ids are apart: the shared ones have to go on alike.
   A.newId=()=>`y${i}-${++own}`;
   if(ids.length)A.ok(...pick(rnd,[["update_tasks",{tasks:[{task_id:pick(rnd,ids),memo:"Y "+i}]}],["delete_tasks",{task_ids:[pick(rnd,ids)]}],["create_tasks",{tasks:[{title:"비밀 Y",category_ids:["S1"]}]}]]),{...Y,grants:["S1","S2",...(split?["W"]:[])]});else A.tick();
   A.newId=made;B.tick();
  }
  if(kind===3&&t)both(pick(rnd,[["task/updateTaskTitle",[t,"내가 "+i]],["task/updateTaskMemo",[t,"내가 "+i]],["task/deleteTask",[t]],["task/updateTaskOrder",[t,pick(rnd,tasks),true]],["task/createSubtask",[{sid:"u"+i,title:"내가"},t]]]));
  // A deletion the first connection knows nothing of is taken back, by its AI app or by the user.
  if(kind===5||kind===6){
   const c=A.history.findLast(c=>c.by.id==="y"&&c.tool==="delete_tasks"&&!c.undone&&c.parts.every(p=>p.secret.length)),made=A.newId;let own=0;
   A.newId=()=>`z${i}-${++own}`;
   if(c&&kind===5)A.call("undo_change",{change_id:c.id},{...Y,grants:["S1","S2",...(split?["W"]:[])]});
   else{A.tick();if(c)try{A.save(agent.undo(c.id,A.ctx(null)));}catch(error){assert.match(error.message,/^CHANGE_/);}}
   A.newId=made;B.tick();
  }
  // A task the first connection knows turns secret; in the other account it is deleted.
  if(kind===7&&t&&here(A,"S1")){A.user(["task/addTaskCategory",[t,"S1"]]);B.user(["task/deleteTask",[t]]);}
  if(kind===4&&t)same("update_tasks",{tasks:[{task_id:t,title:"Codex "+i}]},connection({id:"y",name:"Codex"}));
  // From here on a normal category is secret in one account; in the other it is gone with its tasks.
  if(hide&&i===22&&view.categories.has("W")){A.user(["category/updateCategorySecret",["W",true]]);B.user(["category/deleteCategoryWithTasks",["W"]]);split=true;}
  // A task deleted before that and asked back after it.
  if(hide&&i===21){const inW=view.uses.get("W")?.[0]?.parentId;if(inW)sent.push(same("delete_tasks",{task_ids:[inW]}).change_id);}
  if(hide&&i===22&&sent.length)same("undo_change",{change_id:sent.at(-1)});
  const [tool,args]=randomCall(rnd,B,sent);
  // What its list says of an undo is what the undo then answers. One it knows nothing of any more is not listed.
  const row=tool==="undo_change"&&same("list_changes",{limit:50}).changes.find(c=>c.change_id===args.change_id),reply=same(tool,args);
  if(row)assert.deepEqual([reply.error??"ok",reply.undo_first],[row.undo,row.undo_first],`seed ${seed}`);
  else if(tool==="undo_change"&&args.change_id)assert.ok(["not_found","nothing_left"].includes(reply.error),reply.error);
  if(reply.change_id&&!sent.includes(reply.change_id))sent.push(reply.change_id);
  if(reply.next_cursor){let next=reply;while(next.next_cursor)next=same(tool,{...args,cursor:next.next_cursor});}
  quiet=Math.max(quiet,A.history.flatMap(c=>c.parts).filter(part=>part.quiet).length);
 }
 for(const [tool,args] of [["list_tasks",{status:"any",limit:100}],["list_categories",{}],["list_changes",{limit:50}]])same(tool,args);
 return {used,codes,quiet};
}

test("every tool answers the same with and without hidden secret data",()=>{
 const used=new Map(),codes=new Set();let quiet=0;
 for(let seed=1;seed<=(+process.env.AGENT_SEEDS||60);seed++){const r=play(seed,{hide:false});for(const [k,n] of r.used)used.set(k,(used.get(k)??0)+n);r.codes.forEach(c=>codes.add(c));quiet+=r.quiet;}
 for(const tool of ALL)assert.ok(used.get(tool)>0,tool+" was never answered");
 for(const code of ["not_found","locked","nothing_left","changed_since","invalid_input"])assert.ok(codes.has(code),code+" never came up");
 assert.ok(quiet>0,"a category was taken off hidden tasks");
});

test("a category that turned secret and one deleted with its tasks look the same, also for earlier changes",()=>{
 const codes=new Set();for(let seed=1001;seed<=1000+(+process.env.AGENT_SEEDS||60);seed++)play(seed,{hide:true}).codes.forEach(c=>codes.add(c));
 assert.ok(codes.has("user_only"));
});

test("a hidden task or category is answered like one that never existed, in every tool that takes an id",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"Secret",secret:true}]],["category/createCategory",[{cid:"N",title:"Normal"}]],["task/addTask",[{tid:"H",title:"Hidden",categories:["S","N"]}]],["task/createSubtask",[{sid:"hs",title:"Hidden sub"},"H"]],["task/addTask",[{tid:"T",title:"T"}]]);
 const calls=(task,cat,sub)=>[["get_task",{task_id:task}],["list_tasks",{category_id:cat}],["update_tasks",{tasks:[{task_id:"T",title:"x"},{task_id:task,title:"x"}]}],["complete_tasks",{tasks:[{task_id:task,expected_due_date:"2026-12-30"}]}],
  ["update_subtasks",{task_id:task,add:["x"]}],["update_subtasks",{task_id:"T",change:[{subtask_id:sub,done:true}]}],["delete_tasks",{task_ids:["T",task]}],["delete_subtasks",{task_id:task,subtask_ids:[sub]}],["delete_subtasks",{task_id:"T",subtask_ids:[sub]}],
  ["create_tasks",{tasks:[{title:"x",category_ids:[cat]}]}],["update_tasks",{tasks:[{task_id:"T",add_category_ids:[cat]}]}],["update_tasks",{tasks:[{task_id:"T",remove_category_ids:[cat]}]}],["update_category",{category_id:cat,name:"x"}],["delete_category",{category_id:cat}]];
 const hidden=calls("H","S","hs"),missing=calls("Q","R","qs");
 hidden.forEach(([tool,args],i)=>{assert.equal(w.no("not_found",tool,args),w.no("not_found",...missing[i]),tool);});
 // Allowed, the same calls see them; what only the user may do is refused.
 const allowed=connection({grants:["S"]});
 assert.equal(w.ok("get_task",{task_id:"H"},allowed).title,"Hidden");
 assert.deepEqual(w.ok("list_categories",{},allowed).categories.map(c=>[c.name,c.secret,c.open_tasks]),[["Normal",undefined,1],["Secret",true,1]]);
 assert.deepEqual(w.ok("list_categories").categories.map(c=>[c.name,c.open_tasks]),[["Normal",0]]);
 for(const [tool,args] of [["update_tasks",{tasks:[{task_id:"H",remove_category_ids:["S"]}]}],["update_category",{category_id:"S",name:"x"}],["delete_category",{category_id:"S"}]])w.no("user_only",tool,args,allowed);
 const put=w.ok("update_tasks",{tasks:[{task_id:"T",add_category_ids:["S"]}]},allowed);
 w.no("user_only","undo_change",{change_id:put.change_id},allowed);
 // Two secret categories on a task: both have to be allowed.
 w.user(["category/createCategory",[{cid:"S2",title:"Two",secret:true}]],["task/addTaskCategory",["H","S2"]]);
 w.no("not_found","get_task",{task_id:"H"},allowed);w.ok("get_task",{task_id:"H"},connection({grants:["S","S2"]}));
});

test("where a restored task or category stands in an answer does not tell of a hidden one next to it",()=>{
 // Its old rank is free again for the next new row, unless a hidden row ranks after it.
 const [a,b]=[true,false].map(more=>{
  const w=new World().user(["category/createCategory",[{cid:"V",title:"V"}]],["task/addTask",[{tid:"t",title:"t"}]]);
  if(more)w.user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["task/addTask",[{tid:"h",title:"h",categories:["S"]}]]);else w.tick();
  const gone=[w.ok("delete_category",{category_id:"V"}),w.ok("delete_tasks",{task_ids:["t"]})];
  w.ok("create_category",{name:"N",color:"#112233"});w.ok("create_tasks",{tasks:[{title:"n"}]});
  for(const {change_id} of gone)w.ok("undo_change",{change_id});
  return JSON.stringify([w.ok("list_categories"),w.ok("list_tasks")]);
 });
 assert.equal(a,b);
});

test("a grant ends when the category turns normal or goes",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["category/createCategory",[{cid:"N",title:"N"}]]);
 assert.deepEqual(agent.keepGrants(["S","N","gone"],w.rows),["S"]);assert.deepEqual(agent.keepGrants(undefined,w.rows),[]);
 w.user(["category/updateCategorySecret",["S",false]]);assert.deepEqual(agent.keepGrants(["S"],w.rows),[]);
});

test("deleting a normal category takes it off hidden tasks: the user is told, the AI app is not",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["category/createCategory",[{cid:"N",title:"N"}]],["task/addTask",[{tid:"H",title:"Hidden",categories:["S","N"]}]],["task/addTask",[{tid:"T",title:"T",categories:["N"]}]]);
 const twin=new World().user(["category/createCategory",[{cid:"N",title:"N"}]],["task/addTask",[{tid:"T",title:"T",categories:["N"]}]]);twin.tick(w.now-twin.now);
 const reply=w.ok("delete_category",{category_id:"N"});
 // Nor does the room its record takes tell: a full record refuses changes.
 assert.deepEqual(twin.ok("delete_category",{category_id:"N"}),reply);assert.equal(twin.history[0].bytes,w.history[0].bytes);
 assert.equal(reply.tasks_that_had_it,1);assert.equal(w.has("H","N"),false);assert.equal(w.has("H","S"),true);
 const row=()=>w.activity()[0];
 assert.deepEqual(row().items.map(i=>[i.type,i.kind,i.title,!!i.hidden,!!i.quiet]).sort(),[["category","deleted","N",false,false],["task","category_off","T",false,false],["task","category_off",null,true,true]].sort());
 assert.ok(!JSON.stringify(w.activity()).includes("Hidden"));
 assert.ok(w.activity({secretOpen:true})[0].items.some(i=>i.title==="Hidden"&&i.secret));
 // Taken back by the AI app: the hidden task gets it back too, and again only the user is told.
 const back=w.ok("undo_change",{change_id:reply.change_id});
 assert.deepEqual(back.items.map(i=>i.task_id??"category").sort(),["T","category"]);
 const id=back.items.find(i=>i.category_id).category_id;assert.equal(w.has("H",id),true);
 assert.equal(row().undone.items.length,3);assert.ok(!JSON.stringify(row()).includes("Hidden"));
});

test("the list of changes hides the names of what is secret by now, or was when it went",()=>{
 const w=new World().user(["category/createCategory",[{cid:"K",title:"Kitchen"}]],["category/createCategory",[{cid:"O",title:"Other",secret:true}]]);
 const ids=w.ok("create_tasks",{tasks:[{title:"Alpha",category_ids:["K"]},{title:"Beta"},{title:"Gamma",category_ids:["K"]},{title:"Delta"}]}).tasks.map(t=>t.task_id);
 w.ok("update_tasks",{tasks:[{task_id:ids[0],title:"Alpha2",due_date:"2027-01-02"}]});w.ok("update_category",{category_id:"K",name:"Kitchen2"});w.ok("delete_tasks",{task_ids:[ids[2],ids[3]]});
 assert.ok(/Alpha2.*Kitchen2|Kitchen2.*Alpha2/.test(JSON.stringify(w.activity())));
 w.user(["category/updateCategorySecret",["K",true]],["task/deleteTask",[ids[1]]]);
 const text=JSON.stringify(w.activity());
 for(const name of ["Alpha","Gamma","Kitchen","2027","Beta"])assert.ok(!text.includes(name),name);
 // Deleted by the AI app while it was plain to see.
 assert.ok(text.includes("Delta"));
 assert.ok(["Alpha","Gamma","Kitchen","Beta"].every(name=>JSON.stringify(w.activity({secretOpen:true})).includes(name)));
});

test("the user can still take back what the AI app's own undo could not see",()=>{
 const secret=[["category/createCategory",[{cid:"S",title:"S",secret:true}]],["task/addTask",[{tid:"T",title:"plain"}]],["task/addTask",[{tid:"H",title:"Hidden",memo:"old",categories:["S"]}]]];
 // Its right to the category went between the deletion and the undo.
 const w=new World().user(...secret),gone=w.ok("delete_tasks",{task_ids:["H","T"]},connection({grants:["S"]})).change_id;
 assert.deepEqual(w.ok("undo_change",{change_id:gone}).items.map(i=>[i.old_task_id,i.result]),[["T","back"]]);
 w.no("nothing_left","undo_change",{change_id:gone});
 const row=w.activity({secretOpen:true})[0];assert.equal(row.state,"open");assert.deepEqual(row.undone.items.map(i=>[i.title,i.result]),[["plain","back"]]);
 assert.ok(!JSON.stringify(w.activity()).includes("Hidden"));
 assert.deepEqual(w.undo(gone).map(r=>r.result),["back"]);assert.equal(w.states()[gone],"undone");
 assert.deepEqual(w.ok("list_tasks",{},connection({grants:["S"]})).tasks.map(t=>t.title).sort(),["Hidden","plain"]);
 // A task that turned secret after the change: it is still there, and its old memo comes back.
 const v=new World().user(secret[0],secret[1],["task/addTask",[{tid:"U",title:"U",memo:"old"}]]),both=v.ok("update_tasks",{tasks:[{task_id:"T",title:"T2"},{task_id:"U",memo:"new"}]}).change_id;
 v.user(["task/addTaskCategory",["U","S"]]);
 assert.deepEqual(v.ok("undo_change",{change_id:both}).items.map(i=>[i.task_id,i.result,i.why]),[["U","kept","gone"],["T","back",undefined]]);
 assert.deepEqual(v.activity({secretOpen:true})[0].undone.items.map(i=>[i.id,i.result]),[["T","back"]]);
 v.undo(both);assert.equal(v.row("task","U").memo,"old");assert.deepEqual(v.activity({secretOpen:true})[0].undone.items.map(i=>[i.id,i.result]),[["T","back"],["U","back"]]);
 // A category that comes back is not put on a task that was hidden when it went: the user can.
 const x=new World().user(secret[0],["category/createCategory",[{cid:"W",title:"W"}]],["task/addTask",[{tid:"H",title:"H",categories:["S","W"]}]]),cut=x.ok("delete_category",{category_id:"W"}).change_id;
 x.user(["task/deleteTaskCategory",["H","S"]]);
 const {category_id:cid}=x.ok("undo_change",{change_id:cut}).items[0];assert.equal(x.has("H",cid),false);assert.equal(x.activity()[0].state,"open");
 x.undo(cut);assert.equal(x.has("H",cid),true);
});

test("an undo that would bring a secret task into plain sight asks first",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["task/addTask",[{tid:"H",title:"Hidden",categories:["S"]}]],["task/addTask",[{tid:"T",title:"T"}]]),allowed=connection({grants:["S"]});
 const gone=w.ok("delete_tasks",{task_ids:["H"]},allowed).change_id,put=w.ok("update_tasks",{tasks:[{task_id:"T",add_category_ids:["S"]}]},allowed).change_id;
 const asks=id=>assert.throws(()=>w.undo(id),error=>error.message==="CHANGE_REVEALS"&&error.count===1);
 asks(put);assert.equal(w.has("T","S"),true);
 // While its category is there it comes back secret; without it, it would not.
 w.user(["task/deleteTaskCategory",["T","S"]],["category/deleteCategory",["S"]]);asks(gone);w.no("not_found","get_task",{task_id:"H"});
 w.tick();w.save(agent.undo(gone,{...w.ctx(null),reveal:true}));assert.deepEqual(w.ok("list_tasks").tasks.map(t=>t.title).sort(),["Hidden","T"]);
});

test("what a task was called and when it was due while it was secret stays closed with the lock",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["task/addTask",[{tid:"H",title:"First name",categories:["S"]}]]);
 w.ok("update_tasks",{tasks:[{task_id:"H",title:"Second name",due_date:"2027-03-04"}]},connection({grants:["S"]}));
 w.user(["task/updateTaskTitle",["H","plain"]],["task/deleteTaskCategory",["H","S"]]);
 assert.deepEqual(w.activity()[0].items,[{type:"task",id:"H",kind:"changed",title:"plain"}]);
 assert.deepEqual(w.activity({secretOpen:true})[0].items[0].renamed,["First name","Second name"]);
});

test("the room for records is one connection's own",()=>{
 const w=new World().user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],["task/addTask",[{tid:"H",title:"H",categories:["S"]}]]);
 const theirs=connection({id:"y",name:"Codex",grants:["S"]});w.ok("update_tasks",{tasks:[{task_id:"H",memo:"x"}]},theirs);w.history=w.history.map(c=>({...c,bytes:agent.HISTORY_BYTES}));
 w.ok("create_tasks",{tasks:[{title:"mine"}]});w.no("history_full","update_tasks",{tasks:[{task_id:"H",memo:"y"}]},theirs);
 // The same deletion takes the same room whatever stands before the task.
 const size=hidden=>{const v=new World();if(hidden)v.user(["category/createCategory",[{cid:"S",title:"S",secret:true}]],...[1,2,3].map(n=>["task/addTask",[{tid:"h"+n,title:"h",categories:["S"]}]]));else v.tick();v.user(["task/addTask",[{tid:"t",title:"t"}]]);v.ok("delete_tasks",{task_ids:["t"]});return v.history[0].bytes;};
 assert.equal(size(true),size(false));
});
