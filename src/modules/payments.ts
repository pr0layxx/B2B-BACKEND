import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createHmac,timingSafeEqual,randomUUID,createHash } from "node:crypto";
import { db,json,type Tx } from "../core/db.js";
import { env } from "../core/config.js";
import { identity,invariant,ok,id } from "../core/http.js";
import { enqueue } from "../core/jobs.js";
import { settings } from "../core/settings.js";
import { settleReservations } from "./orders.js";
import { exact,roundRatio } from "./pricing.js";
interface ProviderOrder {id:string;amount:number;currency:string}
interface ProviderPayment {id:string;order_id:string;amount:number;currency:string;status:string}
const refundResponse=z.object({id:z.string(),amount:z.number().int().positive(),payment_id:z.string(),currency:z.string(),status:z.enum(["pending","processed","failed"]),receipt:z.string().nullable().optional()});
type ProviderRefund=z.infer<typeof refundResponse>;
interface PaymentAdapter {create(amount:number,currency:string,receipt:string):Promise<ProviderOrder>;fetchPayment?(paymentId:string):Promise<ProviderPayment>;findOrder?(receipt:string):Promise<ProviderOrder|null>;payments?(orderId:string):Promise<ProviderPayment[]>;fetchRefund?(refundId:string):Promise<ProviderRefund>;refund(paymentId:string,amount:number,receipt:string):Promise<ProviderRefund>}
class Razorpay implements PaymentAdapter {
 async get(path:string){
 const r=await fetch("https://api.razorpay.com/v1/"+path,{headers:{Authorization:"Basic "+Buffer.from(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET).toString("base64")},signal:AbortSignal.timeout(15000)});
 invariant(r.ok,"PAYMENT_PROVIDER","Payment provider unavailable",502);return r.json();
 }
 async findOrder(receipt:string){
 const result=z.object({items:z.array(z.object({id:z.string(),amount:z.number().int(),currency:z.string(),receipt:z.string()}))}).parse(await this.get("orders?receipt="+encodeURIComponent(receipt)+"&count=100"));
 const matches=result.items.filter(o=>o.receipt===receipt);
 invariant(matches.length<=1,"PAYMENT_MISMATCH","Multiple provider orders share receipt",409);return matches[0]??null;
 }
 async payments(orderId:string){
 return z.object({items:z.array(z.object({id:z.string(),order_id:z.string(),amount:z.number().int().positive(),currency:z.string(),status:z.string()}))}).parse(await this.get("orders/"+encodeURIComponent(orderId)+"/payments")).items;
 }
 async fetchRefund(refundId:string){return refundResponse.parse(await this.get("refunds/"+encodeURIComponent(refundId)));}
 async create(amount:number,currency:string,receipt:string){
 const r=await fetch("https://api.razorpay.com/v1/orders",{method:"POST",headers:{Authorization:"Basic "+Buffer.from(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET).toString("base64"),"Content-Type":"application/json"},body:JSON.stringify({amount,currency,receipt}),signal:AbortSignal.timeout(15000)});
 invariant(r.ok,"PAYMENT_PROVIDER","Payment provider unavailable",502);
 return z.object({id:z.string(),amount:z.number().int(),currency:z.string()}).parse(await r.json());
 }
 async fetchPayment(paymentId:string){
 const r=await fetch("https://api.razorpay.com/v1/payments/"+encodeURIComponent(paymentId),{headers:{Authorization:"Basic "+Buffer.from(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET).toString("base64")},signal:AbortSignal.timeout(15000)});
 invariant(r.ok,"PAYMENT_PROVIDER","Payment verification unavailable",502);
 return z.object({id:z.string(),order_id:z.string(),amount:z.number().int().positive(),currency:z.string(),status:z.string()}).parse(await r.json());
 }
 async refund(paymentId:string,amount:number,receipt:string){
 const r=await fetch("https://api.razorpay.com/v1/payments/"+encodeURIComponent(paymentId)+"/refund",{method:"POST",headers:{Authorization:"Basic "+Buffer.from(env.RAZORPAY_KEY_ID+":"+env.RAZORPAY_KEY_SECRET).toString("base64"),"Content-Type":"application/json","X-Refund-Idempotency":receipt},body:JSON.stringify({amount,speed:"normal",receipt}),signal:AbortSignal.timeout(15000)});
 invariant(r.ok,"PAYMENT_PROVIDER","Refund provider unavailable",502);
 return refundResponse.parse(await r.json());
 }
}
class Development implements PaymentAdapter {
 async create(amount:number,currency:string){return {id:"dev_"+randomUUID(),amount,currency};}
 async refund(paymentId:string,amount:number,receipt:string){return {id:"dev_refund_"+receipt,amount,payment_id:paymentId,currency:"INR",status:"processed" as const,receipt};}
}
const adapter:PaymentAdapter=env.PAYMENT_MODE==="razorpay"?new Razorpay():new Development();
async function applyRefund(tx:Tx,refundId:string,external:ProviderRefund) {
 const r=await tx.refund.findUniqueOrThrow({where:{id:refundId},include:{payment:{include:{order:true}}}});
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${r.payment.orderId} FOR UPDATE`;
 invariant(external.amount===r.amount&&external.payment_id===r.payment.providerPayment&&external.currency===r.payment.order.currency,"REFUND_MISMATCH","Refund does not match recorded intent",409);
 const current=await tx.refund.findUniqueOrThrow({where:{id:refundId}});
 if(current.status==="PROCESSED")return;
 const status=external.status.toUpperCase();
 if(current.status==="FAILED"&&status==="PENDING")return;
 await tx.refund.update({where:{id:refundId},data:{providerId:external.id,status}});
 if(status==="PROCESSED"){
 const o=await tx.order.findUniqueOrThrow({where:{id:r.payment.orderId}});
 const total=o.refunded+r.amount;
 invariant(total<=o.paid,"REFUND_MISMATCH","Refund exceeds paid amount",409);
 const pending=await tx.refund.count({where:{payment:{orderId:o.id},status:{in:["REQUESTED","PENDING"]}}});
 await tx.order.update({where:{id:o.id},data:{refunded:total,refundStatus:pending?"PENDING":total===o.paid?"FULL":"PARTIAL",paymentStatus:o.paid-total>=o.total-o.cancelledAmount?"PAID":o.paid>total?"PARTIAL":"UNPAID"}});
 }else if(status==="FAILED")await tx.order.update({where:{id:r.payment.orderId},data:{refundStatus:"REVIEW"}});
}
export async function refundJob(payload:unknown){
 const {refundId}=z.object({refundId:id}).parse(payload);
 const r=await db.refund.findUniqueOrThrow({where:{id:refundId},include:{payment:true}});
 if(r.status!=="REQUESTED")return;
 invariant(r.payment.providerPayment&&r.payment.provider===env.PAYMENT_MODE,"PAYMENT_PROVIDER","Payment is not available for provider refund");
 const external=await adapter.refund(r.payment.providerPayment,r.amount,r.id);
 await db.$transaction(tx=>applyRefund(tx,r.id,external));
}
export async function reconcilePayment(paymentId:string){
 if(!adapter.findOrder||!adapter.payments)return;
 const p=await db.payment.findUniqueOrThrow({where:{id:paymentId},include:{order:true}});
 if(p.provider!=="razorpay"||!["CREATING","UNCERTAIN","PENDING"].includes(p.status))return;
 let providerOrder=p.providerOrder;
 if(!providerOrder){
 const found=await adapter.findOrder(p.id);
 if(found){invariant(found.amount===p.amount&&found.currency===p.order.currency,"PAYMENT_MISMATCH","Recovered provider order differs",409);
 await db.payment.updateMany({where:{id:p.id,status:{in:["CREATING","UNCERTAIN"]}},data:{providerOrder:found.id,status:"PENDING"}});providerOrder=found.id;}
 else if(Date.now()-p.createdAt.getTime()>120000&&p.order.expiresAt>new Date()&&["PENDING_PAYMENT","CONFIRMED"].includes(p.order.status)){
 // The provider enforces unique receipts; retry only the same persisted receipt.
 const recovered=await adapter.create(p.amount,p.order.currency,p.id);
 invariant(recovered.amount===p.amount&&recovered.currency===p.order.currency,"PAYMENT_MISMATCH","Recovered provider order differs",409);
 await db.payment.updateMany({where:{id:p.id,status:{in:["CREATING","UNCERTAIN"]}},data:{providerOrder:recovered.id,status:"PENDING"}});providerOrder=recovered.id;
 }
 }
 if(providerOrder){
 const captures=(await adapter.payments(providerOrder)).filter(x=>x.status==="captured"||x.status==="refunded");
 for(const payment of captures)await db.$transaction(tx=>capture(tx,providerOrder!,payment.id,payment.amount,payment.currency));
 }
 await db.payment.updateMany({where:{id:p.id,status:{in:["CREATING","UNCERTAIN","PENDING"]}},data:{updatedAt:new Date()}});
}
export async function reconcilePayments(){
 if(env.PAYMENT_MODE!=="razorpay")return;
 const cutoff=new Date(Date.now()-60000);
 const [payments,refunds]=await Promise.all([
 db.payment.findMany({where:{provider:"razorpay",status:{in:["CREATING","UNCERTAIN","PENDING"]},updatedAt:{lt:cutoff},createdAt:{gt:new Date(Date.now()-180*86400000)}},orderBy:{updatedAt:"asc"},take:20,select:{id:true}}),
 db.refund.findMany({where:{status:"PENDING",providerId:{not:null},updatedAt:{lt:cutoff}},orderBy:{updatedAt:"asc"},take:20})
 ]);
 for(const p of payments)await enqueue(db,"reconcilePayment","reconcile-payment:"+p.id+":"+Math.floor(Date.now()/60000),{paymentId:p.id});
 for(const r of refunds)await enqueue(db,"reconcileRefund","reconcile-refund:"+r.id+":"+Math.floor(Date.now()/60000),{refundId:r.id});
 const failed=await db.webhook.findMany({where:{status:{in:["RECEIVED","FAILED"]},createdAt:{gt:new Date(Date.now()-7*86400000)}},orderBy:{createdAt:"desc"},take:20,select:{id:true}});
 for(const event of failed)await enqueue(db,"replayWebhook","webhook-replay:"+event.id+":"+Math.floor(Date.now()/300000),{eventId:event.id});
}
export async function reconcileRefund(payload:unknown){
 const {refundId}=z.object({refundId:id}).parse(payload),r=await db.refund.findUniqueOrThrow({where:{id:refundId}});
 if(r.status==="PENDING"&&r.providerId&&adapter.fetchRefund){const external=await adapter.fetchRefund(r.providerId);await db.$transaction(tx=>applyRefund(tx,r.id,external));}
}
export async function replayWebhook(payload:unknown){
 const {eventId}=z.object({eventId:z.string().max(150)}).parse(payload);
 try{await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Webhook WHERE id=${eventId} FOR UPDATE`;
 const row=await tx.webhook.findUniqueOrThrow({where:{id:eventId}});
 if(row.status==="PROCESSED")return;
 const event=z.object({event:z.string(),payment:z.object({id:z.string(),order_id:z.string(),amount:z.number().int().positive(),currency:z.string()}).optional(),refund:refundResponse.optional()}).parse(row.payload);
 if(event.payment)await capture(tx,event.payment.order_id,event.payment.id,event.payment.amount,event.payment.currency);
 if(event.refund){
 const r=event.refund,refund=await tx.refund.findFirst({where:{OR:[{providerId:r.id},...(r.receipt?[{id:r.receipt}]:[])]}});
 invariant(refund,"REFUND_UNKNOWN","Refund needs reconciliation",409);await applyRefund(tx,refund.id,r);
 }
 await tx.webhook.update({where:{id:eventId},data:{status:"PROCESSED"}});
 });}catch(error){await db.webhook.updateMany({where:{id:eventId,status:{not:"PROCESSED"}},data:{status:"FAILED"}});throw error;}
}
export function validSignature(body:Buffer,signature:string,secret:string) {
 return /^[0-9a-f]{64}$/i.test(signature)&&timingSafeEqual(createHmac("sha256",secret).update(body).digest(),Buffer.from(signature,"hex"));
}
async function capture(tx:Tx,providerOrder:string,providerPayment:string,amount:number,currency:string) {
 const p=await tx.payment.findUnique({where:{providerOrder}});
 invariant(p,"PAYMENT_UNKNOWN","Payment not recognised",409);
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${p.orderId} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:p.orderId}});
 invariant(p.amount===amount&&o.currency===currency,"PAYMENT_MISMATCH","Unexpected amount or currency",409);
 const previous=await tx.payment.findUniqueOrThrow({where:{id:p.id}});
 if(previous.status==="CAPTURED"){invariant(previous.providerPayment===providerPayment,"DUPLICATE_PAYMENT","Additional capture requires reconciliation",409);return;}
 await tx.payment.update({where:{id:p.id},data:{status:"CAPTURED",providerPayment}});
 const paid=exact(o.paid+amount),effective=o.total-o.cancelledAmount,threshold=roundRatio(effective,o.advanceBps,10000);
 const paymentStatus=paid-o.refunded>=effective?"PAID":"PARTIAL";
 if(o.status==="CANCELLED"||o.status==="RECONCILIATION"||paid-o.refunded>effective||(o.status==="PENDING_PAYMENT"&&o.expiresAt<=new Date())){
 if(o.status==="PENDING_PAYMENT")await settleReservations(tx,o.id,false);
 await tx.order.update({where:{id:o.id},data:{paid,paymentStatus,status:"RECONCILIATION"}});
 await tx.orderHistory.create({data:{orderId:o.id,status:"RECONCILIATION",reason:"Late or excess capture; finance review required"}});return;
 }
 const confirmed=o.status==="PENDING_PAYMENT"&&paid-o.refunded>=threshold;
 if(confirmed)await settleReservations(tx,o.id,true);
 await tx.order.update({where:{id:o.id},data:{paid,paymentStatus,status:confirmed?"CONFIRMED":o.status}});
 if(confirmed)await tx.orderHistory.create({data:{orderId:o.id,status:"CONFIRMED"}});
 if(paymentStatus==="PAID"&&["NOT_REQUIRED","COMPLETE"].includes(o.productionStatus))await enqueue(tx,"invoice","invoice:"+o.id,{orderId:o.id,type:"TAX_INVOICE"});
 else await enqueue(tx,"invoice","receipt:"+p.id,{orderId:o.id,type:"PAYMENT_RECEIPT",issuanceKey:p.id,receiptAmount:amount});
 const user=await tx.user.findUniqueOrThrow({where:{id:o.userId}});
 await enqueue(tx,"email","capture:"+providerPayment,{to:user.email,template:"payment",variables:{order:o.number,amount:String(amount)}});
}
export async function paymentRoutes(app:FastifyInstance) {
 app.post("/payments/orders",async req=>{
 const u=await identity(req),b=z.object({orderId:id,advance:z.boolean().default(false)}).parse(req.body);
 invariant((await settings()).paymentMethods.includes("ONLINE"),"PAYMENT_DISABLED","Online payments unavailable",403);
 const p=await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${b.orderId} FOR UPDATE`;
 const o=await tx.order.findFirst({where:{id:b.orderId,userId:u.id}});
 invariant(o&&["PENDING_PAYMENT","CONFIRMED"].includes(o.status),"NOT_FOUND","Payable order not found",404);
 invariant(o.status!=="PENDING_PAYMENT"||o.expiresAt>new Date(),"EXPIRED","Checkout expired",409);
 const outstanding=o.total-o.cancelledAmount-o.paid+o.refunded;
 invariant(outstanding>0,"ALREADY_PAID","Order already paid",409);
 const pending=await tx.payment.findFirst({where:{orderId:o.id,status:{in:["CREATING","PENDING","UNCERTAIN"]}}});
 if(pending){invariant(pending.providerOrder,"PAYMENT_PENDING","Payment order creation pending",409);return pending;}
 return tx.payment.create({data:{orderId:o.id,provider:env.PAYMENT_MODE,amount:b.advance&&o.paid===0?Math.max(1,roundRatio(o.total-o.cancelledAmount,o.advanceBps,10000)):outstanding,status:"CREATING"}});
 });
 if(p.providerOrder)return ok({id:p.id,providerOrder:p.providerOrder,amount:p.amount,currency:"INR",key:env.RAZORPAY_KEY_ID});
 try{
 const external=await adapter.create(p.amount,"INR",p.id);
 invariant(external.amount===p.amount&&external.currency==="INR","PAYMENT_MISMATCH","Provider amount mismatch",502);
 await db.payment.updateMany({where:{id:p.id,status:{in:["CREATING","UNCERTAIN"]}},data:{providerOrder:external.id,status:"PENDING"}});
 const row=await db.payment.findUniqueOrThrow({where:{id:p.id}});
 invariant(row.providerOrder===external.id,"PAYMENT_MISMATCH","Provider reconciliation required",409);
 return ok({id:row.id,providerOrder:row.providerOrder,amount:row.amount,currency:"INR",key:env.RAZORPAY_KEY_ID});
 }catch(error){await db.payment.updateMany({where:{id:p.id,status:"CREATING"},data:{status:"UNCERTAIN"}});throw error;}
 });
 if(env.NODE_ENV!=="production"&&env.PAYMENT_MODE==="development")app.post("/payments/development/capture",async req=>{
 const u=await identity(req),b=z.object({paymentId:id}).parse(req.body);
 await db.$transaction(async tx=>{const p=await tx.payment.findFirst({where:{id:b.paymentId,provider:"development",order:{userId:u.id}},include:{order:true}});invariant(p?.providerOrder,"NOT_FOUND","Payment not found",404);await capture(tx,p.providerOrder,"dev_capture_"+p.id,p.amount,p.order.currency);});return ok(null);
 });
 app.post("/payments/verify",async req=>{
 const u=await identity(req),b=z.object({providerOrder:z.string().max(100),providerPayment:z.string().max(100),signature:z.string().max(128)}).strict().parse(req.body);
 invariant(env.PAYMENT_MODE==="razorpay"&&env.RAZORPAY_KEY_SECRET&&adapter.fetchPayment,"PAYMENT_PROVIDER","Verification unavailable",503);
 const p=await db.payment.findFirst({where:{providerOrder:b.providerOrder,provider:"razorpay",order:{userId:u.id}}});
 invariant(p,"NOT_FOUND","Payment not found",404);
 invariant(validSignature(Buffer.from(b.providerOrder+"|"+b.providerPayment),b.signature,env.RAZORPAY_KEY_SECRET),"INVALID_SIGNATURE","Invalid payment signature",401);
 const external=await adapter.fetchPayment(b.providerPayment);
 invariant(external.id===b.providerPayment&&external.order_id===b.providerOrder&&external.status==="captured","PAYMENT_UNVERIFIED","Payment has not been captured",409);
 await db.$transaction(tx=>capture(tx,external.order_id,external.id,external.amount,external.currency));
 return ok({status:"CAPTURED"});
 });
 app.post("/admin/payments/manual",async req=>{
 const u=await identity(req,"payments.record"),b=z.object({orderId:id,amount:z.number().int().positive(),reference:z.string().min(3).max(100),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 invariant((await settings()).paymentMethods.includes("BANK_TRANSFER"),"PAYMENT_DISABLED","Bank transfers unavailable",403);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${b.orderId} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:b.orderId}});
 invariant(["PENDING_PAYMENT","CONFIRMED"].includes(o.status)&&b.amount<=o.total-o.cancelledAmount-o.paid+o.refunded,"INVALID_PAYMENT","Order or amount unavailable",409);
 invariant(!(await tx.payment.findFirst({where:{orderId:o.id,status:{in:["PENDING","CREATING","UNCERTAIN"]}}})),"PAYMENT_PENDING","An online payment attempt is pending",409);
 const providerOrder="manual:"+b.reference;
 const p=await tx.payment.create({data:{orderId:o.id,provider:"manual",amount:b.amount,providerOrder,status:"PENDING"}});
 await capture(tx,providerOrder,"manual-payment:"+b.reference,b.amount,o.currency);
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"RECORD",entity:"Payment",entityId:p.id,reason:b.reason,after:json({amount:b.amount,reference:b.reference})}});
 return tx.payment.findUniqueOrThrow({where:{id:p.id}});
 }));
 });
 app.post("/admin/payments/:id/refunds",async req=>{
 const u=await identity(req,"payments.refund"),paymentId=id.parse((req.params as {id:string}).id),b=z.object({amount:z.number().int().positive(),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 const key=z.string().min(10).max(100).parse(req.headers["idempotency-key"]),scope="refund:"+paymentId,fingerprint=createHash("sha256").update(JSON.stringify(b)).digest("hex");
 return ok(await db.$transaction(async tx=>{
 const p=await tx.payment.findUniqueOrThrow({where:{id:paymentId}});
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${p.orderId} FOR UPDATE`;
 const existing=await tx.idempotency.findUnique({where:{scope_key:{scope,key}}});
 if(existing){invariant(existing.fingerprint===fingerprint,"IDEMPOTENCY_CONFLICT","Refund request differs",409);return tx.refund.findUniqueOrThrow({where:{id:existing.resultId}});}
 invariant(p.status==="CAPTURED"&&p.provider===env.PAYMENT_MODE,"INVALID_PAYMENT","Provider capture required",409);
 const prior=await tx.refund.aggregate({where:{paymentId,status:{not:"FAILED"}},_sum:{amount:true}});
 invariant(b.amount<=p.amount-(prior._sum.amount??0),"INVALID_AMOUNT","Refund exceeds remaining captured amount",409);
 const r=await tx.refund.create({data:{paymentId,amount:b.amount,reason:b.reason,status:"REQUESTED"}});
 await tx.idempotency.create({data:{scope,key,fingerprint,resultId:r.id}});
 await tx.order.update({where:{id:p.orderId},data:{refundStatus:"PENDING"}});
 await enqueue(tx,"refund","refund:"+r.id,{refundId:r.id});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"REQUEST",entity:"Refund",entityId:r.id,reason:b.reason,after:json({amount:b.amount})}});return r;
 }));
 });
 app.get("/admin/payments",async req=>{await identity(req,"payments.record");return ok(await db.payment.findMany({take:100,orderBy:{createdAt:"desc"},include:{refunds:true}}));});
 app.post("/admin/payments/:id/manual-refund",async req=>{
 const u=await identity(req,"payments.refund"),pid=id.parse((req.params as {id:string}).id),b=z.object({amount:z.number().int().positive(),reference:z.string().min(3).max(100),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const p=await tx.payment.findUniqueOrThrow({where:{id:pid},include:{order:true}});
 invariant(p.provider==="manual"&&p.status==="CAPTURED"&&p.providerPayment,"INVALID_PAYMENT","Manual captured payment required");
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${p.orderId} FOR UPDATE`;
 const providerId="manual-refund:"+b.reference,existing=await tx.refund.findUnique({where:{providerId}});
 if(existing){invariant(existing.paymentId===pid&&existing.amount===b.amount&&existing.reason===b.reason,"IDEMPOTENCY_CONFLICT","Refund reference reused",409);return existing;}
 const aggregate=await tx.refund.aggregate({where:{paymentId:pid,status:{not:"FAILED"}},_sum:{amount:true}});
 invariant(b.amount<=p.amount-(aggregate._sum.amount??0),"INVALID_AMOUNT","Refund exceeds captured payment");
 const r=await tx.refund.create({data:{paymentId:pid,amount:b.amount,reason:b.reason,status:"REQUESTED"}});
 await applyRefund(tx,r.id,{id:providerId,payment_id:p.providerPayment,amount:b.amount,currency:p.order.currency,status:"processed"});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"RECORD_REFUND",entity:"Refund",entityId:r.id,reason:b.reason,after:json({amount:b.amount,reference:b.reference})}});
 return tx.refund.findUniqueOrThrow({where:{id:r.id}});
 }));
 });
 app.post("/admin/payments/:id/reconcile",async req=>{
 const u=await identity(req,"payments.record"),paymentId=id.parse((req.params as {id:string}).id);
 invariant(await db.payment.findUnique({where:{id:paymentId}}),"NOT_FOUND","Payment unavailable",404);
 await db.$transaction(async tx=>{await enqueue(tx,"reconcilePayment","manual-reconcile:"+paymentId+":"+Math.floor(Date.now()/60000),{paymentId});await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"RECONCILE",entity:"Payment",entityId:paymentId}});});return ok(null);
 });
 await app.register(async webhook=>{
 webhook.removeContentTypeParser("application/json");
 webhook.addContentTypeParser("application/json",{parseAs:"buffer"},(_req,body,done)=>done(null,body));
 webhook.post("/payments/webhook",async req=>{
 invariant(env.PAYMENT_MODE==="razorpay"&&Buffer.isBuffer(req.body)&&env.RAZORPAY_WEBHOOK_SECRET,"INVALID_WEBHOOK","Webhook unavailable",403);
 const sig=z.string().parse(req.headers["x-razorpay-signature"]);
 invariant(validSignature(req.body,sig,env.RAZORPAY_WEBHOOK_SECRET),"INVALID_SIGNATURE","Invalid signature",401);
 const eventId=z.string().min(1).max(150).parse(req.headers["x-razorpay-event-id"]);
 const data=z.object({event:z.string(),payload:z.unknown()}).parse(JSON.parse(req.body.toString("utf8")));
 const payment=data.event==="payment.captured"?z.object({payment:z.object({entity:z.object({id:z.string(),order_id:z.string(),amount:z.number().int().positive(),currency:z.string(),status:z.literal("captured")})})}).parse(data.payload).payment.entity:undefined;
 const external=["refund.processed","refund.failed","refund.created"].includes(data.event)?z.object({refund:z.object({entity:refundResponse})}).parse(data.payload).refund.entity:undefined;
 const fingerprint=createHash("sha256").update(req.body).digest("hex");
 await db.webhook.createMany({data:[{id:eventId,payload:json({event:data.event,fingerprint,payment,refund:external}),status:"RECEIVED"}],skipDuplicates:true});
 const prior=await db.webhook.findUniqueOrThrow({where:{id:eventId}});
 const previous=z.object({fingerprint:z.string().optional()}).passthrough().parse(prior.payload);
 invariant(!previous.fingerprint||previous.fingerprint===fingerprint,"WEBHOOK_CONFLICT","Event identity differs",409);
 await replayWebhook({eventId});
 return ok(null);
 });
 });
}

