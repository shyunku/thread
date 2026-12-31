const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {agent,World,connection,DAY,READS}=require("./agentWorld.cjs");

// What each tool of the AI app connection takes, does and answers (#117). Synthetic data in memory.
const NOW=new Date(2026,11,28,14,30).getTime(),day=n=>{const d=new Date(2026,11,28+n);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;};
const at=(n,h=23,m=59,s=59)=>new Date(2026,11,28+n,h,m,s).getTime(),titles=reply=>reply.tasks.map(t=>t.title).join(" ");
const bad=(tool,args,where)=>{let error;try{agent.check(tool,args);}catch(e){error=e;}assert.equal(error?.agent?.error,"invalid_input",`${tool} ${where}`);if(where)assert.ok(error.agent.message.startsWith(where+": "),error.agent.message);return error.agent.message;};

test("the tools, their rights and their fields are the ones the helper offers",()=>{
 const file=path.join(__dirname,"../public/electron/agent/tools.json");
 const {tools}=JSON.parse(fs.readFileSync(file,"utf8")),rights={read:["read"],write:["read","write"],delete:["read","delete"]};
 assert.deepEqual(tools.map(t=>t.name).sort(),Object.keys(agent.TOOLS).sort());
 for(const t of tools){
  // Adding works without reading; everything else that writes has to read too.
  const needs=agent.TOOLS[t.name].needs;assert.ok(rights[t.permission].join()===needs.join()||(t.permission==="write"&&needs.join()==="write"),t.name);
  // Every field offered is taken, and one that is not is refused by name.
  const props=t.inputSchema.properties,walk=(schema,make,where)=>{for(const [key,s] of Object.entries(schema.properties??{})){
   let message="";try{agent.check(t.name,make({[key]:Symbol.iterator}));}catch(error){message=error.agent.message;}
   assert.ok(!message.includes("is not a field"),`${t.name} ${where}${key}: ${message}`);
   if(s.items?.type==="object")walk(s.items,v=>make({[key]:[v]}),`${where}${key}[].`);
  }};
  walk(t.inputSchema,v=>v,"");bad(t.name,{...Object.fromEntries((t.inputSchema.required??[]).map(k=>[k,"x"])),extra:1},"extra");
  assert.ok(props);
 }
});

