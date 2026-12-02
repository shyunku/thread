// Main-process checks of the images the renderer prepared (#114). The renderer decodes, resizes
// and re-encodes pasted images in its sandbox (src/utils/photoImage.js); main never decodes
// image data. It only reads the PNG/JPEG header to confirm the type and the size it was told,
// within bounded loops, before encrypting the bytes.
const FULL_SIDE=2560,PREVIEW_SIDE=320;
const PNG=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
function check(value,code="PHOTO_UNSUPPORTED"){if(!value)throw Error(code);}
// {mime, width, height} from the header, or PHOTO_UNSUPPORTED.
function inspectImage(bytes){
 check(Buffer.isBuffer(bytes)&&bytes.length>=24);
 if(bytes.subarray(0,8).equals(PNG)){
  check(bytes.readUInt32BE(8)===13&&bytes.toString("latin1",12,16)==="IHDR");
  return {mime:"image/png",width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
 }
 check(bytes[0]===0xff&&bytes[1]===0xd8);
 // JPEG: walk the marker segments to the first frame header (SOF0-SOF15 but DHT, JPG, DAC).
 let at=2;
 for(let n=0;n<4096&&at+4<=bytes.length;n++){
  if(bytes[at]!==0xff){at++;continue;}
  const marker=bytes[at+1];
  if(marker===0xff){at++;continue;}
  if(marker===0xd8||marker===0x01||(marker>=0xd0&&marker<=0xd7)){at+=2;continue;}
  check(marker!==0xd9&&marker!==0xda);
  const length=bytes.readUInt16BE(at+2);check(length>=2&&at+2+length<=bytes.length);
  if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
   check(length>=7);
   return {mime:"image/jpeg",height:bytes.readUInt16BE(at+5),width:bytes.readUInt16BE(at+7)};
  }
  at+=2+length;
 }
 throw Error("PHOTO_UNSUPPORTED");
}
// One prepared image as the renderer sends it: {bytes, mime, width, height}; returns a Buffer
// copy. `side`: the longest side it may have.
function preparedImage(raw,side,maxBytes,mimes=["image/jpeg","image/png"]){
 check(raw&&typeof raw==="object");
 const view=raw.bytes;
 check(view instanceof Uint8Array||view instanceof ArrayBuffer);
 const bytes=Buffer.from(view instanceof ArrayBuffer?new Uint8Array(view):view);
 check(bytes.length>0,"PHOTO_UNSUPPORTED");check(bytes.length<=maxBytes,"PHOTO_TOO_LARGE");
 const found=inspectImage(bytes);
 check(mimes.includes(found.mime)&&found.mime===raw.mime&&found.width===raw.width&&found.height===raw.height);
 check(found.width>=1&&found.height>=1&&Math.max(found.width,found.height)<=side,"PHOTO_TOO_LARGE");
 return {bytes,mime:found.mime,width:found.width,height:found.height};
}
module.exports={FULL_SIDE,PREVIEW_SIDE,inspectImage,preparedImage};
