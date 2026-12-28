const {test}=require("node:test"),assert=require("node:assert/strict");
const {nextDue,occurrenceID}=require("../public/electron/e2ee/recurrence");
const time=Date.parse;
// Runs with this PC in the given time zone.
function inZone(tz,run){
 const prior=process.env.TZ;process.env.TZ=tz;
 try{return run();}finally{if(prior===undefined)delete process.env.TZ;else process.env.TZ=prior;}
}
test("recurrence keeps month overflow, leap year and missed occurrences",()=>inZone("UTC",()=>{
 for(const [start,now,period,want] of [
  ["2025-01-31T00:00:00Z","2025-02-01T00:00:00Z","month","2025-03-03T00:00:00Z"],
  ["2024-02-29T00:00:00Z","2024-03-01T00:00:00Z","year","2025-03-01T00:00:00Z"],
  ["2026-09-01T00:00:00Z","2026-09-05T12:00:00Z","day","2026-09-06T00:00:00Z"],
  ["2026-09-01T00:00:00Z","2026-09-08T00:00:00Z","week","2026-09-08T00:00:00Z"]
 ])assert.equal(nextDue(time(start),time(start),period,time(now)),time(want));
 assert.throws(()=>nextDue(0,1,"day",1));assert.throws(()=>nextDue(1,1,"hour",1));
 assert.throws(()=>nextDue(time("9999-12-31T00:00:00Z"),time("9999-12-31T00:00:00Z"),"day",time("9999-12-31T00:00:00Z")),/RANGE/);
}));
// The dates after `start`, each completed on its day.
function dates(start,period,count){
 const all=[];let due=time(start);
 for(let i=0;i<count;i++){due=nextDue(time(start),due,period,due);all.push(new Date(due).toISOString().slice(0,16));}
 return all;
}
test("a repeat stays on its day in this PC's time zone, also in the hours that are another day in UTC",()=>{
 inZone("Asia/Seoul",()=>{
  // 1 March 08:00 in Seoul is 28 February 23:00 UTC: it used to go on to 29 March.
  assert.deepEqual(dates("2027-03-01T08:00:00+09:00","month",3),["2027-03-31T23:00","2027-04-30T23:00","2027-05-31T23:00"]);
  assert.deepEqual(dates("2027-01-01T08:00:00+09:00","month",3),["2027-01-31T23:00","2027-02-28T23:00","2027-03-31T23:00"]);
  assert.deepEqual(dates("2027-03-01T08:00:00+09:00","year",2),["2028-02-29T23:00","2029-02-28T23:00"]);
  assert.deepEqual(dates("2027-03-01T09:00:00+09:00","month",2),["2027-04-01T00:00","2027-05-01T00:00"]);
  // One that had already gone to a wrong day comes back to the 1st: the steps start at the anchor.
  const wrong=time("2027-03-29T08:00:00+09:00");
  assert.equal(nextDue(time("2027-03-01T08:00:00+09:00"),wrong,"month",wrong),time("2027-04-01T08:00:00+09:00"));
 });
 // Evening hours are the next day in UTC west of it.
 inZone("America/New_York",()=>assert.deepEqual(dates("2026-01-31T20:00:00-05:00","day",2),["2026-02-02T01:00","2026-02-03T01:00"]));
});
test("a repeat keeps its time of day over daylight saving, and after a day without that time",()=>inZone("America/New_York",()=>{
 assert.deepEqual(dates("2026-03-01T08:00:00-05:00","week",2),["2026-03-08T12:00","2026-03-15T12:00"]);
 // 02:30 does not exist on 8 March 2026: 03:30 on that day, 02:30 again from the next.
 assert.deepEqual(dates("2026-03-07T02:30:00-05:00","day",2),["2026-03-08T07:30","2026-03-09T06:30"]);
}));
test("a due that an older version or another time zone left an hour off its step is not given again",()=>{
 // Weekly since summer, without a time. 2.7.0 stepped in UTC: 22:59:59 in winter, an hour before this version's step.
 inZone("America/New_York",()=>{
  const start=time("2026-10-05T23:59:59-04:00"),left=time("2026-12-28T22:59:59-05:00");
  assert.equal(nextDue(start,left,"week",time("2026-12-28T20:00:00-05:00")),time("2027-01-04T23:59:59-05:00"));
  assert.equal(nextDue(time("2026-07-15T09:00:00-04:00"),time("2026-12-15T08:00:00-05:00"),"month",time("2026-12-15T07:00:00-05:00")),time("2027-01-15T09:00:00-05:00"));
 });
 // Made in Seoul in summer, finished in London in winter.
 inZone("Europe/London",()=>assert.equal(nextDue(time("2026-10-05T14:59:59Z"),time("2026-12-28T14:59:59Z"),"week",time("2026-12-28T12:00:00Z")),time("2027-01-04T15:59:59Z")));
});
test("occurrence identifiers match the Go golden value and separate accounts/generations",()=>{
 assert.equal(occurrenceID("fixture","task","0","task"),"772a1eb2-b5b4-5cc3-99c8-fe97b9447e29");
 assert.notEqual(occurrenceID("fixture","task","1","task"),occurrenceID("fixture","task","0","task"));
 assert.notEqual(occurrenceID("fixture","task","0","task",1),occurrenceID("fixture","task","0","task",2));
 assert.notEqual(occurrenceID("other","task","0","task"),occurrenceID("fixture","task","0","task"));
});