test("input: exact fields, lengths, ids, colors and dates; nothing of a refused text comes back",()=>{
 const task=(more={})=>({tasks:[{title:"T",...more}]}),edit=(more={})=>({tasks:[{task_id:"t",...more}]});
 for(const [tool,args,where] of [
  ["create_tasks",undefined,"tasks"],["create_tasks",[],"input"],["create_tasks","x","input"],["create_tasks",{tasks:{}},"tasks"],["create_tasks",{tasks:[]},"tasks"],["create_tasks",{tasks:Array(21).fill({title:"T"})},"tasks"],
  ["create_tasks",{tasks:["T"]},"tasks[0]"],["create_tasks",task({title:undefined}),"tasks[0].title"],["create_tasks",task({title:" \u200b\n "}),"tasks[0].title"],["create_tasks",task({title:"가".repeat(501)}),"tasks[0].title"],["create_tasks",task({title:3}),"tasks[0].title"],
  ["create_tasks",task({memo:"m".repeat(10001)}),"tasks[0].memo"],["create_tasks",task({subtasks:Array(31).fill("s")}),"tasks[0].subtasks"],["create_tasks",task({subtasks:[""]}),"tasks[0].subtasks[0]"],["create_tasks",task({subtasks:["s".repeat(501)]}),"tasks[0].subtasks[0]"],
  ["create_tasks",task({category_ids:["a","a"]}),"tasks[0].category_ids[1]"],["create_tasks",task({category_ids:Array.from({length:9},(_,i)=>"c"+i)}),"tasks[0].category_ids"],["create_tasks",task({category_ids:["a/b"]}),"tasks[0].category_ids[0]"],
  ["create_tasks",task({due_date:"2026-02-29"}),"tasks[0].due_date"],["create_tasks",task({due_date:"2026-1-2"}),"tasks[0].due_date"],["create_tasks",task({due_date:"1970-12-31"}),"tasks[0].due_date"],["create_tasks",task({due_date:"2201-01-01"}),"tasks[0].due_date"],["create_tasks",task({due_date:null}),"tasks[0].due_date"],["create_tasks",task({due_date:20261228}),"tasks[0].due_date"],
  ["create_tasks",task({due_time:"10:00"}),"tasks[0].due_time"],["create_tasks",task({due_date:day(1),due_time:"24:00"}),"tasks[0].due_time"],["create_tasks",task({due_date:day(1),due_time:"9:00"}),"tasks[0].due_time"],["create_tasks",task({start_date:day(1)}),"tasks[0].start_date"],["create_tasks",task({due_date:day(1),start_time:"09:00"}),"tasks[0].start_time"],
  ["create_tasks",task({repeat:"day"}),"tasks[0].repeat"],["create_tasks",task({due_date:day(1),repeat:"hourly"}),"tasks[0].repeat"],["create_tasks",task({remind:true}),"tasks[0].remind"],["create_tasks",task({important:"yes"}),"tasks[0].important"],
  ["create_tasks",task({done:true}),"tasks[0].done"],["create_tasks",task({photos:[]}),"tasks[0].photos"],["create_tasks",JSON.parse('{"tasks":[{"title":"T","__proto__":{"x":1}}]}'),"tasks[0].__proto__"],["create_tasks",JSON.parse('{"tasks":[{"title":"T"}],"constructor":1}'),"constructor"],
  ["update_tasks",edit(),"tasks[0].task_id"],["update_tasks",{tasks:[{task_id:"t",title:"a"},{task_id:"t",title:"b"}]},"tasks[1]"],["update_tasks",edit({memo:"a",append_memo:"b"}),"tasks[0].append_memo"],["update_tasks",edit({due_date:null,repeat:"day"}),"tasks[0].repeat"],["update_tasks",edit({due_date:null,due_time:"10:00"}),"tasks[0].due_time"],
  ["update_tasks",edit({start_date:null,start_time:"10:00"}),"tasks[0].start_time"],["update_tasks",edit({add_category_ids:["a"],remove_category_ids:["a"]}),"tasks[0].add_category_ids"],["update_tasks",edit({title:null}),"tasks[0].title"],["update_tasks",{tasks:[{title:"x"}]},"tasks[0].task_id"],
  ["complete_tasks",{tasks:[{task_id:"t",expected_due_date:"soon"}]},"tasks[0].expected_due_date"],["complete_tasks",{tasks:[{task_id:"t"}],done:1},"done"],["complete_tasks",{tasks:[{task_id:"t"},{task_id:"t"}]},"tasks[1]"],
  ["update_subtasks",{task_id:"t"},"add"],["update_subtasks",{task_id:"t",add:[],change:[]},"add"],["update_subtasks",{task_id:"t",change:[{subtask_id:"s"}]},"change[0].subtask_id"],
  ["create_category",{name:""},"name"],["create_category",{name:"n".repeat(41)},"name"],["create_category",{name:"n",color:"red"},"color"],["create_category",{name:"n",secret:true},"secret"],["update_category",{category_id:"c"},"name"],
  ["delete_tasks",{task_ids:[]},"task_ids"],["delete_tasks",{task_ids:Array.from({length:21},(_,i)=>"t"+i)},"task_ids"],["delete_tasks",{task_ids:["t","t"]},"task_ids[1]"],["delete_subtasks",{task_id:"t",subtask_ids:Array.from({length:31},(_,i)=>"s"+i)},"subtask_ids"],["delete_category",{},"category_id"],
  ["undo_change",{change_id:"x".repeat(101)},"change_id"],["undo_change",{change_id:["a"]},"change_id"],["get_task",{task_id:""},"task_id"],["get_task",{task_id:"a b"},"task_id"],
  ["list_tasks",{limit:0},"limit"],["list_tasks",{limit:101},"limit"],["list_tasks",{limit:1.5},"limit"],["list_tasks",{view:"secret"},"view"],["list_tasks",{due_from:day(2),due_to:day(1)},"due_to"],["list_tasks",{status:"open",done_from:day(0)},"status"],["list_tasks",{query:"q".repeat(201)},"query"],["list_tasks",{cursor:"가"},"cursor"],
  ["list_categories",{all:true},"all"],["request_secret_access",{reason:"r".repeat(201)},"reason"],["request_secret_access",{category:"x"},"category"],["list_changes",{limit:51},"limit"],["list_changes",{cursor:"가"},"cursor"],["list_changes",{task_id:"t"},"task_id"],
 ])bad(tool,args,where);
 // At the limits.
 agent.check("create_tasks",{tasks:Array(20).fill({title:"가".repeat(500),memo:"나".repeat(2400)})});
 const long=bad("create_tasks",{tasks:Array(20).fill({title:"T",memo:"나".repeat(3000)})},"input");assert.match(long,/60000/);
 agent.check("create_tasks",task({title:"T".repeat(500),memo:"m".repeat(10000),subtasks:Array(30).fill("s".repeat(500)),category_ids:Array.from({length:8},(_,i)=>"c"+i)}));
 // Deep or endless input is refused, not walked.
 let deep={};for(let i=0,at=deep;i<50000;i++)at=at.a={};bad("list_tasks",deep,"input");
 const loop={};loop.loop=loop;bad("list_tasks",loop,"input");
 // The name of an unknown field is cut and cleaned.
 assert.ok(bad("list_tasks",{["x\u202e".repeat(200)]:1}).length<120);
 for(const name of ["nope","__proto__","toString",""])assert.throws(()=>agent.check(name,{}),e=>e.agent.error==="unknown_tool");
 assert.deepEqual(agent.check("list_categories",undefined),{});
});

test("text: what nobody can see is taken out both ways, emoji and lines stay",()=>{
 const w=new World(),tag=String.fromCodePoint(0xE0041,0xE0042),family="👨\u200d👩\u200d👧",heart="❤\ufe0f\u200d🔥";
 const {task_id}=w.ok("create_tasks",{tasks:[{title:` 회의\u200b${tag}\r\n 준비\u202e ${family}${heart} \ud800`,memo:"a\u0000\r\nb\u2028c\ttab\u200b"}]}).tasks[0];
 assert.equal(w.row("task",task_id).title,`회의 준비 ${family}${heart}`);assert.equal(w.row("task",task_id).memo,"a\nb\nc\ttab");
 // The same for what is in the list already.
 w.user(["task/addTask",[{tid:"t",title:`가${tag}나\n다\u2066`,memo:`${tag}\u200b `,photos:undefined}]],["task/createSubtask",[{sid:"s",title:`하${tag}위`},"t"]]);
 const task=w.ok("get_task",{task_id:"t"});assert.deepEqual([task.title,task.memo,task.subtasks[0].title],["가나 다",undefined,"하위"]);
});

