const p=require("./protocol");
function createTransport({endpoint,token,renewToken,fetch:send=globalThis.fetch,timeout=15000}){
 const base=new URL(endpoint);
 if(base.username||base.password||base.search||base.hash||
  (base.protocol!=="https:"&&!(base.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(base.hostname))))
  throw Error("INSECURE_SYNC_ENDPOINT");
 async function request(path,record,signal,maxResponse=8*p.MAX_BYTES){
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)throw Error("SYNC_CANCELLED");
  signal?.addEventListener("abort",abort,{once:true});
  const timer=setTimeout(abort,timeout);
  try{
   let credentials=await token();
   if(typeof credentials!=="string"||!credentials)throw Error("AUTH_REQUIRED");
   let response;
   for(let attempt=0;attempt<2;attempt++){
    response=await send(new URL(path,base).href,{method:record?"POST":"GET",headers:{Authorization:"Bearer "+credentials,...(record?{"Content-Type":"application/cbor"}:{})},body:record?p.encode(record):undefined,signal:controller.signal,redirect:"error"});
    if(response.status!==401)break;
    await response.body?.cancel?.();
    if(attempt||typeof renewToken!=="function")throw Error("UNAUTHORIZED");
    credentials=await renewToken(credentials);
    if(typeof credentials!=="string"||!credentials)throw Error("UNAUTHORIZED");
   }
   if(response.status===204){await response.body?.cancel?.();return null;}
   const reader=response.body?.getReader();if(!reader)throw Error("INVALID_SYNC_RESPONSE");
   const chunks=[];let length=0;
   for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>maxResponse){await reader.cancel();throw Error("SYNC_RESPONSE_TOO_LARGE");}chunks.push(Buffer.from(value));}
   let body;try{body=JSON.parse(Buffer.concat(chunks).toString("utf8"));}catch{throw Error("INVALID_SYNC_RESPONSE");}
   if(!response.ok){
    if(response.status===426&&body?.code==="UPDATE_REQUIRED")throw Error("UPDATE_REQUIRED");
    if(response.status===404&&body?.code==="VAULT_NOT_FOUND")throw Error("VAULT_NOT_FOUND");
    const allowed=new Set(["E2EE_NOT_ACTIVE","OBJECT_CONFLICT","SYNC_CHECKPOINT_CONFLICT","DEVICE_FORBIDDEN","NOT_FOUND","SNAPSHOT_LIMIT","UNAUTHORIZED","USER_REQUIRED","PAIRING_NOT_FOUND","PAIRING_CONFLICT","INVALID_PAIRING","PAIRING_UNAVAILABLE"]);
    throw Error(allowed.has(body?.code)?body.code:"SYNC_UNAVAILABLE");
   }
   return body;
  }catch(error){
   const allowed=new Set(["AUTH_REQUIRED","ACCOUNT_DELETED","INVALID_SYNC_RESPONSE","SYNC_RESPONSE_TOO_LARGE","E2EE_NOT_ACTIVE","OBJECT_CONFLICT","SYNC_CHECKPOINT_CONFLICT","DEVICE_FORBIDDEN","NOT_FOUND","SNAPSHOT_LIMIT","UNAUTHORIZED","USER_REQUIRED","SYNC_UNAVAILABLE","PAIRING_NOT_FOUND","PAIRING_CONFLICT","INVALID_PAIRING","PAIRING_UNAVAILABLE"]);
   throw Error(controller.signal.aborted?"SYNC_CANCELLED":allowed.has(error.message)||["VAULT_NOT_FOUND","UPDATE_REQUIRED"].includes(error.message)?error.message:"SYNC_UNAVAILABLE");
  }finally{clearTimeout(timer);signal?.removeEventListener("abort",abort);}
 }
 // Encrypted photo blobs (#114, v3-api.md "Encrypted photo blobs"): opaque bytes with the
 // device-signed proof (a read-proof record) in X-Thread-Request. Bodies are never logged or
 // parsed here; the caller authenticates every blob with its own key. `onProgress(sent, total)`
 // follows an upload as the body is handed to the network.
 const BLOB_CODES=new Set(["BLOB_NOT_FOUND","BLOB_CONFLICT","BLOB_TOO_LARGE","STORAGE_QUOTA_EXCEEDED","MEMBERSHIP_CONFLICT","INVALID_SIGNED_RECORD",
  "DEVICE_FORBIDDEN","E2EE_NOT_ACTIVE","OCTET_STREAM_REQUIRED","BLOB_UNAVAILABLE","UNAUTHORIZED","USER_REQUIRED","UPDATE_REQUIRED","VAULT_NOT_FOUND"]);
 const BLOB_MAX=8*1024*1024,CHUNK=64*1024;
 // The server's clock from the Date of the last blob answer (the photo sweep checks this PC's
 // clock against it before deleting anything by age).
 let serverClock=null;
 async function blobRequest(method,path,record,{body,signal,onProgress,expect="json"}={}){
  const proof=p.encode(record).toString("base64");
  if(proof.length>4096)throw Error("INVALID_SIGNED_RECORD");
  if(body&&(!(body instanceof Uint8Array)||body.length<1||body.length>BLOB_MAX))throw Error("BLOB_TOO_LARGE");
  const controller=new AbortController(),abort=()=>controller.abort();
  if(signal?.aborted)throw Error("SYNC_CANCELLED");
  signal?.addEventListener("abort",abort,{once:true});
  // A body gets more time than a JSON call, at least 32 KiB/s (the server checks the proof
  // before it reads the body, so a slow upload does not outlive its proof).
  const timer=setTimeout(abort,body||expect==="bytes"?Math.max(timeout,120000,Math.ceil((body?.length||0)/32768)*1000):timeout);
  const payload=()=>{
   if(!body||!onProgress)return body?Buffer.from(body):undefined;
   let sent=0;
   return new ReadableStream({pull(stream){
    if(sent>=body.length){stream.close();return;}
    const chunk=body.subarray(sent,sent+CHUNK);sent+=chunk.length;stream.enqueue(chunk);
    try{onProgress(sent,body.length);}catch{}
   }});
  };
  try{
   let credentials=await token();
   if(typeof credentials!=="string"||!credentials)throw Error("AUTH_REQUIRED");
   let response;
   for(let attempt=0;attempt<2;attempt++){
    const headers={Authorization:"Bearer "+credentials,"X-Thread-Request":proof,...(body?{"Content-Type":"application/octet-stream","Content-Length":String(body.length)}:{})};
    const data=payload();
    response=await send(new URL(path,base).href,{method,headers,body:data,signal:controller.signal,redirect:"error",...(data&&!Buffer.isBuffer(data)?{duplex:"half"}:{})});
    if(response.status!==401)break;
    await response.body?.cancel?.();
    if(attempt||typeof renewToken!=="function")throw Error("UNAUTHORIZED");
    credentials=await renewToken(credentials);
    if(typeof credentials!=="string"||!credentials)throw Error("UNAUTHORIZED");
   }
   const date=Date.parse(response.headers?.get?.("date")||"");
   if(Number.isFinite(date))serverClock={date,at:Date.now()};
   if(response.status===204){await response.body?.cancel?.();return null;}
   const reader=response.body?.getReader();if(!reader)throw Error("INVALID_SYNC_RESPONSE");
   const limit=response.ok&&expect==="bytes"?BLOB_MAX:p.MAX_BYTES,chunks=[];let length=0;
   for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>limit){await reader.cancel();throw Error("SYNC_RESPONSE_TOO_LARGE");}chunks.push(Buffer.from(value));}
   const raw=Buffer.concat(chunks);
   if(!response.ok){
    let code=null;try{code=JSON.parse(raw.toString("utf8"))?.code;}catch{}
    if(response.status===507)throw Error("STORAGE_QUOTA_EXCEEDED");
    throw Error(BLOB_CODES.has(code)?code:response.status>=500?"BLOB_UNAVAILABLE":"SYNC_UNAVAILABLE");
   }
   if(expect==="bytes")return raw;
   try{return JSON.parse(raw.toString("utf8"));}catch{throw Error("INVALID_SYNC_RESPONSE");}
  }catch(error){
   if(controller.signal.aborted)throw Error(signal?.aborted?"SYNC_CANCELLED":"SYNC_UNAVAILABLE");
   throw Error(BLOB_CODES.has(error.message)||["AUTH_REQUIRED","ACCOUNT_DELETED","INVALID_SYNC_RESPONSE","SYNC_RESPONSE_TOO_LARGE","SYNC_UNAVAILABLE"].includes(error.message)?error.message:"SYNC_UNAVAILABLE");
  }finally{clearTimeout(timer);signal?.removeEventListener("abort",abort);}
 }
 const blobPath=id=>{if(typeof id!=="string"||!/^[0-9a-f]{32}$/.test(id))throw Error("INVALID_SIGNED_RECORD");return "/v3/blobs/"+id;};
 return {membership:(after=0,signal)=>request("/v3/vault?after="+encodeURIComponent(after),null,signal),
  blobPut:(id,record,bytes,{signal,onProgress}={})=>blobRequest("PUT",blobPath(id),record,{body:bytes,signal,onProgress}),
  blobGet:(id,record,signal)=>blobRequest("GET",blobPath(id),record,{signal,expect:"bytes"}),
  blobDelete:(id,record,signal)=>blobRequest("DELETE",blobPath(id),record,{signal}),
  blobList:(after,record,signal)=>blobRequest("GET","/v3/blobs"+(after?"?after="+encodeURIComponent(after):""),record,{signal}),
  blobUsage:(record,signal)=>blobRequest("GET","/v3/blobs/usage",record,{signal}),
  serverTime:()=>serverClock?serverClock.date+(Date.now()-serverClock.at):null,
  accountStatus:signal=>request("/v3/vault/status",null,signal),
  // Device-connection relay (v3-relay-pairing.md). Values are verified by the devices.
  pairingSession:signal=>request("/v3/pairing/session",null,signal),
  pairingCreate:(record,signal)=>request("/v3/pairing/session",record,signal),
  pairingRequest:(record,signal)=>request("/v3/pairing/session/request",record,signal),
  pairingReveal:(record,signal)=>request("/v3/pairing/session/reveal",record,signal),
  pairingTransfer:(record,signal)=>request("/v3/pairing/session/transfer",record,signal),
  pairingCancel:(record,signal)=>request("/v3/pairing/session/cancel",record,signal),
  push:(record,signal)=>request("/v3/sync/push",record,signal),
  envelope:(record,signal)=>request("/v3/sync/envelope",record,signal),
  transition:(record,signal)=>request("/v3/vault/transition",record,signal),
  createVault:(record,signal)=>request("/v3/vault",record,signal),
  activateEmpty:(record,signal)=>request("/v3/vault/activate-empty",record,signal),
  approve:(record,signal)=>request("/v3/vault/membership",record,signal),
  pull:(record,signal)=>request("/v3/sync/pull",record,signal),
  snapshot:(record,signal)=>request("/v3/sync/snapshot",record,signal),
  snapshotPage:(record,signal)=>request("/v3/sync/snapshot/page",record,signal),
  digest:(record,signal)=>request("/v3/sync/digest",record,signal)};
}
module.exports={createTransport};
