import {performance} from "node:perf_hooks";
const base=process.env.BASE_URL??"http://127.0.0.1:3000";
const duration=Number(process.env.DURATION_SECONDS??30)*1000,concurrency=Number(process.env.CONCURRENCY??20);
const times=[];let failures=0;const start=performance.now();
await Promise.all(Array.from({length:concurrency},async()=>{while(performance.now()-start<duration){
 const t=performance.now();try{const r=await fetch(base+"/api/v1/products?limit=20",{signal:AbortSignal.timeout(5000)});await r.arrayBuffer();if(!r.ok)failures++;}catch{failures++;}times.push(performance.now()-t);
}}));
times.sort((a,b)=>a-b);console.log(JSON.stringify({requests:times.length,failures,rps:times.length/((performance.now()-start)/1000),p50:times[Math.floor(times.length*.5)],p95:times[Math.floor(times.length*.95)]},null,2));