test("list_tasks: the app's lists, filters, order and short lines",()=>{
 const w=new World({now:NOW}).user(["category/createCategory",[{cid:"k",title:"일",color:"#6294FF"}]],
  ["task/addTask",[{tid:"none",title:"없음",memo:"메모 속 단어"}]],["task/addTask",[{tid:"late",title:"지남",due_date:at(-2)}]],["task/addTask",[{tid:"noon",title:"정오",due_date:at(0,12,0,0)}]],["task/addTask",[{tid:"today",title:"오늘",due_date:at(0),important:true,categories:["k"]}]],
  ["task/addTask",[{tid:"week",title:"주",due_date:at(6)}]],["task/addTask",[{tid:"far",title:"먼",due_date:at(7)}]],["task/addTask",[{tid:"span",title:"기간",due_date:at(9),start_offset:at(9)-at(-1,0,0,0)}]],
  ["task/addTask",[{tid:"old",title:"옛",due_date:at(-3),done:true,done_at:at(-1)}]],["task/addTask",[{tid:"new",title:"새",done:true,done_at:at(0,9,0,0)}]],["task/createSubtask",[{sid:"s1",title:"Report 초안",done:true,done_at:5},"far"]],["task/createSubtask",[{sid:"s2",title:"검토"},"far"]]);
 const list=args=>titles(w.ok("list_tasks",args));
 assert.equal(list({}),"지남 정오 오늘 주 먼 기간 없음");
 assert.equal(list({view:"today"}),"지남 정오 오늘 기간");assert.equal(list({view:"overdue"}),"지남 정오");assert.equal(list({view:"next_7_days"}),"지남 정오 오늘 주");assert.equal(list({view:"important"}),"오늘");assert.equal(list({view:"no_date"}),"없음");
 // next_7_days: a period that has not started counts by its start, as in the app (#122).
 const spans=new World({now:NOW}).user(["task/addTask",[{tid:"a",title:"곧",due_date:at(20),start_offset:at(20)-at(3,9,0,0)}]],["task/addTask",[{tid:"b",title:"나중",due_date:at(20),start_offset:at(20)-at(8,9,0,0)}]],["task/addTask",[{tid:"c",title:"중",due_date:at(20),start_offset:at(20)-at(-1,9,0,0)}]]);
 assert.equal(titles(spans.ok("list_tasks",{view:"next_7_days"})),"곧");assert.equal(titles(spans.ok("list_tasks",{view:"today"})),"중");
 assert.equal(list({status:"done"}),"새 옛");assert.equal(list({status:"any",view:"no_date"}),"없음 새");assert.equal(list({done_from:day(0)}),"새");assert.equal(list({done_to:day(-1)}),"옛");
 assert.equal(list({due_from:day(0),due_to:day(6)}),"정오 오늘 주");assert.equal(list({category_id:"k"}),"오늘");
 // Words in a title, a memo or a subtask; Korean typed on a Mac too.
 assert.equal(list({query:"단어"}),"없음");assert.equal(list({query:"report"}),"먼");assert.equal(list({query:"오늘".normalize("NFD")}),"오늘");assert.equal(list({query:"없는말"}),"");
 // Every word, in any order and wherever it is; a part of a word is enough.
 assert.equal(list({query:"속 메모"}),"없음");assert.equal(list({query:"검토 먼"}),"먼");assert.equal(list({query:"초안 REPORT 검"}),"먼");assert.equal(list({query:"메모 없는말"}),"");assert.equal(list({query:"오늘 단어"}),"");
 const reply=w.ok("list_tasks",{due_from:day(0),due_to:day(7)});
 assert.deepEqual([reply.today,reply.weekday,reply.time,reply.total,typeof reply.time_zone],[day(0),"Mon","14:30",4,"string"]);assert.deepEqual(reply.categories,{k:"일"});
 assert.deepEqual(reply.tasks[0],{task_id:"noon",title:"정오",due_date:day(0),due_time:"12:00"});assert.deepEqual(reply.tasks[1],{task_id:"today",title:"오늘",due_date:day(0),important:true,category_ids:["k"]});
 assert.equal(reply.tasks[3].subtasks,"1/2");assert.equal(w.ok("list_tasks",{view:"no_date"}).tasks[0].memo,true);
 const span=w.ok("get_task",{task_id:"span"});assert.deepEqual([span.start_date,span.start_time,span.due_date,span.due_time],[day(-1),undefined,day(9),undefined]);
 assert.equal(w.ok("list_tasks",{status:"done"}).tasks[0].done_at,day(0)+" 09:00");
});

test("list_tasks: pages follow each other also when the list changes in between",()=>{
 const w=new World().user(...Array.from({length:7},(_,i)=>["task/addTask",[{tid:"t"+i,title:String(i),created_at:1000+i}]]));
 let reply=w.ok("list_tasks",{limit:3}),seen=titles(reply);assert.equal(seen,"0 1 2");assert.equal(reply.total,7);
 w.user(["task/deleteTask",["t0"]],["task/deleteTask",["t4"]]);
 reply=w.ok("list_tasks",{limit:3,cursor:reply.next_cursor});assert.equal(titles(reply),"3 5 6");assert.equal(reply.next_cursor,undefined);
 // The last one shown is gone: goes on with the first one that comes after it.
 const first=w.ok("list_tasks",{limit:2});w.user(["task/deleteTask",["t2"]]);assert.equal(titles(w.ok("list_tasks",{limit:2,cursor:first.next_cursor})),"3 5");
 // One of another list, or made up, is refused.
 assert.match(w.no("invalid_input","list_tasks",{limit:2,status:"any",cursor:first.next_cursor}),/^cursor: /);w.no("invalid_input","list_tasks",{cursor:"1.x.t1"});
 assert.equal(titles(w.ok("list_tasks",{limit:1,cursor:first.next_cursor})),"3"); // another page size is fine
});

