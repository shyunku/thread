// Device-signed blob requests for one open vault (#114). Each call signs a fresh read proof with
// the sync session's device key and current membership (operation blob-put / blob-get /
// blob-delete / blob-list / blob-usage) and sends it through the transport's binary path.
// MEMBERSHIP_CONFLICT means the proof's membership is not current: refresh (a sync) and sign
// again, once. Nothing here logs; bodies stay opaque.
const {createReadRequest}=require("./readProtocol");
const blob=require("./photoBlob");
// engine() -> the open session's EncryptedSynchronizer (throws when there is none);
// transport: createTransport(...) with the blob methods; resync() refreshes membership.
function createBlobClient({engine,transport,resync,signal}){
 const sign=async(operation,parameters)=>{
  const e=engine();e.ready();
  const record=await createReadRequest({state:e.history.current,epoch:e.epoch,deviceId:e.deviceId,device:e.device,operation,parameters});
  e.ready();return record;
 };
 const call=async(operation,parameters,send)=>{
  for(let attempt=0;;attempt++){
   try{return await send(await sign(operation,parameters));}
   catch(error){
    if(error.message!=="MEMBERSHIP_CONFLICT"||attempt)throw error;
    await resync();
   }
  }
 };
 const client={
  canWrite(){const e=engine();return e.history.current.devices.get(e.deviceId)?.role==="write";},
  // The server's time from the last answer's Date header (null before one).
  serverTime:()=>transport.serverTime?.()??null,
  put:(id,bytes,onProgress)=>call("blob-put",{blobId:id,size:bytes.length,sha256:blob.blobDigest(bytes)},
   record=>transport.blobPut(id,record,bytes,{signal,onProgress})),
  get:id=>call("blob-get",{blobId:id},record=>transport.blobGet(id,record,signal)),
  del:id=>call("blob-delete",{blobId:id},record=>transport.blobDelete(id,record,signal)),
  list:(after="")=>call("blob-list",{after},record=>transport.blobList(after,record,signal)),
  usage:()=>call("blob-usage",{},record=>transport.blobUsage(record,signal)),
  // Every stored blob: id -> {size, createdAt}.
  async listAll(){
   const all=new Map();let after="";
   for(let page=0;page<10000;page++){
    const result=await client.list(after);
    if(!result||!Array.isArray(result.blobs)||typeof result.more!=="boolean")throw Error("INVALID_SYNC_RESPONSE");
    for(const item of result.blobs)if(blob.isBlobId(item?.id))all.set(item.id,{size:item.size,createdAt:item.createdAt});
    if(!result.more)return all;
    if(!blob.isBlobId(result.next)||result.next<=after)throw Error("INVALID_SYNC_RESPONSE");
    after=result.next;
   }
   throw Error("SYNC_PAGE_LIMIT");
  },
 };
 return client;
}
module.exports={createBlobClient};
