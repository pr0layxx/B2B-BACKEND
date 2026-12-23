import { randomUUID } from "node:crypto";
import { db,json,type Tx } from "./db.js";
export async function enqueue(tx:Tx,type:string,key:string,payload:unknown,runAt=new Date()) {
 await tx.job.createMany({data:[{type,key,payload:json(payload),runAt}],skipDuplicates:true});
 return tx.job.findUniqueOrThrow({where:{key}});
}
export async function claim(owner:string) {
 return db.$transaction(async tx=>{
 const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM Job WHERE (status='READY' AND runAt<=UTC_TIMESTAMP(3)) OR (status='RUNNING' AND lockUntil<UTC_TIMESTAMP(3)) ORDER BY priority DESC,runAt LIMIT 1 FOR UPDATE SKIP LOCKED`;
 if(!rows[0]) return null;
 return tx.job.update({where:{id:rows[0].id},data:{status:"RUNNING",lockOwner:owner,lockUntil:new Date(Date.now()+300000),attempts:{increment:1}}});
 });
}
export async function work(handlers:Record<string,(payload:unknown,jobId:string)=>Promise<void>>,signal:AbortSignal) {
 const owner=randomUUID();
 while(!signal.aborted) {
  try {
   const job=await claim(owner);
   if(!job){await new Promise(r=>setTimeout(r,1000));continue;}
   if(job.attempts>job.maxAttempts){await db.job.updateMany({where:{id:job.id,lockOwner:owner},data:{status:"FAILED",error:"Retry limit reached"}});continue;}
   const heartbeat=setInterval(()=>{void db.job.updateMany({where:{id:job.id,lockOwner:owner,status:"RUNNING"},data:{lockUntil:new Date(Date.now()+300000)}}).catch(()=>{});},60000);
   try{
    const handler=handlers[job.type]; if(!handler) throw new Error("Unknown job type");
    await handler(job.payload,job.id);
    await db.job.updateMany({where:{id:job.id,lockOwner:owner},data:{status:"DONE",completedAt:new Date(),lockOwner:null,lockUntil:null}});
   }catch{
    await db.job.updateMany({where:{id:job.id,lockOwner:owner},data:{status:job.attempts>=job.maxAttempts?"FAILED":"READY",error:"Execution failed",runAt:new Date(Date.now()+Math.min(3600,2**job.attempts*30)*1000),lockOwner:null,lockUntil:null}});
   }finally{clearInterval(heartbeat);}
  } catch { await new Promise(r=>setTimeout(r,3000)); }
 }
}

