// Canonical CBOR for the values protocol.js lets through (null, booleans, safe integers, strings,
// Buffers, arrays, plain objects), the same bytes as the cbor package's encoder with canonical:true.
// That one builds two streams for every call and keeps them until the event loop turns, so deleting a
// category with thousands of tasks took seconds and gigabytes in one turn (#117.5).
// Tested against the package in tests/canonicalCbor.test.cjs.
const KEEP=1024*1024;
let out=Buffer.allocUnsafeSlow(64*1024),at=0;
function room(size){
 if(at+size<=out.length)return;
 const next=Buffer.allocUnsafeSlow(Math.max(out.length*2,at+size));
 out.copy(next,0,0,at);out.fill(0,0,at);out=next;
}
function head(major,n){
 room(9);const type=major<<5;
 if(n<24)out[at++]=type|n;
 else if(n<0x100){out[at++]=type|24;out[at++]=n;}
 else if(n<0x10000){out[at++]=type|25;at=out.writeUInt16BE(n,at);}
 else if(n<0x100000000){out[at++]=type|26;at=out.writeUInt32BE(n,at);}
 else{out[at++]=type|27;at=out.writeBigUInt64BE(BigInt(n),at);}
}
function text(value){const size=Buffer.byteLength(value,"utf8");head(3,size);room(size);at+=out.write(value,at,size,"utf8");}
// Map keys go by their encoded bytes: the shorter first, then byte by byte.
function byKey(a,b){
 const size=Buffer.byteLength(a,"utf8")-Buffer.byteLength(b,"utf8");
 return size||Buffer.compare(Buffer.from(a,"utf8"),Buffer.from(b,"utf8"));
}
function write(value){
 if(value===null){room(1);out[at++]=0xf6;}
 else if(value===true||value===false){room(1);out[at++]=value?0xf5:0xf4;}
 else if(typeof value==="string")text(value);
 else if(typeof value==="number"&&Number.isSafeInteger(value)){
  if(Object.is(value,-0)){room(3);out[at++]=0xf9;out[at++]=0x80;out[at++]=0;}
  else if(value<0)head(1,-value-1);else head(0,value);
 }
 else if(Buffer.isBuffer(value)){head(2,value.length);room(value.length);at+=value.copy(out,at);}
 else if(Array.isArray(value)){head(4,value.length);for(const item of value)write(item);}
 else if(value&&Object.getPrototypeOf(value)===Object.prototype){
  const keys=Object.keys(value);if(keys.length>1)keys.sort(byKey);
  head(5,keys.length);for(const key of keys){text(key);write(value[key]);}
 }
 else throw Error("ENCODING_TYPE");
}
function encode(value){
 at=0;
 try{write(value);return Buffer.from(out.subarray(0,at));}
 // What was encoded is plaintext: nothing of it stays in the buffer.
 finally{if(out.length>KEEP)out=Buffer.allocUnsafeSlow(64*1024);else out.fill(0,0,at);at=0;}
}
module.exports={encode};
