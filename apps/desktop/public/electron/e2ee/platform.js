// Node implementation of the shared E2EE platform (packages/e2ee/src/platform.js).
// Desktop behaviour must stay byte-identical: the same canonical CBOR and Node crypto.
const sodium=require("libsodium-wrappers"),cbor=require("cbor"),{encode}=require("./canonicalCbor");
const {hkdfSync,createHash,randomBytes}=require("node:crypto");
const shared=require("@thread/e2ee/src/platform");
if(!shared.installed())shared.install({
 sodium,
 cbor:{
  encode,
  decode:bytes=>cbor.decodeFirstSync(bytes,{preventDuplicateKeys:true,max_depth:24}),
 },
 hkdf:(secret,salt,info,length)=>hkdfSync("sha256",secret,salt,info,length),
 createHash,
 randomBytes,
});
module.exports=shared;