// "Move everything overdue to tomorrow": the model reads a page, changes what is on it and asks for the
// next one. A task it has not seen yet must never be skipped; one it moved may come again.
test("list_tasks: whoever changes every page before the next one still gets to every task",()=>{
 const acts={
  move:(w,ids)=>w.ok("update_tasks",{tasks:ids.map(task_id=>({task_id,due_date:day(1)}))}),
  "move far":(w,ids)=>w.ok("update_tasks",{tasks:ids.map(task_id=>({task_id,due_date:day(90)}))}),
  finish:(w,ids)=>w.ok("complete_tasks",{tasks:ids.map(task_id=>({task_id}))}),
  delete:(w,ids)=>w.ok("delete_tasks",{task_ids:ids}),
  "finish the last":(w,ids)=>w.ok("complete_tasks",{tasks:[{task_id:ids.at(-1)}]}),
 };
 for(const filter of [{view:"overdue"},{due_from:day(-40)},{},{status:"any"}])for(const [name,act] of Object.entries(acts)){
  const w=new World({now:NOW}).user(...Array.from({length:23},(_,i)=>["task/addTask",[{tid:"t"+i,title:String(i),due_date:at(-1-i%7),created_at:1000+i%5}]]));
  const seen=new Set();let cursor,pages=0;
  do{
   const reply=w.ok("list_tasks",{...filter,limit:5,...(cursor?{cursor}:{})}),fresh=reply.tasks.map(t=>t.task_id).filter(id=>!seen.has(id));
   for(const id of fresh)seen.add(id);if(fresh.length)act(w,fresh);cursor=reply.next_cursor;assert.ok(++pages<20,name);
  }while(cursor);
  assert.equal(seen.size,23,JSON.stringify(filter)+" "+name);
 }
 // Done ones, the latest first; opened again page by page.
 const w=new World({now:NOW}).user(...Array.from({length:9},(_,i)=>["task/addTask",[{tid:"t"+i,title:String(i),done:true,done_at:at(-(i>>1)-1),created_at:1000+i}]])),seen=[];
 for(let cursor;;){const reply=w.ok("list_tasks",{status:"done",limit:2,...(cursor?{cursor}:{})}),ids=reply.tasks.map(t=>t.task_id);seen.push(...ids);w.ok("complete_tasks",{done:false,tasks:ids.map(task_id=>({task_id}))});if(!(cursor=reply.next_cursor))break;}
 assert.deepEqual(seen,Array.from({length:9},(_,i)=>"t"+i));
});

test("get_task: everything but the photos themselves; long ones are cut and say so",()=>{
 const photo=i=>({id:"photo-"+i,key:"c2VjcmV0LWtleQ",size:100,width:10,height:10,type:"image/jpeg"});
 const w=new World().user(["task/addTask",[{tid:"t",title:"긴 "+"가".repeat(300),memo:"줄1\n줄2",due_date:at(2),repeat_period:"week",alert_end:"off"}]],["task/addTask",[{tid:"b",title:"B",memo:"m".repeat(45000)}]],...Array.from({length:301},(_,i)=>["task/createSubtask",[{sid:"s"+i,title:"s"+i,created_at:1000+i},"b"]]));
 const key=[...w.rows].find(([,row])=>row.entityId==="t")[0],row=w.rows.get(key);
 w.rows=new Map(w.rows).set(key,{...row,fields:{...row.fields,photos:[photo(1),photo(2)],later_field:"unknown"}});
 const t=w.ok("get_task",{task_id:"t"}),text=JSON.stringify(t);
 assert.deepEqual([t.memo,t.repeat,t.remind],["줄1\n줄2","week","off"]);assert.equal(t.title.length,302);
 for(const word of ["photo-1","c2VjcmV0","unknown","sort_rank","generation"])assert.ok(!text.includes(word),word);
 assert.ok(!JSON.stringify(w.ok("list_tasks")).includes("c2VjcmV0"));assert.equal(w.ok("list_tasks",{query:"긴"}).tasks[0].title.length,200);
 const b=w.ok("get_task",{task_id:"b"});assert.equal(b.memo.length,40000);assert.match(b.memo_cut,/Only the user/);w.no("user_only","update_tasks",{tasks:[{task_id:"b",memo:"short"}]});w.ok("update_tasks",{tasks:[{task_id:"b",title:"B2"}]});assert.equal(b.subtasks.length,300);assert.equal(b.subtasks_left_out,1);assert.equal(b.subtasks[299].title,"s299");
 // What was shown, for the day's record of reading.
 const seen=(tool,args)=>agent.read(tool,agent.check(tool,args),w.ctx(connection())).seen;
 assert.deepEqual(seen("get_task",{task_id:"t"}),{tasks:["t"],memos:["t"]});assert.deepEqual(seen("list_tasks",{limit:1}),{tasks:["t"],memos:[]});assert.deepEqual(seen("list_categories",{}),{tasks:[],memos:[]});
 w.no("not_found","get_task",{task_id:"nope"});
});

test("the largest list fits one message of the helper",()=>{
 const w=new World().user(...Array.from({length:8},(_,i)=>["category/createCategory",[{cid:"category-with-a-long-id-"+i+"-0123456789",title:"분".repeat(40)}]]),
  ...Array.from({length:100},(_,i)=>["task/addTask",[{tid:"task-with-a-long-id-000000000000000-"+i,title:"가".repeat(500),memo:"m",due_date:at(5,10,0,0),repeat_period:"month",start_offset:DAY,important:true,alert_end:"on",categories:Array.from({length:8},(_,k)=>"category-with-a-long-id-"+k+"-0123456789")}]]));
 const bytes=Buffer.byteLength(JSON.stringify(w.ok("list_tasks",{limit:100})));assert.ok(bytes<230*1024,String(bytes));
});

