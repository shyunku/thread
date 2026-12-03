const {test}=require("node:test"),assert=require("node:assert/strict"),http=require("node:http"),{createHash}=require("node:crypto");
const p=require("../public/electron/e2ee/protocol");
const {createTransport}=require("../public/electron/e2ee/transport");
const {createBlobClient}=require("../public/electron/e2ee/photoClient");

// Device-signed blob requests (#114) against a local fake of the v3 blob routes that checks
// every proof the way the server does (signature, operation, parameters bound to the path and
// body). Synthetic device keys and bytes only.
async function fixture(t,{membershipConflicts=0,failStatus=null,quota=1024*1024*1024}={}){
 const device=await p.createDevice(),deviceId="device-1";
 const state={vaultId:"vault",revision:1,keyGeneration:1,devices:new Map([[deviceId,{role:"write",signingKey:device.signing.publicKey}]])};
 const blobs=new Map(),seen=[];let conflicts=membershipConflicts,failing=failStatus;
 const server=http.createServer(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  const body=Buffer.concat(chunks),url=new URL(req.url,"http://x");
  const reply=(status,value)=>{res.writeHead(status,{"Content-Type":"application/json"});res.end(value==null?undefined:JSON.stringify(value));};
  seen.push({method:req.method,path:url.pathname,headers:req.headers,length:body.length});
  try{
   assert.equal(req.headers.authorization,"Bearer token-1");
   const header=req.headers["x-thread-request"];
   assert.ok(header&&header.length<=4096);
   const raw=Buffer.from(header,"base64");assert.equal(raw.toString("base64"),header);
   const record=p.decode(raw);await p.verify(device.signing.publicKey,"request",record.body,record.signature);
   const b=record.body,params=b.parameters;
   assert.equal(b.vaultId,"vault");assert.equal(b.deviceId,deviceId);assert.equal(b.expiresAt>Date.now(),true);
   if(conflicts>0){conflicts--;return reply(409,{code:"MEMBERSHIP_CONFLICT"});}
   if(failing){const status=failing;failing=null;return reply(status,{code:status===500?"BLOB_UNAVAILABLE":"X"});}
   const id=url.pathname.split("/")[3];
   if(req.method==="PUT"){
    assert.equal(b.operation,"blob-put");assert.equal(params.blobId,id);assert.equal(params.size,body.length);
    assert.equal(req.headers["content-type"],"application/octet-stream");assert.equal(Number(req.headers["content-length"]),body.length);
    assert.deepEqual(params.sha256,createHash("sha256").update(body).digest());
    const prior=blobs.get(id);
    if(prior){if(prior.equals(body))return reply(200,{id,size:body.length,createdAt:1});return reply(409,{code:"BLOB_CONFLICT"});}
    if([...blobs.values()].reduce((s,v)=>s+v.length,0)+body.length>quota)return reply(507,{code:"STORAGE_QUOTA_EXCEEDED"});
    blobs.set(id,body);return reply(201,{id,size:body.length,createdAt:1});
   }
   if(req.method==="DELETE"){assert.equal(b.operation,"blob-delete");assert.equal(params.blobId,id);blobs.delete(id);res.writeHead(204);return res.end();}
   if(url.pathname==="/v3/blobs/usage"){assert.equal(b.operation,"blob-usage");return reply(200,{used:[...blobs.values()].reduce((s,v)=>s+v.length,0),limit:quota,count:blobs.size});}
   if(url.pathname==="/v3/blobs"){
    assert.equal(b.operation,"blob-list");assert.equal(params.after,url.searchParams.get("after")||"");
    const ids=[...blobs.keys()].sort().filter(x=>x>params.after),page=ids.slice(0,2);
    return reply(200,{blobs:page.map(x=>({id:x,size:blobs.get(x).length,createdAt:1})),next:page.at(-1)||params.after,more:ids.length>2});
   }
   assert.equal(b.operation,"blob-get");assert.equal(params.blobId,id);
   if(!blobs.has(id))return reply(404,{code:"BLOB_NOT_FOUND"});
   res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":blobs.get(id).length});res.end(blobs.get(id));
  }catch(error){reply(400,{code:"INVALID_SIGNED_RECORD",detail:error.message});}
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
 t.after(()=>new Promise(resolve=>{server.closeAllConnections?.();server.close(resolve);}));
 const endpoint="http://127.0.0.1:"+server.address().port;
 const transport=createTransport({endpoint,token:async()=>"token-1",fetch:globalThis.fetch});
 let resyncs=0;
 const engine={ready(){},history:{current:state},epoch:"epoch-1",deviceId,device};
 const client=createBlobClient({engine:()=>engine,transport,resync:async()=>{resyncs++;},signal:new AbortController().signal});
 return {client,blobs,seen,server,resyncs:()=>resyncs,endpoint};
}
const hex=n=>n.toString(16).padStart(32,"0");

test("PUT stores once and answers the same bytes again (idempotent); other bytes are BLOB_CONFLICT",async t=>{
 const f=await fixture(t),bytes=Buffer.alloc(300000,7),progress=[];
 await f.client.put(hex(1),bytes,(sent,total)=>progress.push([sent,total]));
 assert.deepEqual(f.blobs.get(hex(1)),bytes);
 assert.deepEqual(progress.at(-1),[bytes.length,bytes.length]);
 assert.equal(progress.length>1,true);
 await f.client.put(hex(1),bytes);
 await assert.rejects(f.client.put(hex(1),Buffer.alloc(10,1)),/BLOB_CONFLICT/);
 assert.deepEqual(await f.client.get(hex(1)),bytes);
 await assert.rejects(f.client.get(hex(2)),/BLOB_NOT_FOUND/);
 assert.equal(await f.client.del(hex(1)),null);assert.equal(f.blobs.has(hex(1)),false);
 // Proofs never carry the body; it is sent once per attempt.
 for(const call of f.seen)assert.equal(call.headers["x-thread-request"].includes(bytes.toString("base64").slice(0,40)),false);
});

test("list pages through every blob; usage answers used, limit and count",async t=>{
 const f=await fixture(t);
 for(let i=1;i<=5;i++)await f.client.put(hex(i),Buffer.alloc(i,i));
 const all=await f.client.listAll();
 assert.deepEqual([...all.keys()],[1,2,3,4,5].map(hex));
 assert.equal(all.get(hex(3)).size,3);
 assert.deepEqual(await f.client.usage(),{used:15,limit:1024*1024*1024,count:5});
 // The server's clock comes from the answers' Date header (the sweep's clock check).
 assert.equal(Math.abs(f.client.serverTime()-Date.now())<5000,true);
 assert.equal(f.seen.filter(s=>s.path==="/v3/blobs").length,3);
});

test("507 is STORAGE_QUOTA_EXCEEDED; 5xx is BLOB_UNAVAILABLE; MEMBERSHIP_CONFLICT refreshes and signs again once",async t=>{
 const small=await fixture(t,{quota:10});
 await assert.rejects(small.client.put(hex(1),Buffer.alloc(11)),/STORAGE_QUOTA_EXCEEDED/);
 const broken=await fixture(t,{failStatus:500});
 await assert.rejects(broken.client.put(hex(1),Buffer.alloc(5)),/BLOB_UNAVAILABLE/);
 await broken.client.put(hex(1),Buffer.alloc(5));
 const stale=await fixture(t,{membershipConflicts:1});
 await stale.client.put(hex(1),Buffer.alloc(5));
 assert.equal(stale.resyncs(),1);
 const stuck=await fixture(t,{membershipConflicts:5});
 await assert.rejects(stuck.client.put(hex(1),Buffer.alloc(5)),/MEMBERSHIP_CONFLICT/);
 assert.equal(stuck.resyncs(),1);
});

test("an unreachable server is SYNC_UNAVAILABLE (retry later); bad ids never reach the network",async t=>{
 const f=await fixture(t);
 await new Promise(resolve=>{f.server.closeAllConnections?.();f.server.close(resolve);});
 await assert.rejects(f.client.put(hex(1),Buffer.alloc(5)),/SYNC_UNAVAILABLE/);
 const g=await fixture(t);
 await assert.rejects(g.client.get("../../etc"),/INVALID_SYNC_READ|INVALID_SIGNED_RECORD/);
 assert.equal(g.seen.length,0);
 await assert.rejects(g.client.put(hex(1),Buffer.alloc(8*1024*1024+1)),/INVALID_SYNC_READ|BLOB_TOO_LARGE/);
});
