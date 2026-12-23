import { describe,it,expect,vi } from "vitest";
import { randomUUID,createHmac } from "node:crypto";
import argon2 from "argon2";
describe.runIf(process.env.RUN_DB_TESTS==="1")("Razorpay signed inbox and recovery",()=>{
 it("durably retries failed webhook, recovers uncertain creation and handles late capture",async()=>{
 if(!process.env.DATABASE_URL?.endsWith("/cozzon_test"))throw new Error("Dedicated cozzon_test required");
 const webhookSecret="local-signed-webhook-secret";
 vi.stubEnv("PAYMENT_MODE","razorpay");vi.stubEnv("RAZORPAY_KEY_ID","rzp_test_fixture");vi.stubEnv("RAZORPAY_KEY_SECRET","local-only-test-secret");vi.stubEnv("RAZORPAY_WEBHOOK_SECRET",webhookSecret);
 const {db}=await import("../src/core/db.js");
 const {buildApp}=await import("../src/app.js");
 const {reconcilePayment}=await import("../src/modules/payments.js");
 const app=await buildApp(),suffix=randomUUID(),providerOrder="order_"+suffix,providerPayment="pay_"+suffix;
 try{
 const u=await db.user.create({data:{email:"provider-"+suffix+"@example.com",name:"Provider test",passwordHash:await argon2.hash("TestOnlyPassword123!"),verifiedAt:new Date()}});
 const order=await db.order.create({data:{number:"TEST-"+suffix,userId:u.id,source:"ONLINE",subtotal:1000,tax:0,shipping:0,total:1000,currency:"INR",billing:{},shippingAddress:{},taxSnapshot:{},expiresAt:new Date(Date.now()-1000),status:"CANCELLED"}});
 const payment=await db.payment.create({data:{orderId:order.id,provider:"razorpay",amount:1000,status:"UNCERTAIN"}});
 const body=JSON.stringify({event:"payment.captured",payload:{payment:{entity:{id:providerPayment,order_id:providerOrder,amount:1000,currency:"INR",status:"captured"}}}});
 const eventId="event-"+suffix,signature=createHmac("sha256",webhookSecret).update(body).digest("hex");
 const send=(sig:string)=>app.inject({method:"POST",url:"/api/v1/payments/webhook",headers:{"content-type":"application/json","x-razorpay-signature":sig,"x-razorpay-event-id":eventId},payload:body});
 expect((await send("0".repeat(64))).statusCode).toBe(401);
 expect(await db.webhook.findUnique({where:{id:eventId}})).toBeNull();
 const failed=await send(signature);expect(failed.statusCode,failed.body).toBe(409);
 expect((await db.webhook.findUniqueOrThrow({where:{id:eventId}})).status).toBe("FAILED");
 const get=vi.fn(async(url:string)=>{
 if(url.includes("/orders?receipt="))return new Response(JSON.stringify({items:[{id:providerOrder,amount:1000,currency:"INR",receipt:payment.id}]}));
 if(url.includes("/payments"))return new Response(JSON.stringify({items:[]}));
 throw new Error("Unexpected provider call");
 });
 vi.stubGlobal("fetch",get);
 await reconcilePayment(payment.id);
 expect((await db.payment.findUniqueOrThrow({where:{id:payment.id}})).providerOrder).toBe(providerOrder);
 const callbacks=await Promise.all([send(signature),send(signature)]);
 expect(callbacks.map(x=>x.statusCode),callbacks.map(x=>x.body).join("\n")).toEqual([200,200]);
 expect(await db.order.findUniqueOrThrow({where:{id:order.id}})).toMatchObject({paid:1000,status:"RECONCILIATION"});
 expect((await db.webhook.findUniqueOrThrow({where:{id:eventId}})).status).toBe("PROCESSED");
 const {enqueue,claim}=await import("../src/core/jobs.js");
 const job=await enqueue(db,"fixture","fixture-"+suffix,{});
 await db.job.update({where:{id:job.id},data:{priority:1000}});
 const claims=await Promise.all([claim("test-one"),claim("test-two")]);
 expect(claims.filter(x=>x?.id===job.id)).toHaveLength(1);
 await db.job.update({where:{id:job.id},data:{lockUntil:new Date(Date.now()-1000)}});
 const recovered=await claim("test-recovered");
 expect(recovered?.id).toBe(job.id);expect(recovered?.attempts).toBe(2);
 await db.job.update({where:{id:job.id},data:{status:"DONE",completedAt:new Date()}});
 }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();await app.close();}
 },60000);
});