test("long answers stay under the 256 KB of one message and say what is left out",()=>{
 const w=new World().user(["category/createCategory",[{cid:"k",title:"K"}]],["task/addTask",[{tid:"t",title:"가".repeat(500),memo:"나\n".repeat(20000)}]],...Array.from({length:400},(_,i)=>["task/createSubtask",[{sid:"s"+i,title:"다".repeat(490)+i,created_at:1000+i},"t"]]),
  ...Array.from({length:3000},(_,i)=>["task/addTask",[{tid:"task-with-a-long-id-000000000000000-"+i,title:"T",categories:["k"]}]]));
 const size=reply=>{const n=Buffer.byteLength(JSON.stringify(reply));assert.ok(n<230*1024,String(n));return reply;};
 const task=size(w.ok("get_task",{task_id:"t"}));assert.ok(task.subtasks.length>40);assert.equal(task.subtasks.length+task.subtasks_left_out,400);
 assert.equal(size(w.ok("update_subtasks",{task_id:"t",add:["x"]})).subtasks_left_out,401-task.subtasks.length);
 const gone=size(w.ok("delete_category",{category_id:"k"}));assert.equal(gone.tasks_that_had_it,3000);
 w.user(["task/deleteTask",["task-with-a-long-id-000000000000000-2999"]]);
 // What did not come back is named first, and the category with its new id.
 const back=size(w.ok("undo_change",{change_id:gone.change_id}));assert.deepEqual([back.items.length,back.items_left_out,back.items[0].why,back.items[1].old_category_id],[100,2901,"gone","k"]);
});

test("create_tasks: all fields, in the order given, all or none",()=>{
 const w=new World({now:NOW}).user(["category/createCategory",[{cid:"k",title:"K"}]]);
 const reply=w.ok("create_tasks",{tasks:[{title:"보고서",memo:"메모",due_date:day(3),due_time:"18:30",start_date:day(1),start_time:"09:00",repeat:"month",remind:"off",important:true,category_ids:["k"],subtasks:["첫째","둘째","셋째"]},{title:"둘"},{title:"셋",subtasks:[],category_ids:[]}]});
 const id=reply.tasks[0].task_id,f=w.row("task",id);
 assert.equal(f.due_date,at(3,18,30,0));assert.equal(f.due_date-f.start_offset,at(1,9,0,0));assert.equal(f.repeat_start_at,f.due_date);assert.deepEqual([f.alert_end,f.alert_start,f.important,f.done],["off","off",true,false]);assert.ok(w.has(id,"k"));
 const {subtasks,...task}=w.ok("get_task",{task_id:id});
 assert.deepEqual(task,{task_id:id,title:"보고서",due_date:day(3),due_time:"18:30",start_date:day(1),start_time:"09:00",repeat:"month",remind:"off",important:true,category_ids:["k"],memo:"메모"});assert.deepEqual(subtasks.map(s=>s.title),["첫째","둘째","셋째"]);
 assert.equal(titles(w.ok("list_tasks")),"보고서 둘 셋");
 assert.match(w.no("not_found","create_tasks",{tasks:[{title:"a"},{title:"b",category_ids:["k","gone"]}]}),/^tasks\[1\]\.category_ids\[1\]: /);
 assert.match(w.no("invalid_input","create_tasks",{tasks:[{title:"a"},{title:"b",due_date:day(1),start_date:day(2)}]}),/^tasks\[1\]\.start_date: /);
 assert.equal(w.ok("list_tasks").total,3);assert.equal(w.history.length,1);
});

test("update_tasks: only what is named changes, no change keeps no record",()=>{
 const w=new World({now:NOW}).user(["category/createCategory",[{cid:"k",title:"K"}]],["category/createCategory",[{cid:"m",title:"M"}]],["task/addTask",[{tid:"a",title:"A",memo:"one\n",due_date:at(-1),repeat_period:"day",categories:["k"]}]],["task/addTask",[{tid:"b",title:"B",due_date:at(-2,9,0,0)}]],["task/addTask",[{tid:"c",title:"C"}]]);
 // Everything overdue to tomorrow: the time of day stays.
 w.ok("update_tasks",{tasks:["a","b"].map(task_id=>({task_id,due_date:day(1)}))});
 assert.deepEqual([w.row("task","a").due_date,w.row("task","b").due_date],[at(1),at(1,9,0,0)]);assert.equal(w.row("task","a").repeat_period,"day");
 w.ok("update_tasks",{tasks:[{task_id:"a",title:" 새 제목 ",append_memo:"two",remove_category_ids:["k"],add_category_ids:["m"],important:true,remind:"on"}]});
 const a=w.ok("get_task",{task_id:"a"});assert.deepEqual([a.title,a.memo,a.category_ids,a.important,a.remind],["새 제목","one\ntwo",["m"],true,"on"]);
 // No due clears the start and the repeat with it.
 w.ok("update_tasks",{tasks:[{task_id:"a",due_date:null}]});const f=w.row("task","a");assert.deepEqual([f.due_date||0,f.repeat_period||"",f.start_offset||0],[0,"",0]);
 assert.match(w.no("invalid_input","update_tasks",{tasks:[{task_id:"c",repeat:"day"}]}),/^tasks\[0\]\.repeat: /);w.no("invalid_input","update_tasks",{tasks:[{task_id:"c",due_time:"10:00"}]});
 w.ok("update_tasks",{tasks:[{task_id:"c",due_date:day(2),due_time:"10:00",repeat:"year",start_date:day(1)}]});assert.equal(w.row("task","c").repeat_period,"year");
 w.ok("update_tasks",{tasks:[{task_id:"c",repeat:null,due_time:null,start_date:null}]});assert.deepEqual(w.ok("get_task",{task_id:"c"}),{task_id:"c",title:"C",due_date:day(2)});
 // Nothing different.
 const n=w.history.length,reply=w.ok("update_tasks",{tasks:[{task_id:"c",title:"C",important:false,due_date:day(2),remind:"default",repeat:null,remove_category_ids:["k"]}]});assert.equal(reply.change_id,null);assert.equal(w.history.length,n);
 // All tasks that are missing are named, and nothing is done.
 assert.match(w.no("not_found","update_tasks",{tasks:[{task_id:"x",title:"1"},{task_id:"c",title:"2"},{task_id:"y",title:"3"}]}),/^tasks\[0\]\.task_id, tasks\[2\]\.task_id: /);
 w.user(["task/updateTaskMemo",["c","m".repeat(9999)]]);assert.match(w.no("invalid_input","update_tasks",{tasks:[{task_id:"c",append_memo:"xy"}]}),/10002/);
});

