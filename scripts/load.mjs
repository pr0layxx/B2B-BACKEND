import {performance} from "node:perf_hooks";
const base=process.env.BASE_URL??"http://127.0.0.1:3000";
const duration=Number(process.env.DURATION_SECONDS??30)*1000,concurrency=Number(process.env.CONCURRENCY??20);
if(!Number.isFinite(duration)||duration<1000||!Number.isInteger(concurrency)||concurrency<1||concurrency>100)throw new Error("Invalid benchmark options");
const paths=process.env.BENCHMARK_MIX==="1"?[
 "/api/v1/products?limit=20&page=1",
 "/api/v1/products?limit=20&page=10",
 "/api/v1/products?limit=20&attribute=fabric&value=Cotton&available=true",
 "/api/v1/products?limit=20&q=shirt&sort=price_asc",
 "/api/v1/products/bench-0",
]:["/api/v1/products?limit=20"];
const results=new Map(paths.map(p=>[p,{times:[],failures:{}}]));
let requests=0;const start=performance.now();
await Promise.all(Array.from({length:concurrency},async(_,worker)=>{let n=worker;while(performance.now()-start<duration){
 const path=paths[n++%paths.length],result=results.get(path),t=performance.now();requests++;
 try{const r=await fetch(base+path,{signal:AbortSignal.timeout(5000)});await r.arrayBuffer();if(r.ok)result.times.push(performance.now()-t);else result.failures[r.status]=(result.failures[r.status]??0)+1;}
 catch{result.failures.network=(result.failures.network??0)+1;}
}}));
const stats=times=>{times.sort((a,b)=>a-b);return {successful:times.length,p50:times[Math.floor(times.length*.5)]??null,p95:times[Math.floor(times.length*.95)]??null,p99:times[Math.floor(times.length*.99)]??null};};
const all=[...results.values()].flatMap(x=>x.times);
console.log(JSON.stringify({requests,successful:all.length,failures:requests-all.length,rps:all.length/((performance.now()-start)/1000),...stats(all),endpoints:Object.fromEntries([...results].map(([path,r])=>[path,{...stats(r.times),failures:r.failures}]))},null,2));

