const {randomBytes}=require("./platform");
const KEY="$reencryption-job";
function status(store){const job=store.get("recovery",KEY);return job?{phase:job.phase,generation:job.generation,count:job.count,pending:!!job.pending,reason:job.reason||null}:null;}
function authority(replica){
 const meta=replica.store.get("confirmed","$sync-state"),value=replica.store.get("recovery","$last-sync-authority");
 if(!value||value.epoch!==replica.scope.epoch||value.cursor!==meta.cursor||!Number.isSafeInteger(value.keyGeneration))throw Error("VERIFIED_SYNC_REQUIRED");
 return value;
}
function receipt(store,record){
 const job=store.get("recovery",KEY);
 if(job?.pending===record.body.mutationId&&job.epoch===record.body.epoch&&job.generation===record.body.keyGeneration)
  store.put("recovery",KEY,{...job,verified:true});
}
function execute(replica,action,input={}){
 const store=replica.store;
 if(action==="status")return status(store);
 if(!["start","step","cancel"].includes(action)||input.confirmed!==true)throw Error("REENCRYPTION_CONSENT_REQUIRED");
 return store.transaction(db=>{
  let job=db.get("recovery",KEY);
  if(action==="cancel"){
   if(!job)throw Error("REENCRYPTION_NOT_STARTED");
   // Never remove a sent/unsent draft or its evidence.
   db.put("recovery",KEY,{...job,phase:"CANCELLED"});return status(db);
  }
  const current=authority(replica);
  if(action==="start"){
   if(job&&!["DONE","CANCELLED"].includes(job.phase))throw Error("REENCRYPTION_ALREADY_PENDING");
   if(replica.pending().length)throw Error("LOCAL_PENDING_CONFLICT");
   if(job)db.put("recovery","$reencryption-history-"+job.id,job);
   job={id:randomBytes(16).toString("hex"),phase:"READY",epoch:replica.scope.epoch,generation:current.keyGeneration,after:"",count:0,pending:null};
   db.put("recovery",KEY,job);return status(db);
  }
  if(!job||!["READY","WAITING","PAUSED"].includes(job.phase))throw Error("REENCRYPTION_NOT_STARTED");
  if(current.keyGeneration!==job.generation||current.epoch!==job.epoch)throw Error("KEY_GENERATION_CHANGED");
  if(job.pending){
   if(job.verified)job={...job,after:job.next,count:job.count+job.batchCount};
   // Gone without a receipt: another device changed a row of the batch first, and the rebase dropped
   // the unchanged rewrites. The same batch is taken again.
   else if(db.get("outbox",job.pending))throw Error("REENCRYPTION_RECEIPT_REQUIRED");
   job={...job,phase:"READY",pending:null,verified:false};
  }
  if(replica.pending().length)throw Error("LOCAL_PENDING_CONFLICT");
  // Deleted objects have nothing to encrypt, and the server takes no write on them.
  let live=[];
  for(let after=job.after;!live.length;){
   const page=db.entries("confirmed",after,100);
   if(!page.length){db.put("recovery",KEY,{...job,phase:"DONE"});return status(db);}
   live=page.filter(row=>row.id!=="$sync-state"&&!row.value.deleted);after=page.at(-1).id;
  }
  // As many as one draft holds; the next batch starts after the last one taken.
  let changes=live.map(({value})=>({objectId:value.objectId,baseVersion:value.version,deleted:false,fields:value.fields}));
  changes=changes.slice(0,replica.fitting(changes));
  const draft=replica.enqueue(changes);
  db.put("recovery",KEY,{...job,phase:"WAITING",pending:draft,next:live[changes.length-1].id,batchCount:changes.length,verified:false});
  return status(db);
 });
}
function advance(replica){
 const store=replica.store,job=store.get("recovery",KEY);
 if(!job||!["READY","WAITING"].includes(job.phase))return;
 try{execute(replica,"step",{confirmed:true});}
 catch(error){
  const reason=["KEY_GENERATION_CHANGED","LOCAL_PENDING_CONFLICT","REENCRYPTION_RECEIPT_REQUIRED","VERIFIED_SYNC_REQUIRED"].includes(error.message)?error.message:"REENCRYPTION_REVIEW_REQUIRED";
  store.put("recovery",KEY,{...store.get("recovery",KEY),phase:"PAUSED",reason});
 }
}
module.exports={execute,receipt,advance};