test("complete_tasks: a repeating task needs the due it was read with",()=>{
 const w=new World({now:NOW}).user(["task/addTask",[{tid:"r",title:"R",due_date:at(0),repeat_period:"day"}]],["task/createSubtask",[{sid:"s",title:"s",done:true,done_at:5},"r"]],["task/addTask",[{tid:"a",title:"A"}]]);
 assert.match(w.no("invalid_input","complete_tasks",{tasks:[{task_id:"a"},{task_id:"r"}]}),/^tasks\[1\]\.expected_due_date: /);assert.equal(w.row("task","a").done,false);
 const call={tasks:[{task_id:"r",expected_due_date:day(0)},{task_id:"a"}]},reply=w.ok("complete_tasks",call);
 assert.deepEqual(reply.tasks.map(t=>[t.task_id,t.done,t.round_done,t.due_date]),[["r",undefined,true,day(1)],["a",true,undefined,undefined]]);
 // Sent once more it does not finish tomorrow too.
 const text=w.no("changed_since","complete_tasks",call);assert.match(text,new RegExp(day(1)));
 assert.equal(w.ok("list_tasks",{status:"done"}).total,2);
 w.no("changed_since","complete_tasks",{tasks:[{task_id:"a",expected_due_date:day(0)}]});
 w.ok("complete_tasks",{tasks:[{task_id:"a"}],done:false});assert.equal(w.row("task","a").done,false);
 assert.equal(w.ok("complete_tasks",{tasks:[{task_id:"a"}],done:false}).change_id,null);
});

test("update_subtasks and delete_subtasks stay inside the task named",()=>{
 const w=new World().user(["task/addTask",[{tid:"t",title:"T"}]],["task/addTask",[{tid:"u",title:"U"}]],["task/createSubtask",[{sid:"a",title:"a"},"t"]],["task/createSubtask",[{sid:"o",title:"o"},"u"]]);
 const reply=w.ok("update_subtasks",{task_id:"t",add:["b","c"],change:[{subtask_id:"a",title:"a2",done:true}]});
 assert.deepEqual(reply.subtasks.map(s=>[s.title,s.done]),[["a2",true],["b",undefined],["c",undefined]]);assert.equal(w.row("subtask","a","t").done_at,w.now);
 assert.match(w.no("not_found","update_subtasks",{task_id:"t",add:["x"],change:[{subtask_id:"o",done:true}]}),/^change\[0\]\.subtask_id: /);
 assert.match(w.no("not_found","delete_subtasks",{task_id:"t",subtask_ids:["a","o"]}),/^subtask_ids\[1\]: /);
 assert.equal(w.ok("delete_subtasks",{task_id:"t",subtask_ids:["a",reply.subtasks[1].subtask_id]}).deleted,2);assert.equal(w.ok("list_tasks",{query:"T"}).tasks[0].subtasks,"0/1");
 const undo=w.ok("undo_change",{change_id:w.history.at(-1).id});assert.deepEqual(undo.items.map(i=>[i.task_id,i.result]),[["t","back"]]);
 assert.deepEqual(w.ok("get_task",{task_id:"t"}).subtasks.map(s=>[s.title,s.done]),[["a2",true],["b",undefined],["c",undefined]]);
});

test("categories: a free color, a new name, and deleting one keeps its tasks",()=>{
 const w=new World().user(["category/createCategory",[{cid:"k",title:"K",color:"#6294FF"}]],["task/addTask",[{tid:"t",title:"T",categories:["k"]}]],["task/addTask",[{tid:"d",title:"D",categories:["k"],done:true,done_at:5}]]);
 const made=w.ok("create_category",{name:" 새\n것 "}).category;assert.deepEqual([made.name,made.color],["새 것","#4fc3d9"]);assert.equal(w.row("category",made.category_id).secret,false);
 assert.equal(w.ok("create_category",{name:"둘",color:"#ABCDEF"}).category.color,"#abcdef");
 assert.deepEqual(w.ok("update_category",{category_id:"k",name:"K2",color:"#000000"}).category,{category_id:"k",name:"K2",color:"#000000"});
 assert.deepEqual(w.ok("list_categories").categories.map(c=>[c.name,c.open_tasks]),[["K2",1],["새 것",0],["둘",0]]);
 const reply=w.ok("delete_category",{category_id:"k"});assert.deepEqual([reply.deleted,reply.tasks_that_had_it],[1,2]);
 assert.equal(w.ok("list_tasks",{status:"any"}).total,2);assert.equal(w.row("category","k"),undefined);
});

