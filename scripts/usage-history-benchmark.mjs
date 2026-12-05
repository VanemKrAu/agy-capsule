#!/usr/bin/env node
// Node 22.13+ (node:sqlite); recommended Node 24. No host paths, no production writes.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir, platform, arch, cpus } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
// Use the identical fixture/runner for a historical implementation by pointing
// USAGE_HISTORY_MODULE to its local file (with its relative dependencies).
const { createUsageHistory } = await import(process.env.USAGE_HISTORY_MODULE
  ? pathToFileURL(resolve(process.env.USAGE_HISTORY_MODULE)).href
  : new URL('../agy-capsule/sidecars/agy_capsule/usage_history.mjs', import.meta.url).href);
import { readConversationUsage } from '../agy-capsule/sidecars/agy_capsule/conversation_db.mjs';

const self = fileURLToPath(import.meta.url);
const keys = ['uncached','cacheRead','cacheWrite','output'];
const models = ['Synthetic A','Synthetic B','Synthetic C','Synthetic D'];
const epoch = Date.UTC(2026, 11, 4, 12)/1000;
const empty = () => ({requests:0,uncached:0,cacheRead:0,cacheWrite:0,output:0});
function row(i, j, newer=false) {
  return {id: 'bench-response-'+String(i).padStart(7,'0')+'-'+String(j).padStart(7,'0'),
    provider:1, at:epoch-((i*7+j)%90)*86400, model:models[(i+j)%4],
    uncached:1000+j%137,cacheRead:2000+i%97,cacheWrite:20,output:200+(newer?7:0)};
}
function varint(n) { let v=BigInt(n); const a=[]; while(v>=128n){a.push(Number(v&127n)|128);v>>=7n;} a.push(Number(v));return Buffer.from(a); }
const num=(f,n)=>Buffer.concat([varint(f*8),varint(n)]);
const blob=(f,v)=>{const b=Buffer.from(v);return Buffer.concat([varint(f*8+2),varint(b.length),b]);};
const cat=(...b)=>Buffer.concat(b);
function encode(r) {
  const u=cat(num(2,r.uncached),num(5,r.cacheRead),num(4,r.cacheWrite),num(3,r.output),num(6,r.provider),blob(11,r.id));
  return blob(1,cat(blob(4,u),blob(9,blob(4,r.at===null?Buffer.alloc(0):num(1,r.at))),blob(21,r.model)));
}
const dirs=root=>[join(root,'desktop'),join(root,'ide'),join(root,'cli')];
const dbpath=(root,i)=>join(dirs(root)[i%3],String(i).padStart(6,'0')+'.db');
function createDb(path, rows) {
  const db=new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=DELETE; CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); BEGIN');
    const stmt=db.prepare('INSERT INTO gen_metadata VALUES (?,?)');
    let j=0; for(const r of rows) stmt.run(j++,encode(r));
    db.exec('COMMIT');
  } finally {db.close();}
  const old=new Date(Date.now()-3600000);utimesSync(path,old,old);
}
function add(b,r) { b.requests++;for(const k of keys)b[k]+=r[k]; }
function oracle() {
  const d=new Map(),undated=empty();
  return {add(r){
    if(r.at===null){add(undated,r);return;}
    const date=new Date(r.at*1000).toISOString().slice(0,10);
    if(!d.has(date))d.set(date,{total:empty(),models:new Map()});
    const v=d.get(date); if(!v.models.has(r.model))v.models.set(r.model,empty());
    add(v.total,r);add(v.models.get(r.model),r);
  }, result(){return {days:[...d].sort(([a],[b])=>a.localeCompare(b)).map(([date,x])=>({date,...x.total,
    models:[...x.models].sort(([a],[b])=>a.localeCompare(b)).map(([name,v])=>({name,...v}))})),undated,unread:0};}};
}
function generate(root,n,m) {
  dirs(root).forEach(p=>mkdirSync(p,{recursive:true}));
  const expected=oracle(), dups=Math.floor(m/10);
  for(let i=0;i<n;i++){
    function* rows(){
      for(let j=0;j<m;j++){
        if(i%2===1 && j<dups){yield row(i-1,j,true);continue;}
        yield row(i,j);
      }
    }
    createDb(dbpath(root,i),rows());
    for(let j=0;j<m;j++){
      if(i%2===1 && j<dups)continue;
      expected.add(row(i,j,i%2===0&&i+1<n&&j<dups));
    }
  }
  writeFileSync(join(root,'expected.json'),JSON.stringify(expected.result()));
}
function snapshot(){const m=process.memoryUsage();return {rss:m.rss,heapUsed:m.heapUsed,heapTotal:m.heapTotal,external:m.external,arrayBuffers:m.arrayBuffers,maxRSS:process.resourceUsage().maxRSS*1024};}
function gc(){if(typeof global.gc!=='function')throw Error('Use --expose-gc');global.gc();global.gc();return snapshot();}
function append(root,j,m){const db=new DatabaseSync(dbpath(root,0));try{
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(m+j,encode(row(999999,j)));
}finally{db.close();}}
function updateExpected(exp,r){
  const date=new Date(r.at*1000).toISOString().slice(0,10);
  let day=exp.days.find(d=>d.date===date);
  if(!day){day={date,...empty(),models:[]};exp.days.push(day);exp.days.sort((a,b)=>a.date.localeCompare(b.date));}
  let model=day.models.find(d=>d.name===r.model);
  if(!model){model={name:r.model,...empty()};day.models.push(model);day.models.sort((a,b)=>a.name.localeCompare(b.name));}
  add(day,r);add(model,r);
}
async function runWorker(root,n,m){
  const exp=JSON.parse(readFileSync(join(root,'expected.json'),'utf8'));
  let reads=0,parsed=0,readMs=0;
  const h=createUsageHistory({directories:dirs(root),readRequests(path,options){
    const t=performance.now();const rows=readConversationUsage(path,options);
    readMs+=performance.now()-t;reads++;parsed+=rows.length;return rows;
  }});
  let launch=null;
  const baseline=gc();
  async function measure(label,expectedReads,expectedRows){
    reads=parsed=readMs=0;
    const cpu0=process.cpuUsage(), t=performance.now();
    const promise=h.read();
    if(label==='cold')assert.equal(h.read(),promise); // concurrent callers coalesce
    const data=await promise;
    const scanMs=performance.now()-t;
    // Mirror launchUsage.data and launchUsage.sig held by server.
    const s=performance.now();launch={data,sig:JSON.stringify(data)};
    const signatureMs=performance.now()-s;
    const cpu=process.cpuUsage(cpu0); const immediate=snapshot();
    assert.deepEqual(data,exp); assert.equal(reads,expectedReads);assert.equal(parsed,expectedRows);
    const retained=process.env.NATURAL==='1'?snapshot():gc();
    return {label,scanMs,signatureMs,cpuMs:(cpu.user+cpu.system)/1000,readMs,reads,parsed,immediate,retained};
  }
  const cold=await measure('cold',n,n*m);
  const warm=[]; for(let j=0;j<5;j++)warm.push(await measure('unchanged',0,0));
  const increment=[];for(let j=0;j<3;j++){
    append(root,j,m);updateExpected(exp,row(999999,j));
    increment.push(await measure('one-db-append',1,m+j+1));
  }
  // Removing DB 0 must retain any duplicate from DB 1 but remove DB0's unique rows / appends.
  rmSync(dbpath(root,0));const afterDelete=oracle();
  for(let i=1;i<n;i++)for(let j=0;j<m;j++){
    if(i%2===1&&j<Math.floor(m/10)){if(i===1)afterDelete.add(row(0,j,true));continue;}
    afterDelete.add(row(i,j,i%2===0&&i+1<n&&j<Math.floor(m/10)));
  }
  // DBs >=2 may still contain duplicate rows, counted by their canonical even DB above.
  const expectedDelete=afterDelete.result(); exp.days=expectedDelete.days;exp.undated=expectedDelete.undated;
  const deletion=await measure('delete-db',0,0);
  assert.ok(launch.sig.length>0);
  return {n,m,raw:n*m,unique:n*m-Math.floor(n/2)*Math.floor(m/10),baseline,cold,warm,increment,deletion};
}
async function verify(root){
  dirs(root).forEach(p=>mkdirSync(p,{recursive:true}));
  const base=row(0,0), fuller={...base,output:base.output+7};
  const noId={...row(1,0),id:'',at:null};
  const provider={...base,provider:2}; const dated={...base,id:'same-tie',at:epoch};
  const undated={...dated,at:null}; const earlier={...dated,at:epoch-86400};
  createDb(dbpath(root,0),[base,noId,dated,provider]);
  createDb(dbpath(root,1),[fuller,noId,undated,earlier]);
  const h=createUsageHistory({directories:dirs(root),readRequests:readConversationUsage});
  const o=oracle();[fuller,noId,noId,provider,earlier].forEach(r=>o.add(r));
  assert.deepEqual(await h.read(),o.result());
  rmSync(dbpath(root,1)); const o2=oracle();[base,noId,dated,provider].forEach(r=>o2.add(r));
  assert.deepEqual(await h.read(),o2.result());
  // Exercise a live WAL (no checkpoint) on synthetic DB0.
  const live=new DatabaseSync(dbpath(root,0));
  try{
    live.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0');
    const extra=row(99,99);
    live.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(4,encode(extra));
    o2.add(extra);
    assert.deepEqual(await h.read(),o2.result());
    const extra2=row(99,100);
    live.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(5,encode(extra2));
    o2.add(extra2);
    assert.deepEqual(await h.read(),o2.result());
    assert.deepEqual(await h.read(),o2.result());
  }finally{live.close();}
  return 'PASS: cross-directory duplicate/fullest winner, provider namespace, missing IDs, undated, tie-break, deletion fallback, live WAL append';
}
function child(args){
  const p=spawnSync(process.execPath,['--expose-gc',self,...args],{encoding:'utf8',env:{...process.env,TZ:'UTC'},maxBuffer:8*1024*1024});
  if(p.status!==0)throw Error(p.stderr||p.error||'worker failed '+p.signal);return p.stdout.trim();
}
const [mode,...args]=process.argv.slice(2);
if(mode==='generate')generate(args[0],Number(args[1]),Number(args[2]));
else if(mode==='worker')console.log(JSON.stringify(await runWorker(args[0],Number(args[1]),Number(args[2]))));
else if(mode==='verify')console.log(await verify(args[0]));
else{
  const cases=(process.env.CASES||'20x100,100x100,500x100,1000x100,100x1000,1000x500').split(',').map(x=>x.split('x').map(Number));
  const repeats=Number(process.env.REPEATS||1);
  if(!Number.isInteger(repeats)||repeats<1||repeats>10||cases.some(([n,m])=>!Number.isInteger(n)||n<2||n>10000||!Number.isInteger(m)||m<10||n*m>2000000))throw Error('Invalid CASES or REPEATS');
  const output={node:process.version,platform:platform(),arch:arch(),cpu:cpus()[0]?.model,timezone:'UTC',gcMode:process.env.NATURAL==='1'?'natural-after-baseline':'forced-after-each-scan',repeats,results:[]};
  let root=mkdtempSync(join(tmpdir(),'agy-usage-verify-'));
  try{output.verification=child(['verify',root]);console.error(output.verification);}finally{rmSync(root,{recursive:true,force:true});}
  for(const [n,m] of cases)for(let rep=0;rep<repeats;rep++){
    root=mkdtempSync(join(tmpdir(),'agy-usage-bench-'));
    try{
      child(['generate',root,String(n),String(m)]);
      const r=JSON.parse(child(['worker',root,String(n),String(m)]));r.rep=rep+1;output.results.push(r);
      const mib=v=>(v/1048576).toFixed(1);
      console.error(n+'x'+m+' #'+(rep+1)+': cold '+r.cold.scanMs.toFixed(1)+'ms; '+(process.env.NATURAL==='1'?'natural':'retained')+' heap +'+mib(r.cold.retained.heapUsed-r.baseline.heapUsed)+' MiB; RSS '+mib(r.cold.retained.rss)+' MiB');
      writeFileSync(mode||'results.json',JSON.stringify(output,null,2)+'\n');
    }finally{rmSync(root,{recursive:true,force:true});}
  }
}
