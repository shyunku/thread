const {randomBytes}=require("./platform");
const p=require("./protocol"),sync=require("./syncProtocol");
const {SnapshotVerifier}=require("./readProtocol");
const META="$sync-state";
const {bucketRows}=require("./bucketCache");
const {rebaseChange,sentElsewhere}=require("./rebase");
// An outbox row is one encoded record (p.MAX_BYTES) and, once signed, holds a draft three
// ways: its changes, the versions they were made on (bases, for a rebase) and the signed
// record. That row is the real limit, not the request (also 1 MiB, but only the record), so
// a draft is measured as all three together (#117.5). The reserve covers the rest of the row:
// scope names, counters, the signature and the review marks (under 1 KiB at their longest).
const DRAFT_BYTES=p.MAX_BYTES-4096;
// Bases of a signed draft that did not fit its outbox row, in the recovery bucket.
const BASES="$draft-bases-";
// The two copies of the changes in a signed draft. A sealed field is under 64 bytes longer
// than its value (nonce, tag, names). Encoded bytes, not characters: Korean takes three each.
const signedBytes=(size,changes)=>2*size+64*changes.reduce((n,c)=>n+c.fields.length,0);
// Removes a queued draft with the bases kept apart for it.
function dropDraft(db,id,draft){db.delete("outbox",id);if(!draft.bases)db.delete("recovery",BASES+id);}
function rows(store,bucket){const all=[];let after="";for(;;){const page=store.entries(bucket,after,256);all.push(...page);if(page.length<256)return all;after=page[page.length-1].id;}}
function overlay(change){return {...change,version:(sync.decimal(change.baseVersion)+1n).toString(),pending:true};}
class EncryptedReplica {
 constructor(store,scope,{initialize=true}={}){
  this.store=store;
  if(!scope||Object.keys(scope).length!==3||!["vaultId","epoch","deviceId"].every(k=>typeof scope[k]==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(scope[k])))throw Error("INVALID_REPLICA_SCOPE");
  this.scope=p.decode(p.encode(scope));
  store.transaction(db=>{const meta=db.get("confirmed",META);if(meta){if(!p.encode(meta.scope).equals(p.encode(scope)))throw Error("REPLICA_SCOPE_MISMATCH");}else if(initialize)db.put("confirmed",META,{scope:this.scope,cursor:"0",counter:"0",deviceCounters:[]});else if(["confirmed","visible","outbox"].some(bucket=>db.entries(bucket,"",1).length))throw Error("REPLICA_METADATA_MISSING");});
 }
 // The outbox in counter order. Rows come from the store's decoded-bucket cache (only
 // rows written since the last read are decoded again, #98) and must not be modified.
 pending(){
  const all=bucketRows(this.store,"outbox");if(all.length>10000)throw Error("OUTBOX_LIMIT");
  return [...all].sort((a,b)=>sync.decimal(a.value.counter)<sync.decimal(b.value.counter)?-1:1);
 }
 cursor(){return this.store.get("confirmed",META).cursor;}
 status(){const pending=this.pending();return {cursor:this.cursor(),pending:pending.length,conflicts:pending.filter(row=>row.value.status==="conflict").length};}
 enqueue(changes){
  const id=randomBytes(16).toString("hex");this.store.transaction(db=>{
   if(!Array.isArray(changes)||changes.length<1||changes.length>100)throw Error("INVALID_DRAFT");
   const pending=this.pending(),ids=new Set(),bases=[];
   if(pending.length>=10000)throw Error("OUTBOX_LIMIT");
   for(const c of changes){if(!c||typeof c.objectId!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(c.objectId)||ids.has(c.objectId))throw Error("INVALID_DRAFT");ids.add(c.objectId);
    sync.decimal(c.baseVersion);if(sync.decimal(c.baseVersion)===18446744073709551615n)throw Error("VERSION_LIMIT");
    if(typeof c.deleted!=="boolean"||!Array.isArray(c.fields)||c.fields.length>256||(c.deleted?c.fields.length!==0:c.fields.length===0))throw Error("INVALID_DRAFT");
    const slots=new Set();for(const field of c.fields){if(!field||!Number.isSafeInteger(field.slot)||field.slot<0||slots.has(field.slot))throw Error("INVALID_DRAFT");slots.add(field.slot);}
    const prior=db.get("visible",c.objectId)||db.get("confirmed",c.objectId);
    if((prior?.version??"0")!==c.baseVersion)throw Error("LOCAL_BASE_CONFLICT");
    if(pending.some(row=>row.value.status==="conflict"&&row.value.changes.some(old=>old.objectId===c.objectId)))throw Error("CONFLICT_REVIEW_REQUIRED");
    bases.push({objectId:c.objectId,value:prior});
   }
   // It could be saved but never signed, and would stop every later sync: refuse it whole.
   if(signedBytes(p.encode(changes).length,changes)>DRAFT_BYTES)throw Error("ENCODING_SIZE");
   const meta=db.get("confirmed",META),reserved=sync.decimal(db.get("recovery","$migration-counter-"+this.scope.deviceId)||"0");
   const counter=((sync.decimal(meta.counter)>reserved?sync.decimal(meta.counter):reserved)+1n).toString();sync.decimal(counter,true);
   db.put("confirmed",META,{...meta,counter});db.put("outbox",id,{status:"draft",counter,changes,bases});
   for(const c of changes)db.put("visible",c.objectId,overlay(c));
  });return id;
 }
 // Queues one edit as as many drafts as its size needs, in one local transaction: at most
 // 100 changes each, and small enough to be signed, in the order given. Rows that follow a
 // deletion belong to it and stay in its draft (a deleted task and its relations, see
 // applicationAdapter sendOrder). Each later draft repeats one row of the draft before it (an
 // unchanged rewrite), so prepare holds it back until that draft is through
 // (WAITING_FOR_PREVIOUS_EDIT) and a conflict on that draft rebases it along, still after
 // it. The repeat is dropped as a no-op once rebased, so the order is kept through one
 // conflict; a second conflict on the same draft can still reorder them.
 enqueueSplit(changes){return this.store.transaction(db=>{
  const measure=change=>{
   const {objectId}=change,size=p.encode(change).length;
   return {change,size,weight:signedBytes(size,[change])+p.encode({objectId,value:db.get("visible",objectId)||db.get("confirmed",objectId)}).length};
  };
  const items=changes.map(measure);
  if(items.length<=100&&items.reduce((n,item)=>n+item.weight,0)<=DRAFT_BYTES)return [this.enqueue(changes)];
  const ids=[],joined=[];
  items.forEach(({change},i)=>joined.push(i>0&&!change.deleted&&(items[i-1].change.deleted||joined[i-1])));
  // The repeated row is the smallest one queued so far; the drafts share it from then on.
  let link=null;
  for(let i=0;i<items.length;){
   const chunk=[],start=i;let used=0;
   if(link){
    const again=measure({...link.change,baseVersion:(sync.decimal(link.change.baseVersion)+1n).toString()});
    // A row that takes a whole draft (over about 340 KB) goes without it, in counter order only.
    if(again.weight+items[i].weight<=DRAFT_BYTES){chunk.push(again);used=again.weight;}
   }
   do{used+=items[i].weight;chunk.push(items[i++]);}
   while(i<items.length&&chunk.length<100&&used+items[i].weight<=DRAFT_BYTES);
   // Rows that belong together and would be cut here go to the next draft, unless they fill this one.
   let end=i;while(joined[end]&&end>start)end--;
   if(end>start){chunk.length-=i-end;i=end;}
   ids.push(this.enqueue(chunk.map(item=>item.change)));
   for(const item of chunk)if(!item.change.deleted&&(!link||item.change.objectId===link.change.objectId||item.size<link.size))link=item;
  }
  return ids;
 });}
 async prepare(id,context){
  const draft=this.store.get("outbox",id);if(!draft||draft.status==="conflict")throw Error("DRAFT_UNAVAILABLE");
  if(context.state.vaultId!==this.scope.vaultId||context.deviceId!==this.scope.deviceId||context.epoch!==this.scope.epoch)throw Error("REPLICA_SCOPE_MISMATCH");
  if(draft.record)return p.decode(draft.record);
  if(this.pending().some(row=>sync.decimal(row.value.counter)<sync.decimal(draft.counter)&&row.value.changes.some(c=>draft.changes.some(next=>next.objectId===c.objectId))))throw Error("WAITING_FOR_PREVIOUS_EDIT");
  for(const c of draft.changes)if((this.store.get("confirmed",c.objectId)?.version??"0")!==c.baseVersion)throw Error("LOCAL_BASE_CONFLICT");
  // Never sent, and not to be sent as it is: queued by an older version and too large to sign, or
  // it creates a row another device has sent meanwhile. The synchronizer answers this error with a
  // rebase, which queues it again in parts, or onto that row's object, or holds it for review.
  if(signedBytes(p.encode(draft.changes).length,draft.changes)>DRAFT_BYTES||sentElsewhere(this.store,draft.changes).size)throw Error("DRAFT_REQUEUE_REQUIRED");
  const record=await sync.createBatch({...context,counter:draft.counter,mutationId:id,changes:draft.changes});
  this.store.transaction(db=>{
   const current=db.get("outbox",id),before=p.encode(draft),signed=p.encode(record);
   if(!current||!p.encode(current).equals(before))throw Error("DRAFT_CHANGED");
   const next={...draft,status:"prepared",record:signed};
   // One very large row, or a draft an older version queued: its bases go to a row of their own.
   if(draft.bases&&before.length+signed.length+256>p.MAX_BYTES){db.put("recovery",BASES+id,draft.bases);delete next.bases;}
   db.put("outbox",id,next);
  });
  return record;
 }
 async applyChange({record,result},context){
  sync.verifyReceipt(record,result);const meta=this.store.get("confirmed",META);
  if(context.state.vaultId!==this.scope.vaultId||context.epoch!==this.scope.epoch)throw Error("REPLICA_SCOPE_MISMATCH");
  if(sync.decimal(result.seq)!==sync.decimal(meta.cursor)+1n)throw Error("SYNC_CURSOR_MISMATCH");
  const objects=await sync.decryptBatch(record,{...context,lastCounter:meta.deviceCounters.find(d=>d.deviceId===record.body.deviceId)?.counter??"0"});
  this.store.transaction(db=>{
   const current=db.get("confirmed",META);if(!p.encode(current).equals(p.encode(meta)))throw Error("REPLICA_CHANGED");
   const local=db.get("outbox",record.body.mutationId);if(local&&(!local.record||!local.record.equals(p.encode(record))))throw Error("MUTATION_ID_COLLISION");
   for(const object of objects)if((db.get("confirmed",object.objectId)?.version??"0")!==object.baseVersion)throw Error("CONFIRMED_VERSION_MISMATCH");
   if(local){require("./reencryption").receipt(db,record);dropDraft(db,record.body.mutationId,local);}
   const pending=this.pending();
   for(const object of objects){db.put("confirmed",object.objectId,object);if(!pending.some(row=>row.value.changes.some(c=>c.objectId===object.objectId)))db.put("visible",object.objectId,{...object,pending:false});}
   db.put("confirmed",META,{...meta,cursor:result.seq,deviceCounters:[...meta.deviceCounters.filter(d=>d.deviceId!==record.body.deviceId),{deviceId:record.body.deviceId,counter:record.body.counter}]});
  });
 }
 preserveConflict(id,reason="OBJECT_CONFLICT"){this.store.transaction(db=>{
  if(!["OBJECT_CONFLICT","STALE_SIGNED_REQUEST"].includes(reason))throw Error("INVALID_REVIEW_REASON");
  const draft=db.get("outbox",id);if(!draft)throw Error("DRAFT_UNAVAILABLE");
  if(draft.status==="conflict")return;
  db.put("recovery",id,draft);db.put("outbox",id,{...draft,status:"conflict",reviewReason:reason});
 });}
 // Re-queues a rejected draft (OBJECT_CONFLICT / LOCAL_BASE_CONFLICT) against the latest
 // version, together with later drafts on the same objects so their order is kept.
 // Only unsigned later drafts may be rewritten; the rejected one was not accepted.
 rebase(id){return this.store.transaction(db=>{
  const pending=this.pending(),index=pending.findIndex(row=>row.id===id);
  if(index<0)throw Error("DRAFT_UNAVAILABLE");
  const objects=new Set(pending[index].value.changes.map(c=>c.objectId)),chain=[pending[index]];
  for(const row of pending.slice(index+1))if(row.value.changes.some(c=>objects.has(c.objectId))){
   if(row.value.record||row.value.status==="conflict")throw Error("REBASE_DEPENDENT_SIGNED");
   chain.push(row);for(const c of row.value.changes)objects.add(c.objectId);
  }
  const bases=new Map(chain.map(row=>[row.id,row.value.bases||db.get("recovery",BASES+row.id)]));
  for(const list of bases.values())if(!Array.isArray(list))throw Error("REBASE_BASE_MISSING");
  const ids=new Set(chain.map(row=>row.id)),rest=pending.filter(row=>!ids.has(row.id));
  for(const row of chain)dropDraft(db,row.id,row.value);
  for(const objectId of objects){
   const latest=rest.flatMap(row=>row.value.changes).filter(c=>c.objectId===objectId).at(-1),confirmed=db.get("confirmed",objectId);
   if(latest)db.put("visible",objectId,overlay(latest));else if(confirmed)db.put("visible",objectId,{...confirmed,pending:false});else db.delete("visible",objectId);
  }
  // A row created here that another device has sent too: this device's create and its later edits
  // go to that object.
  const sent=sentElsewhere(db,chain.flatMap(row=>row.value.changes)),queued=[];
  for(const row of chain){
   const changes=[];
   for(const change of row.value.changes){
    const base=bases.get(row.id).find(entry=>entry.objectId===change.objectId)?.value??null,objectId=sent.get(change.objectId)||change.objectId;
    if(objectId!==change.objectId&&row.value.changes.some(c=>c.objectId===objectId))continue;
    const next=rebaseChange(base,{...change,objectId},db.get("visible",objectId)||db.get("confirmed",objectId)||null);
    if(next)changes.push(next);
   }
   // Values taken over from the other device can make it larger than it was.
   if(changes.length)queued.push(...this.enqueueSplit(changes));
  }
  return {rebased:chain.length,queued};
 });}
 async acknowledgeSnapshot({record,result},context){
  sync.verifyReceipt(record,result);
  if(context.state.vaultId!==this.scope.vaultId||context.epoch!==this.scope.epoch)throw Error("REPLICA_SCOPE_MISMATCH");
  const objects=await sync.decryptBatch(record,{...context,lastCounter:"0"});
  this.store.transaction(db=>{
   const meta=db.get("confirmed",META),draft=db.get("outbox",record.body.mutationId);
   if(!draft?.record||!draft.record.equals(p.encode(record)))throw Error("MUTATION_ID_COLLISION");
   if(sync.decimal(result.seq)>sync.decimal(meta.cursor))throw Error("SYNC_CURSOR_MISMATCH");
   for(const object of objects){
    const confirmed=db.get("confirmed",object.objectId);
    if(!confirmed||sync.decimal(confirmed.version)<sync.decimal(object.version))throw Error("SNAPSHOT_OBJECT_ROLLBACK");
    if(confirmed.version===object.version&&!p.encode(confirmed).equals(p.encode(object)))throw Error("SNAPSHOT_OBJECT_FORK");
   }
   require("./reencryption").receipt(db,record);
   dropDraft(db,record.body.mutationId,draft);
   const pending=this.pending();
   for(const object of objects){
    const latest=pending.flatMap(row=>row.value.changes).filter(c=>c.objectId===object.objectId).at(-1);
    db.put("visible",object.objectId,latest?overlay(latest):{...db.get("confirmed",object.objectId),pending:false});
   }
  });
 }
 async installSnapshot({snapshot,history,keyForGeneration,pages}){
  const initial=this.store.get("confirmed",META),before=initial||{scope:this.scope,cursor:"0",counter:"0",deviceCounters:[]},prefix="$snapshot-"+randomBytes(16).toString("hex")+"-";
  const staged=()=>rows(this.store,"recovery").filter(row=>row.id.startsWith(prefix));
  const verifier=new SnapshotVerifier({snapshot,history,keyForGeneration,epoch:this.scope.epoch,minimumSeq:before.cursor,stage:async value=>this.store.put("recovery",prefix+value.objectId,value)});
  try{
   for await(const page of pages)await verifier.addPage(page);
   const verified=verifier.finish();
   this.store.transaction(db=>{
    const current=db.get("confirmed",META);
    if(!p.encode(current).equals(p.encode(initial)))throw Error("REPLICA_CHANGED");
    const values=staged(),map=new Map(values.map(row=>[row.value.objectId,row.value]));
    // A server cannot erase or roll back an object already pinned locally.
    for(const row of rows(db,"confirmed"))if(row.id!==META){
     const next=map.get(row.id);if(!next||sync.decimal(next.version)<sync.decimal(row.value.version))throw Error("SNAPSHOT_OBJECT_ROLLBACK");
     if(next.version===row.value.version&&!p.encode(next).equals(p.encode(row.value)))throw Error("SNAPSHOT_OBJECT_FORK");
    }
    for(const bucket of ["confirmed","visible"])for(const row of rows(db,bucket))if(row.id!==META)db.delete(bucket,row.id);
    for(const {value} of values){db.put("confirmed",value.objectId,value);db.put("visible",value.objectId,{...value,pending:false});}
    // Snapshot membership/manifest is not an acknowledgement of local drafts.
    for(const row of this.pending())for(const change of row.value.changes)db.put("visible",change.objectId,overlay(change));
    const counters=new Map(before.deviceCounters.map(d=>[d.deviceId,sync.decimal(d.counter)]));
    for(const d of verified.deviceCounters){const n=sync.decimal(d.counter);if(n>(counters.get(d.deviceId)||0n))counters.set(d.deviceId,n);}
    const reserved=sync.decimal(db.get("recovery","$migration-counter-"+this.scope.deviceId)||"0");
    const counter=[sync.decimal(before.counter),counters.get(this.scope.deviceId)||0n,reserved].reduce((a,b)=>a>b?a:b).toString();
    db.put("confirmed",META,{...before,cursor:verified.cursor,counter,deviceCounters:[...counters].map(([deviceId,n])=>({deviceId,counter:n.toString()}))});
    for(const row of values)db.delete("recovery",row.id);
   });
  }catch(error){
   // Only this attempt's encrypted staging copies; never live state or drafts.
   try{this.store.transaction(db=>{for(const row of staged())db.delete("recovery",row.id);});}catch{}
   throw error;
  }
 }
}
module.exports={EncryptedReplica};
