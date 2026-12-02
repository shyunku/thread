const test=require("node:test"),assert=require("node:assert/strict");
const blob=require("../public/electron/e2ee/photoBlob");
// Encrypted photo blobs (#114): synthetic bytes and keys only.
const image=Buffer.from("SYNTHETIC_PHOTO_BYTES_".repeat(200));
const id=()=>blob.newBlobId();

test("a blob round-trips under its key, id and kind; every blob gets a fresh nonce",async()=>{
 const key=blob.newPhotoKey(),blobId=id();
 assert.match(key,/^[A-Za-z0-9_-]{43}$/);assert.equal(blob.photoKey(key).length,32);
 const a=await blob.encryptPhotoBlob({key,blobId,kind:"full",plaintext:image});
 const b=await blob.encryptPhotoBlob({key,blobId,kind:"full",plaintext:image});
 assert.equal(a[0],1);assert.equal(a[1],blob.KINDS.full);
 assert.equal(a.length,image.length+2+24+16);
 assert.notDeepEqual(a.subarray(2,26),b.subarray(2,26));
 assert.equal(a.includes(Buffer.from("SYNTHETIC_PHOTO")),false);
 assert.deepEqual(await blob.decryptPhotoBlob({key,blobId,kind:"full",bytes:a}),image);
 const preview=await blob.encryptPhotoBlob({key,blobId:id(),kind:"preview",plaintext:image.subarray(0,500)});
 assert.equal(preview[1],blob.KINDS.preview);
});

test("tampering, another id, the other kind or another key never open",async()=>{
 const key=blob.newPhotoKey(),blobId=id(),bytes=await blob.encryptPhotoBlob({key,blobId,kind:"full",plaintext:image});
 for(const at of [5,40,bytes.length-1]){
  const changed=Buffer.from(bytes);changed[at]^=1;
  await assert.rejects(blob.decryptPhotoBlob({key,blobId,kind:"full",bytes:changed}),/PHOTO_BLOB_AUTH/);
 }
 await assert.rejects(blob.decryptPhotoBlob({key,blobId:id(),kind:"full",bytes}),/PHOTO_BLOB_AUTH/);
 // The kind byte says full: as a preview it is refused, and relabelled it fails authentication.
 await assert.rejects(blob.decryptPhotoBlob({key,blobId,kind:"preview",bytes}),/PHOTO_BLOB_AUTH/);
 const relabelled=Buffer.from(bytes);relabelled[1]=blob.KINDS.preview;
 await assert.rejects(blob.decryptPhotoBlob({key,blobId,kind:"preview",bytes:relabelled}),/PHOTO_BLOB_AUTH/);
 await assert.rejects(blob.decryptPhotoBlob({key:blob.newPhotoKey(),blobId,kind:"full",bytes}),/PHOTO_BLOB_AUTH/);
 const version=Buffer.from(bytes);version[0]=2;
 await assert.rejects(blob.decryptPhotoBlob({key,blobId,kind:"full",bytes:version}),/PHOTO_BLOB_VERSION/);
 await assert.rejects(blob.decryptPhotoBlob({key,blobId,kind:"full",bytes:bytes.subarray(0,30)}),/PHOTO_BLOB_INVALID/);
});

test("limits: ids, keys, kinds and sizes are checked before anything is sealed",async()=>{
 const key=blob.newPhotoKey();
 await assert.rejects(blob.encryptPhotoBlob({key,blobId:"A".repeat(32),kind:"full",plaintext:image}),/PHOTO_BLOB_INVALID/);
 await assert.rejects(blob.encryptPhotoBlob({key,blobId:id(),kind:"thumb",plaintext:image}),/PHOTO_BLOB_INVALID/);
 await assert.rejects(blob.encryptPhotoBlob({key:"short",blobId:id(),kind:"full",plaintext:image}),/PHOTO_KEY_INVALID/);
 await assert.rejects(blob.encryptPhotoBlob({key,blobId:id(),kind:"preview",plaintext:Buffer.alloc(blob.MAX_PREVIEW+1)}),/PHOTO_TOO_LARGE/);
 await assert.rejects(blob.encryptPhotoBlob({key,blobId:id(),kind:"full",plaintext:Buffer.alloc(0)}),/PHOTO_TOO_LARGE/);
 // The largest full image still fits the server's 8 MiB.
 const largest=await blob.encryptPhotoBlob({key,blobId:id(),kind:"full",plaintext:Buffer.alloc(blob.MAX_FULL,1)});
 assert.equal(largest.length,8*1024*1024);
 assert.throws(()=>blob.photoKey("A".repeat(42)+"B"),/PHOTO_KEY_INVALID/);
 assert.equal(blob.blobDigest(Buffer.from("abc")).toString("hex"),"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
