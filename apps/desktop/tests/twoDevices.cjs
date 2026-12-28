// Shared synthetic fixture: two devices of one account, each with its own encrypted store, and an
// in-memory server with the v3 rules (versions per object, counters per device, receipts).
const assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter"),{EncryptedSynchronizer}=require("../public/electron/e2ee/synchronize");
const {MembershipHistory}=require("../public/electron/e2ee/readProtocol");
const p=require("../public/electron/e2ee/protocol"),m=require("../public/electron/e2ee/membership");
const VAULT="vault",EPOCH="1",KEY=Buffer.alloc(32,3);
const member=(id,keys)=>({id,role:"write",canAuthorizeDevices:true,signingKey:keys.signing.publicKey,encryptionKey:keys.encryption.publicKey});
async function twoDevices(t,{now=()=>Date.parse("2026-10-21T00:00:00Z")}={}){
 const keys={a:await p.createDevice(),b:await p.createDevice()};
 const body={schema:1,vaultId:VAULT,recoveryKey:Buffer.alloc(32,1),owner:member("a",keys.a)};
 const genesis={body,signature:await p.sign(keys.a.signing.privateKey,"genesis",body)},pin=p.fingerprint(body);
 let state=await m.verifyGenesis(genesis,pin);
 const add={vaultId:VAULT,revision:1,previous:state.head,signer:"a",operation:"add",device:member("b",keys.b)};
 const event={body:add,signature:await p.sign(keys.a.signing.privateKey,"membership",add)};state=await m.applyMembership(state,event);
 // onPush(record, accept): a test's own answer for one request (a lost connection, a race).
 const server={accepted:[],objects:new Map(),counters:new Map(),receipts:new Map(),conflicts:0,onPush:null};
 const accept=record=>{
  const raw=p.encode(record),{deviceId,mutationId,counter,operations}=record.body,prior=server.receipts.get(mutationId);
  assert.ok(raw.length<=p.MAX_BYTES&&operations.length<=100);
  if(prior){assert.ok(prior.raw.equals(raw));return prior.result;}
  assert.ok(BigInt(counter)>(server.counters.get(deviceId)??0n),"counters only grow");
  for(const op of operations){
   const old=server.objects.get(op.objectId);
   if(String(old?.version??0n)!==op.baseVersion||old?.deleted||(!old&&op.deleted)){server.conflicts++;throw Error("OBJECT_CONFLICT");}
  }
  for(const op of operations)server.objects.set(op.objectId,{version:BigInt(op.baseVersion)+1n,deleted:op.deleted});
  server.counters.set(deviceId,BigInt(counter));
  const result={seq:String(server.accepted.length+1),versions:Object.fromEntries(operations.map(op=>[op.objectId,String(BigInt(op.baseVersion)+1n)]))};
  server.accepted.push({record:raw.toString("base64"),result});server.receipts.set(mutationId,{raw,result});return result;
 };
 const transport={
  membership:async after=>({head:{vaultId:VAULT,revision:1,digest:state.head},genesis:p.encode(genesis).toString("base64"),records:after<1?[p.encode(event).toString("base64")]:[],next:1,more:false}),
  pull:async proof=>{
   const {after,until}=proof.body.parameters,target=until==="0"?String(server.accepted.length):until;
   const changes=server.accepted.slice(Number(after),Math.min(Number(target),Number(after)+32)),next=String(Number(after)+changes.length);
   return {until:target,next,more:next!==target,changes};
  },
  push:async record=>server.onPush?server.onPush(record,()=>accept(record)):accept(record),
 };
 const device=async id=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-two-devices-"));
  const store=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,2),scope:{environment:"development",accountId:"fixture",vaultId:VAULT},create:true});
  const replica=new EncryptedReplica(store,{vaultId:VAULT,epoch:EPOCH,deviceId:id}),history=await new MembershipHistory(genesis,pin).initialize();
  const engine=new EncryptedSynchronizer({replica,history,device:keys[id],deviceId:id,epoch:EPOCH,keyForGeneration:async()=>KEY,transport});
  t.after(()=>{engine.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const app=new ApplicationAdapter(replica,{now});
  // The confirmed, live rows: [{objectId, row}].
  const confirmed=()=>{const all=[];for(let after="";;){const page=store.entries("confirmed",after,256);all.push(...page);if(page.length<256)break;after=page.at(-1).id;}
   return all.filter(item=>item.value.fields?.length&&!item.value.deleted).map(item=>({objectId:item.id,row:item.value.fields[0].value}));};
  return {store,replica,engine,app,confirmed,edit:(topic,...args)=>app.mutate(topic,args),lists:()=>app.lists(),sync:()=>engine.run()};
 };
 const a=await device("a"),b=await device("b");
 // Both up to date with nothing left to send.
 const settle=async(...order)=>{for(const one of order.length?order:[a,b,a]){const {pending,conflicts}=await one.sync();assert.deepEqual([pending,conflicts],[0,0]);}};
 return {server,a,b,settle};
}
module.exports={twoDevices};
