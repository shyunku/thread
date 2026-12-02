// Encrypted photo blobs (#114). Every photo has its own random 32-byte key (kept in the task row,
// model/photos.js); its full image and its preview are separate blobs, each sealed with
// XChaCha20-Poly1305 under that key with a fresh random nonce. The associated data binds the
// format version, the blob id and the kind, so a blob cannot be served under another id or as
// the other kind of the same photo.
//
// Byte format, version 1:
//   [0]      0x01 version
//   [1]      kind: 0x01 full, 0x02 preview
//   [2..25]  24-byte nonce
//   [26..]   ciphertext with the 16-byte tag
// AAD: canonical CBOR ["thread-e2ee-v1", "photo-blob", 1, blobId, kind name]
// The server stores at most 8 MiB per blob, so a full image is at most MAX_FULL plaintext bytes.
const {Buffer}=require("buffer");
const {sodium,randomBytes,createHash}=require("./platform"),p=require("./protocol");
const VERSION=1,KINDS={full:1,preview:2},HEADER=2,NONCE=24,TAG=16,BLOB_MAX=8*1024*1024;
const MAX_FULL=BLOB_MAX-HEADER-NONCE-TAG,MAX_PREVIEW=512*1024;
const HEX=/^[0-9a-f]{32}$/;
function check(value,code="PHOTO_BLOB_INVALID"){if(!value)throw Error(code);}
function kindOf(kind){check(Object.hasOwn(KINDS,kind));return kind;}
function aad(blobId,kind){return p.encode([p.SUITE,"photo-blob",VERSION,blobId,kind]);}
const isBlobId=value=>typeof value==="string"&&HEX.test(value);
function newBlobId(){return randomBytes(16).toString("hex");}
// The key as the row keeps it: base64url without padding (43 characters).
function newPhotoKey(){const key=randomBytes(32);try{return toBase64Url(key);}finally{key.fill(0);}}
function toBase64Url(bytes){return Buffer.from(bytes).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function photoKey(text){
 check(typeof text==="string"&&/^[A-Za-z0-9_-]{43}$/.test(text),"PHOTO_KEY_INVALID");
 const key=Buffer.from(text.replace(/-/g,"+").replace(/_/g,"/")+"=","base64");
 check(key.length===32&&toBase64Url(key)===text,"PHOTO_KEY_INVALID");
 return key;
}
const maxPlain=kind=>kind==="full"?MAX_FULL:MAX_PREVIEW;
async function encryptPhotoBlob({key,blobId,kind,plaintext}){
 await sodium.ready;kindOf(kind);check(isBlobId(blobId));
 check((Buffer.isBuffer(plaintext)||plaintext instanceof Uint8Array)&&plaintext.length>0&&plaintext.length<=maxPlain(kind),"PHOTO_TOO_LARGE");
 const secret=typeof key==="string"?photoKey(key):key;check(Buffer.isBuffer(secret)&&secret.length===32,"PHOTO_KEY_INVALID");
 const nonce=randomBytes(NONCE);
 try{
  const sealed=Buffer.from(sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext,aad(blobId,kind),null,nonce,secret));
  return Buffer.concat([Buffer.from([VERSION,KINDS[kind]]),nonce,sealed]);
 }finally{if(secret!==key)secret.fill(0);}
}
// Throws PHOTO_BLOB_INVALID for a malformed blob and PHOTO_BLOB_AUTH when it does not open with
// this key, id and kind (tampered, swapped, or another photo's).
async function decryptPhotoBlob({key,blobId,kind,bytes}){
 await sodium.ready;kindOf(kind);check(isBlobId(blobId));
 check((Buffer.isBuffer(bytes)||bytes instanceof Uint8Array)&&bytes.length>=HEADER+NONCE+TAG+1&&bytes.length<=BLOB_MAX);
 const data=Buffer.from(bytes);
 check(data[0]===VERSION,"PHOTO_BLOB_VERSION");check(data[1]===KINDS[kind],"PHOTO_BLOB_AUTH");
 const secret=typeof key==="string"?photoKey(key):key;check(Buffer.isBuffer(secret)&&secret.length===32,"PHOTO_KEY_INVALID");
 try{
  let plain;
  try{plain=sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,data.subarray(HEADER+NONCE),aad(blobId,kind),data.subarray(HEADER,HEADER+NONCE),secret);}
  catch{throw Error("PHOTO_BLOB_AUTH");}
  check(plain&&plain.length<=maxPlain(kind),"PHOTO_BLOB_AUTH");
  return Buffer.from(plain);
 }finally{if(secret!==key)secret.fill(0);}
}
// SHA-256 of the exact upload body: the blob-put proof signs it with the size.
function blobDigest(bytes){return Buffer.from(createHash("sha256").update(bytes).digest());}
module.exports={VERSION,KINDS,MAX_FULL,MAX_PREVIEW,BLOB_MAX,isBlobId,newBlobId,newPhotoKey,photoKey,encryptPhotoBlob,decryptPhotoBlob,blobDigest};
