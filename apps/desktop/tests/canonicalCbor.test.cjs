const {test}=require("node:test"),assert=require("node:assert/strict"),cbor=require("cbor");
const {encode}=require("../public/electron/e2ee/canonicalCbor");
// The encoder the released versions use. Records are signed and compared by these bytes.
const library=value=>cbor.encodeOne(value,{canonical:true,highWaterMark:8*1024*1024});
const same=value=>assert.ok(encode(value).equals(library(value)),JSON.stringify(value)?.slice(0,200));

test("the same bytes as the cbor package at every size boundary",()=>{
 for(const n of [0,1,23,24,25,255,256,65535,65536,4294967295,4294967296,Number.MAX_SAFE_INTEGER])for(const value of [n,-n,-n-1])if(Number.isSafeInteger(value))same(value);
 for(const value of [null,true,false,"",{},[],Buffer.alloc(0),-0,[-0,0]])same(value);
 for(const size of [22,23,24,25,255,256,257,65535,65536,70000]){
  same("x".repeat(size));same("가".repeat(size));same(Buffer.alloc(size,7));same(Array(size).fill(1));
  same(Object.fromEntries(Array.from({length:Math.min(size,400)},(_,i)=>["k"+i,i])));same({["k".repeat(size)]:1,b:2});
 }
 same({b:1,aa:2,a:3,"":4,"가":5,"zz":6,"é":7,"😀":8,"abcd":9});
 // Lone surrogates are written as U+FFFD, also in keys.
 same("a\ud800b");same({"\ud800":1,"\ufffe":2});
});
test("the same bytes for random values",()=>{
 let seed=20261228;const r=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;};
 const word=()=>Array.from({length:r(12)},()=>r(9)?String.fromCharCode(32+r(95)):String.fromCodePoint([0xe9,0xac00+r(500),0x1f600+r(60),0x2028][r(4)])).join("");
 const make=depth=>{const k=r(depth>5?6:9);
  return k===0?null:k===1?!!r(2):k===2?r(300)-150:k===3?(r(2)?1:-1)*r(2**31)*r(2**20):k===4?word():k===5?Buffer.from(word()):k<8?Object.fromEntries(Array.from({length:r(9)},()=>[word(),make(depth+1)])):Array.from({length:r(6)},()=>make(depth+1));};
 for(let i=0;i<4000;i++)same(make(0));
});
test("what the protocol refuses is refused, and a failed call leaves nothing for the next",()=>{
 for(const value of [undefined,1.5,NaN,2**53,1n,()=>1,Symbol("x"),new Date(0),new Map(),new Uint8Array(2),{a:undefined}])assert.throws(()=>encode([1,value]),/ENCODING_TYPE/);
 same({after:"a failure"});
 const big=encode("x".repeat(3*1024*1024));assert.equal(big.length,3*1024*1024+5);same("small");
 // The result is a copy: a later call does not change it.
 const first=encode({a:1}),kept=Buffer.from(first);encode({b:"other"});assert.ok(first.equals(kept));
});
