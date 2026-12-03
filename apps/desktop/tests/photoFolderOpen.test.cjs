const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const settings=require("../public/electron/modules/appSettings");
const {PhotoService}=require("../public/electron/e2ee/photoService");

// S1 (#114.6): "폴더 열기" must never run a file. Windows trims a trailing "." or " " from a name,
// so "...\x.cmd." opens the file x.cmd; ":" past the drive names a stream. Synthetic temp folders.
const win=process.platform==="win32";
test("S1: copy folders ending in a dot or a space, or with a stream, are refused",{skip:!win},()=>{
 for(const folder of [String.raw`C:\Users\fixture\x.cmd.`,String.raw`C:\Users\fixture\x.cmd `,String.raw`C:\Users\fixture.\Thread`,
  String.raw`C:\Users\fixture\x:stream`,String.raw`C:\Users\fixture\Thread::$DATA`])
  assert.equal(settings.validFolder(folder),false,folder);
 for(const folder of [String.raw`C:\Users\fixture\Pictures\Thread`,String.raw`C:\Users\fixture\Pictures\Thread.photos`,"C:\\"])
  assert.equal(settings.validFolder(folder),true,folder);
});

function service(t,folder){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"thread-folder-open-")),opened=[];
 t.after(()=>{try{fs.rmSync(dir,{recursive:true,force:true});}catch{}});
 const workspace={active:null,runtime:()=>({getAccount:()=>"fixture",picturesDirectory:path.join(dir,"Pictures"),
  photoSettings:()=>({photoCopy:true,photoFolder:typeof folder==="function"?folder(dir):folder,photoAttachAi:false}),
  shell:{openPath:async target=>{opened.push(target);return "";}}})};
 return {dir,opened,s:new PhotoService(workspace)};
}

test("S1: open runs only a real folder: never a file named like it, a link, or a refused name",{skip:!win},async t=>{
 // A script next to where the folder would be: "x.cmd." would make Windows open x.cmd.
 const trap=service(t,dir=>path.join(dir,"x.cmd")+".");
 fs.writeFileSync(path.join(trap.dir,"x.cmd"),"rem synthetic");
 assert.equal((await trap.s.request("folder",["open"])).data.code,"COPY_FOLDER_UNAVAILABLE");
 assert.deepEqual(trap.opened,[]);
 // A file where the folder should be.
 const file=service(t,dir=>path.join(dir,"photos"));
 fs.writeFileSync(path.join(file.dir,"photos"),"not a folder");
 assert.equal((await file.s.request("folder",["open"])).data.code,"COPY_FOLDER_UNAVAILABLE");
 assert.deepEqual(file.opened,[]);
 // A link to somewhere else.
 const link=service(t,dir=>path.join(dir,"linked"));
 fs.mkdirSync(path.join(link.dir,"real"));
 try{fs.symlinkSync(path.join(link.dir,"real"),path.join(link.dir,"linked"),"junction");}catch{}
 if(fs.existsSync(path.join(link.dir,"linked"))){
  assert.equal((await link.s.request("folder",["open"])).data.code,"COPY_FOLDER_UNAVAILABLE");
  assert.deepEqual(link.opened,[]);
 }
 // A real folder (made when missing) opens.
 const fine=service(t,dir=>path.join(dir,"Pictures","Thread"));
 assert.equal((await fine.s.request("folder",["open"])).success,true);
 assert.deepEqual(fine.opened,[path.join(fine.dir,"Pictures","Thread")]);
 assert.equal(fs.statSync(path.join(fine.dir,"Pictures","Thread")).isDirectory(),true);
});
