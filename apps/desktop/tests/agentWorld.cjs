// Shared synthetic fixture for the AI app rules (packages/e2ee/src/agent): an account in memory,
// the user's own edits through the shared model, and calls as the main process makes them.
const assert=require("node:assert/strict");
require("../public/electron/e2ee/platform");
const agent=require("@thread/e2ee/src/agent"),{command,expand,compositeTopics}=require("@thread/e2ee/src/model/entities");
const {arrange}=require("@thread/e2ee/src/agent/order"),{optimistic,identity}=require("@thread/e2ee/src/model/optimistic"),{completeRecurring}=require("@thread/e2ee/src/recurrence");
const READS=["list_tasks","get_task","list_categories","request_secret_access","list_changes"],DAY=86400000;
const clone=value=>JSON.parse(JSON.stringify(value));
// The app shares its rows with every reader, so nothing may write into them.
const freeze=value=>{if(value&&typeof value==="object"&&!Object.isFrozen(value)){Object.freeze(value);Object.values(value).forEach(freeze);}return value;};
function rng(seed){return n=>{seed=(seed+0x6D2B79F5)|0;let x=Math.imul(seed^(seed>>>15),1|seed);x=(x+Math.imul(x^(x>>>7),61|x))^x;return ((x^(x>>>14))>>>0)%n;};}
// Model topics on a row map, all of them in one go, as ApplicationAdapter.mutate does. ["order", [ids, tid]]
// is a new order of the categories or of a task's subtasks, as the tools give it.
function edit(rows,steps,now,accountId="acct"){
 const next=new Map([...rows].map(([key,row])=>[key,clone(row)]));
 for(const [topic,args] of steps.flatMap(([topic,args])=>topic==="order"?[[topic,args]]:compositeTopics.has(topic)?expand(topic,args,{rows:[...next.values()]},now,{accountId}):[[topic,args]])){
  if(topic==="order"){arrange(next,...args,now);continue;}
  const m=command(topic,args,{rows:[...next.values()]});
  if(m.operation==="completeRecurringTask")completeRecurring(next,m,accountId,now);else optimistic(next,{...m,localTime:now});
 }
 return new Map([...next].filter(([,row])=>row.operation!=="delete"));
}
const connection=(more={})=>({id:"c1",name:"Claude Code",read:true,write:true,delete:true,grants:[],...more});
class World{
 constructor({now=new Date(2026,11,28,14,30).getTime(),prefix="n"}={}){this.rows=new Map();this.history=[];this.now=now;this.prefix=prefix;this.made=0;}
 newId=()=>`${this.prefix}${++this.made}`;
 tick(ms=1000){return this.now+=ms;}
 // The user, on this device or another one.
 user(...steps){this.rows=edit(this.rows,steps,this.tick());return this;}
 ctx(conn){for(const row of this.rows.values())freeze(row);freeze(this.history);return {rows:this.rows,connection:conn,history:this.history,accountId:"acct",now:this.now,newId:this.newId};}
 // What the vault keeps: deleted rows are gone and the record is stored; the old one of an undo is replaced.
 save({rows,record}){
  this.rows=new Map([...rows].filter(([,row])=>row.operation!=="delete"));
  if(record)this.history=this.history.some(c=>c.id===record.id)?this.history.map(c=>c.id===record.id?record:c):[...this.history,record];
 }
 // One call; the answer, or the refusal. A refusal never changes anything.
 call(tool,args={},conn=connection()){
  this.tick();
  try{
   const input=agent.check(tool,args);
   if(READS.includes(tool))return agent.read(tool,input,this.ctx(conn)).reply;
   const done=agent.change(tool,input,this.ctx(conn));this.save(done);return done.reply;
  }catch(error){if(!error.agent)throw error;return agent.refusal(error);}
 }
 ok(tool,args,conn){const reply=this.call(tool,args,conn);assert.equal(reply.error,undefined,JSON.stringify(reply));return reply;}
 no(code,tool,args,conn){const before=this.rows,reply=this.call(tool,args,conn);assert.equal(reply.error,code,JSON.stringify(reply));assert.equal(this.rows,before);return reply.message;}
 // The undo button in Thread.
 undo(id){this.tick();const done=agent.undo(id,this.ctx(null));this.save(done);return done.result;}
 activity(more={}){return agent.activity(this.history,this.rows,{now:this.now,...more});}
 states(){return Object.fromEntries(this.activity().map(c=>[c.id,c.state]));}
 row(type,id,parent){return this.rows.get(identity({entityType:type,entityId:id,parentId:parent}))?.fields;}
 has(tid,cid){return !!this.row("taskCategory",cid,tid)?.present;}
}
module.exports={agent,World,connection,edit,rng,clone,freeze,DAY,READS};