test("the order of the categories: every one of the list once, and hidden ones keep their place without a word",()=>{
 const w=new World().user(...[["a"],["S",true],["b"],["c"],["Z",true],["d"]].map(([cid,secret])=>["category/createCategory",[{cid,title:cid,secret:!!secret}]])),conn=connection({grants:["Z"]});
 const all=()=>[...w.rows.values()].filter(r=>r.entityType==="category").sort((x,y)=>BigInt(x.fields.sort_rank)<BigInt(y.fields.sort_rank)?-1:1).map(r=>r.entityId).join(""),listed=(c)=>w.ok("list_categories",{},c).categories.map(x=>x.category_id).join("");
 assert.equal(all(),"aSbcZd");assert.equal(listed(),"abcd");
 const reply=w.ok("reorder_categories",{category_ids:["d","a","b","c"]});
 assert.deepEqual([reply.categories.map(c=>c.category_id).join(""),all(),listed()],["dabc","dSabZc","dabc"]);
 // Nothing to do is no change, and one that is not complete changes nothing.
 assert.equal(w.ok("reorder_categories",{category_ids:["d","a","b","c"]}).change_id,null);
 assert.match(w.no("invalid_input","reorder_categories",{category_ids:["a","b","c"]}),/^category_ids: must name every category of list_categories once, in the new order\. Missing: d\./);
 for(const other of ["S","nope"])assert.match(w.no("not_found","reorder_categories",{category_ids:["d","a","b","c",other]}),/^category_ids\[4\]: /);
 bad("reorder_categories",{category_ids:["a","a"]},"category_ids[1]");bad("reorder_categories",{category_ids:[]},"category_ids");
 // An allowed secret one is moved like any other.
 assert.match(w.no("invalid_input","reorder_categories",{category_ids:["a","b","c","d"]},conn),/Missing: Z\./);
 w.ok("reorder_categories",{category_ids:["Z","a","b","c","d"]},conn);assert.equal(all(),"ZSabcd");
 const [mine,wide]=w.history;assert.deepEqual(wide.parts.map(p=>[p.type,p.rows[0].ids]),[["order",[["d","a","b","Z","c"],["Z","a","b","c","d"]]]]);
 // In the list of changes, and back again: the later one first.
 assert.equal(w.no("locked","undo_change",{change_id:mine.id}).includes(wide.id),true);
 const own=w.ok("list_changes",{}).changes.find(c=>c.change_id===mine.id);assert.deepEqual([own.undo,own.undo_first,own.items],["locked",wide.id,[{did:"changed",changed:["category_order"]}]]);
 assert.deepEqual(w.activity().map(c=>[c.state,c.items]),[["open",[{type:"order",id:"category",kind:"order",title:null}]],["locked",[{type:"order",id:"category",kind:"order",title:null}]]]);
 assert.deepEqual(w.ok("undo_change",{change_id:wide.id},conn).items,[{category_order:true,result:"back"}]);assert.equal(all(),"dSabZc");
 w.undo(mine.id);assert.equal(all(),"aSbcZd");
 // The user's own order since then stands.
 const {change_id}=w.ok("reorder_categories",{category_ids:["b","a","c","d"]});w.user(["category/updateCategoryOrder",["d","b",false]]);
 assert.equal(w.states()[change_id],"finished");w.no("nothing_left","undo_change",{change_id});assert.equal(listed(),"dbac");
 // Categories of old versions have no rank, and two can have the same.
 for(const rank of [undefined,"5"]){
  const v=new World().user(...["x","y","z"].map((cid,i)=>["category/createCategory",[{cid,title:cid,created_at:i+1}]]));
  v.rows=new Map([...v.rows].map(([key,r])=>[key,{...r,fields:{...r.fields,sort_rank:rank}}]));
  const id=v.ok("reorder_categories",{category_ids:["z","x","y"]}).change_id,order=()=>v.ok("list_categories").categories.map(c=>c.name).join("");
  assert.equal(order(),"zxy");v.undo(id);assert.equal(order(),"xyz");
 }
 // More than one call can name: only the user can order them, and hidden ones do not count.
 const many=new World();for(let i=0;i<301;i++)many.user(["category/createCategory",[{cid:"m"+i,title:"m",secret:i===300}]]);
 const ids=Array.from({length:300},(_,i)=>"m"+(299-i));many.ok("reorder_categories",{category_ids:ids});many.user(["category/updateCategorySecret",["m300",false]]);
 many.no("user_only","reorder_categories",{category_ids:ids});
});

test("the order of subtasks: the whole list, with new ones after it",()=>{
 const w=new World().user(["task/addTask",[{tid:"t",title:"T"}]],["task/addTask",[{tid:"u",title:"U"}]],...["a","b","c"].map((sid,i)=>["task/createSubtask",[{sid,title:sid,created_at:i+1},"t"]]),["task/createSubtask",[{sid:"o",title:"o"},"u"]]);
 const titles=()=>w.ok("get_task",{task_id:"t"}).subtasks.map(s=>s.title).join("");
 const first=w.ok("update_subtasks",{task_id:"t",order:["c","a","b"]});assert.deepEqual([first.subtasks.map(s=>s.title).join(""),titles()],["cab","cab"]);
 const both=w.ok("update_subtasks",{task_id:"t",order:["b","c","a"],add:["d"],change:[{subtask_id:"a",title:"A"}]});assert.equal(titles(),"bcAd");
 assert.match(w.no("invalid_input","update_subtasks",{task_id:"t",order:["b","c","a"]}),/^order: must name every subtask of get_task once.*Missing: /);
 assert.match(w.no("not_found","update_subtasks",{task_id:"t",order:["b","c","a","o"]}),/^order\[3\]: /);bad("update_subtasks",{task_id:"t"},"add");
 assert.equal(w.ok("update_subtasks",{task_id:"t",order:["b","c","a",both.subtasks.at(-1).subtask_id]}).change_id,null);
 const seen=w.ok("list_changes",{}).changes;assert.deepEqual(seen.map(c=>c.items[0].subtasks),[{added:1,deleted:0,changed:1,reordered:true},{added:0,deleted:0,changed:0,reordered:true}]);
 w.ok("undo_change",{change_id:both.change_id});assert.equal(titles(),"cab");w.ok("undo_change",{change_id:first.change_id});assert.equal(titles(),"abc");
 // One deleted before or after a new order comes back to its place.
 const gone=w.ok("delete_subtasks",{task_id:"t",subtask_ids:["b"]}).change_id;w.ok("update_subtasks",{task_id:"t",order:["c","a"]});w.ok("undo_change",{change_id:gone});assert.equal(titles(),"cba");
 // More than get_task shows cannot be named in full.
 const many=new World().user(["task/addTask",[{tid:"t",title:"T"}]],...Array.from({length:301},(_,i)=>["task/createSubtask",[{sid:"s"+i,title:"s"},"t"]]));
 assert.match(many.no("user_only","update_subtasks",{task_id:"t",order:["s1"]}),/^order: /);
});

