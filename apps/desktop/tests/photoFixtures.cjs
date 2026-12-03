// Shared synthetic fixtures for the photo tests (#114): a local vault with the application
// adapter, this PC's photo store, and an in-memory blob server with the v3 answers.
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {EncryptedStore}=require("../public/electron/e2ee/localStore"),{EncryptedReplica}=require("../public/electron/e2ee/replica");
const {ApplicationAdapter}=require("../public/electron/e2ee/applicationAdapter");
const {PhotoStore}=require("../public/electron/e2ee/photoStore");
const blob=require("../public/electron/e2ee/photoBlob");
function fakeServer({quota=1024*1024*1024}={}){
 const blobs=new Map(),failures=[],calls=[];
 const server={blobs,failures,calls,quota,write:true,
  client:{
   async put(id,bytes,onProgress){
    calls.push(["put",id]);
    const fail=failures.shift();if(fail)throw Error(fail);
    onProgress?.(bytes.length,bytes.length);
    const prior=blobs.get(id);
    if(prior){if(prior.equals(bytes))return {status:200};throw Error("BLOB_CONFLICT");}
    if([...blobs.values()].reduce((s,b)=>s+b.length,0)+bytes.length>server.quota)throw Error("STORAGE_QUOTA_EXCEEDED");
    blobs.set(id,Buffer.from(bytes));return {status:201};
   },
   async get(id){calls.push(["get",id]);if(!blobs.has(id))throw Error("BLOB_NOT_FOUND");return Buffer.from(blobs.get(id));},
   async del(id){calls.push(["del",id]);blobs.delete(id);return null;},
   async listAll(){calls.push(["list"]);return new Map([...blobs].map(([id,b])=>[id,{size:b.length,createdAt:0}]));},
   async usage(){return {used:[...blobs.values()].reduce((s,b)=>s+b.length,0),limit:server.quota,count:blobs.size};},
   canWrite:()=>server.write,
   // The server's clock (photoFixture sets it to the fixture's clock).
   serverTime:()=>server.clock?server.clock():Date.now(),
  }};
 return server;
}
function photoFixture(t,{now=Date.parse("2026-12-02T03:00:00Z")}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-photo-"));
 const db=new EncryptedStore({filename:path.join(dir,"vault.db"),key:Buffer.alloc(32,5),scope:{environment:"development",accountId:"fixture",vaultId:"vault"},create:true});
 t.after(()=>{try{db.close();}catch{}try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
 let clock=now;
 const app=new ApplicationAdapter(new EncryptedReplica(db,{vaultId:"vault",epoch:"1",deviceId:"owner"}),{now:()=>clock});
 const store=new PhotoStore({directory:path.join(dir,"photos"),use:operation=>operation(db)});
 const server=fakeServer();server.clock=()=>clock;
 return {dir,db,app,store,server,client:server.client,now:()=>clock,tick:ms=>{clock+=ms;},set:ms=>{clock=ms;},
  mutate:async(topic,args)=>app.mutate(topic,args),lists:()=>app.lists(),task:tid=>app.lists().tasks.find(t=>t.tid===tid)};
}
const image=n=>Buffer.from("SYNTHETIC_FULL_IMAGE_"+n+"_".repeat(1500));
const previewImage=n=>Buffer.from("SYNTHETIC_PREVIEW_"+n);
// A photo as a row lists it, with both blobs sealed; on the server and/or in this PC's cache.
async function sealedPhoto(f,n,{server=true,cache=true,addedAt=1700000000000+n,name="사진 "+n+".jpg"}={}){
 const key=blob.newPhotoKey(),entry={id:blob.newBlobId(),full:blob.newBlobId(),preview:blob.newBlobId(),key,mime:"image/jpeg",
  width:2000,height:1500,size:image(n).length,name,added_at:addedAt};
 const full=await blob.encryptPhotoBlob({key,blobId:entry.full,kind:"full",plaintext:image(n)});
 const preview=await blob.encryptPhotoBlob({key,blobId:entry.preview,kind:"preview",plaintext:previewImage(n)});
 if(server){f.server.blobs.set(entry.full,full);f.server.blobs.set(entry.preview,preview);}
 if(cache){f.store.writeBlob(entry.full,full);f.store.writeBlob(entry.preview,preview);}
 return entry;
}
const DAY=86400000;
// Prepared images as the renderer sends them (src/utils/photoImage.js): only the headers matter
// to main, which never decodes image data.
function png(width,height,fill=0){
 const ihdr=Buffer.alloc(25);ihdr.writeUInt32BE(13,0);ihdr.write("IHDR",4,"latin1");ihdr.writeUInt32BE(width,8);ihdr.writeUInt32BE(height,12);
 return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),ihdr,Buffer.alloc(200,fill)]);
}
function jpeg(width,height,fill=0){
 const app0=Buffer.from([0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01,0x01,0x00,0x00,0x01,0x00,0x01,0x00,0x00]);
 const sof=Buffer.from([0xff,0xc0,0x00,0x11,0x08,height>>8,height&255,width>>8,width&255,0x03,1,0x22,0,2,0x11,1,3,0x11,1]);
 return Buffer.concat([Buffer.from([0xff,0xd8]),app0,sof,Buffer.alloc(300,fill),Buffer.from([0xff,0xd9])]);
}
const prepared=(n=1,{name="IMG_"+n+".HEIC",width=2560,height=1920,mime="image/png"}={})=>({name,
 full:{bytes:new Uint8Array(mime==="image/png"?png(width,height,n):jpeg(width,height,n)),mime,width,height},
 preview:{bytes:new Uint8Array(jpeg(320,240,n)),mime:"image/jpeg",width:320,height:240}});
module.exports={fakeServer,photoFixture,sealedPhoto,image,previewImage,DAY,png,jpeg,prepared};