test("rights: without reading only adding works, and deleting is its own switch",()=>{
 const w=new World().user(["task/addTask",[{tid:"t",title:"T"}]],["category/createCategory",[{cid:"k",title:"K"}]]);
 const args={list_tasks:{},get_task:{task_id:"t"},list_categories:{},request_secret_access:{},list_changes:{},create_tasks:{tasks:[{title:"n"}]},update_tasks:{tasks:[{task_id:"t",title:"n"}]},complete_tasks:{tasks:[{task_id:"t"}]},update_subtasks:{task_id:"t",add:["s"]},
  create_category:{name:"n"},update_category:{category_id:"k",name:"n"},reorder_categories:{category_ids:["k"]},undo_change:{change_id:"c"},delete_tasks:{task_ids:["t"]},delete_subtasks:{task_id:"t",subtask_ids:["s"]},delete_category:{category_id:"k"}};
 const may=(read,write,del)=>Object.keys(agent.TOOLS).filter(tool=>{const reply=w.call(tool,args[tool],connection({read,write,delete:del}));if(reply.error==="not_allowed")assert.match(reply.message,/Thread 설정 > MCP/);return reply.error!=="not_allowed";}).join(" ");
 assert.equal(may(false,false,false),"");assert.equal(may(false,true,false),"create_tasks create_category");assert.equal(may(false,false,true),"");
 assert.equal(may(true,false,false),READS.join(" "));
 assert.equal(may(true,true,false),Object.keys(agent.TOOLS).filter(t=>!t.startsWith("delete")).join(" "));
 // Cut while the call waited: the same as nothing allowed.
 assert.equal(w.call("list_tasks",{},null).error,"not_allowed");
 // What is not exactly true is not a right.
 assert.equal(w.call("list_tasks",{},connection({read:1})).error,"not_allowed");
});

test("limits: 200 changes and 40 deletions in 10 minutes, for each connection",()=>{
 const {take,WINDOW}=agent.limits,tasks=n=>({tasks:Array(n).fill({})});
 let times={},r;for(let i=0;i<10;i++){r=take(times,"create_tasks",tasks(20),1000+i);assert.equal(r.until,0);times=r.times;}
 r=take(times,"update_subtasks",{},2000);assert.equal(r.until,1000+WINDOW);r=take(times,"create_tasks",tasks(20),1000+WINDOW-1);assert.equal(r.until,1000+WINDOW);
 assert.equal(take(times,"create_tasks",tasks(20),1000+WINDOW).until,0);assert.equal(take(times,"create_tasks",tasks(20),1000).until,1000+WINDOW);
 // Reading and deletions are apart.
 assert.equal(take(times,"list_tasks",{},2000).until,0);
 r=take(times,"delete_subtasks",{subtask_ids:Array(30).fill("s")},2000);assert.equal(r.until,0);assert.equal(take(r.times,"delete_tasks",{task_ids:Array(11).fill("t")},2001).until,2000+WINDOW);assert.equal(take(r.times,"delete_tasks",{task_ids:Array(9).fill("t")},2001).until,0);
 // The clock set back by a day does not lock it out for a day.
 assert.equal(take(times,"create_tasks",tasks(20),1000-DAY).until,0);
 assert.equal(times.changes.length,200);assert.ok(Object.keys(agent.TOOLS).every(t=>{const c=agent.limits.cost(t,{tasks:[1],task_ids:[1],subtask_ids:[1]});return READS.includes(t)?!c.changes&&!c.deletions:c.changes+c.deletions===1;}));
});

test("an unknown error says nothing of its code, and a request number is kept with the record",()=>{
 assert.deepEqual(agent.refusal(Error("RELATION_TARGET_DELETED")),{error:"failed",message:"Thread could not do this. Nothing was changed."});
 const w=new World(),ctx={...w.ctx(connection()),request:"r-1"},{record}=agent.change("create_tasks",agent.check("create_tasks",{tasks:[{title:"T"}]}),ctx);
 assert.equal(record.request,"r-1");assert.deepEqual(record.by,{id:"c1",name:"Claude Code"});
 assert.throws(()=>agent.change("list_tasks",{},ctx),e=>e.agent.error==="unknown_tool");assert.throws(()=>agent.read("create_tasks",{tasks:[]},ctx),e=>e.agent.error==="unknown_tool");
});

test("the module needs nothing of Node or of a browser",()=>{
 const dir=path.dirname(require.resolve("@thread/e2ee/src/agent"));
 for(const file of fs.readdirSync(dir)){
  const code=fs.readFileSync(path.join(dir,file),"utf8").split("\n").filter(l=>!/^\s*\/\//.test(l)).join("\n");
  assert.ok(!/\b(Buffer|process|window|document|localStorage|console|setTimeout)\b/.test(code),file);
  for(const [,name] of code.matchAll(/require\("([^"]+)"\)/g))assert.ok(name.startsWith("."),`${file}: ${name}`);
 }
});

test("no character that is never drawn passes, in either direction",()=>{
 // Joiners and emoji variation marks may stay, one after a character (text.js).
 const kept=new Set([0x200c,0x200d,0xfe0e,0xfe0f]),left=[],{oneLine}=require("@thread/e2ee/src/agent/text");
 for(let c=0;c<0x110000;c++)if(/\p{Default_Ignorable_Code_Point}/u.test(String.fromCodePoint(c))&&!kept.has(c)&&oneLine("a"+String.fromCodePoint(c)+"b")!=="ab")left.push(c.toString(16));
 assert.deepEqual(left,[]);assert.equal(oneLine("음표 \u{1d11e} 👨‍👩‍👧 ❤️"),"음표 \u{1d11e} 👨‍👩‍👧 ❤️");
});
