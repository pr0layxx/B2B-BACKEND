import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createHmac,timingSafeEqual,randomUUID,createHash } from "node:crypto";
import { db,json,type Tx } from "../core/db.js";
import { env } from "../core/config.js";
import { identity,invariant,ok,id } from "../core/http.js";
import { settings } from "../core/settings.js";
import { enqueue } from "../core/jobs.js";
import { settleReservations } from "./orders.js";
import { roundRatio } from "./pricing.js";
interface ProviderOrder {id:string;amount:number;currency:string}
interface ProviderPayment {id:string;order_id:string;amount:number;currency:string;status:string}
const refundResponse=z.object({id:z.string(),amount:z.number().int().positive(),payment_id:z.string(),currency:z.string(),status:z.enum(["pending","processed","failed"]),receipt:z.string().nullable().optional()});
type ProviderRefund=z.infer<typeof refundResponse>;
interface PaymentAdapter {create(amount:number,currency:string,receipt:string):Promise<ProviderOrder>;fetchPayment?(paymentId:string):Promise<ProviderPayment>;refund(paymentId:string,amount:number,receipt:string):Promise<ProviderRefund>}
class Razorpay implements PaymentAdapter {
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
 await tx.refund.update({where:{id:refundId},data:{providerId:external.id,status}});
 if(status==="PROCESSED"){
 const o=await tx.order.findUniqueOrThrow({where:{id:r.payment.orderId}});
 const total=o.refunded+r.amount;
 invariant(total<=o.paid,"REFUND_MISMATCH","Refund exceeds paid amount",409);
 await tx.order.update({where:{id:o.id},data:{refunded:total,refundStatus:total===o.paid?"FULL":"PARTIAL"}});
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
 const paid=o.paid+amount,s=await settings(),threshold=roundRatio(o.total,s.advanceBps,10000);
 const paymentStatus=paid>=o.total?"PAID":"PARTIAL";
 if(o.status==="CANCELLED"||paid>o.total||(o.status==="PENDING_PAYMENT"&&o.expiresAt<=new Date())){
 if(o.status==="PENDING_PAYMENT")await settleReservations(tx,o.id,false);
 await tx.order.update({where:{id:o.id},data:{paid,paymentStatus,status:"RECONCILIATION"}});
 await tx.orderHistory.create({data:{orderId:o.id,status:"RECONCILIATION",reason:"Late or excess capture; finance review required"}});return;
 }
 const confirmed=o.status==="PENDING_PAYMENT"&&paid>=threshold;
 if(confirmed)await settleReservations(tx,o.id,true);
 await tx.order.update({where:{id:o.id},data:{paid,paymentStatus,status:confirmed?"CONFIRMED":o.status}});
 if(confirmed)await tx.orderHistory.create({data:{orderId:o.id,status:"CONFIRMED"}});
 if(paymentStatus==="PAID")await enqueue(tx,"invoice","invoice:"+o.id,{orderId:o.id});
 const user=await tx.user.findUniqueOrThrow({where:{id:o.userId}});
 await enqueue(tx,"email","capture:"+providerPayment,{to:user.email,template:"payment",variables:{order:o.number,amount:String(amount)}});
}
export async function paymentRoutes(app:FastifyInstance) {
 app.post("/payments/orders",async req=>{
 const u=await identity(req),b=z.object({orderId:id,advance:z.boolean().default(false)}).parse(req.body);
 const s=await settings();
 const p=await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${b.orderId} FOR UPDATE`;
 const o=await tx.order.findFirst({where:{id:b.orderId,userId:u.id}});
 invariant(o&&["PENDING_PAYMENT","CONFIRMED"].includes(o.status),"NOT_FOUND","Payable order not found",404);
 invariant(o.status!=="PENDING_PAYMENT"||o.expiresAt>new Date(),"EXPIRED","Checkout expired",409);
 const outstanding=o.total-o.paid;
 invariant(outstanding>0,"ALREADY_PAID","Order already paid",409);
 const pending=await tx.payment.findFirst({where:{orderId:o.id,status:{in:["CREATING","PENDING"]}}});
 if(pending){invariant(pending.providerOrder,"PAYMENT_PENDING","Payment order creation pending",409);return pending;}
 return tx.payment.create({data:{orderId:o.id,provider:env.PAYMENT_MODE,amount:b.advance&&o.paid===0?Math.max(1,roundRatio(o.total,s.advanceBps,10000)):outstanding,status:"CREATING"}});
 });
 if(p.providerOrder)return ok({id:p.id,providerOrder:p.providerOrder,amount:p.amount,currency:"INR",key:env.RAZORPAY_KEY_ID});
 try{
 const external=await adapter.create(p.amount,"INR",p.id);
 invariant(external.amount===p.amount&&external.currency==="INR","PAYMENT_MISMATCH","Provider amount mismatch",502);
 const row=await db.payment.update({where:{id:p.id},data:{providerOrder:external.id,status:"PENDING"}});
 return ok({id:row.id,providerOrder:row.providerOrder,amount:row.amount,currency:"INR",key:env.RAZORPAY_KEY_ID});
 }catch(error){await db.payment.update({where:{id:p.id},data:{status:"FAILED"}});throw error;}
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
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${b.orderId} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:b.orderId}});
 invariant(["PENDING_PAYMENT","CONFIRMED"].includes(o.status)&&b.amount<=o.total-o.paid,"INVALID_PAYMENT","Order or amount unavailable",409);
 invariant(!(await tx.payment.findFirst({where:{orderId:o.id,status:{in:["PENDING","CREATING"]}}})),"PAYMENT_PENDING","An online payment attempt is pending",409);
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
 await app.register(async webhook=>{
 webhook.removeContentTypeParser("application/json");
 webhook.addContentTypeParser("application/json",{parseAs:"buffer"},(_req,body,done)=>done(null,body));
 webhook.post("/payments/webhook",async req=>{
 invariant(env.PAYMENT_MODE==="razorpay"&&Buffer.isBuffer(req.body)&&env.RAZORPAY_WEBHOOK_SECRET,"INVALID_WEBHOOK","Webhook unavailable",403);
 const sig=z.string().parse(req.headers["x-razorpay-signature"]);
 invariant(validSignature(req.body,sig,env.RAZORPAY_WEBHOOK_SECRET),"INVALID_SIGNATURE","Invalid signature",401);
 const eventId=z.string().min(1).max(150).parse(req.headers["x-razorpay-event-id"]);
 const data=z.object({event:z.string(),payload:z.unknown()}).parse(JSON.parse(req.body.toString("utf8")));
 await db.$transaction(async tx=>{
 const prior=await tx.webhook.findUnique({where:{id:eventId}});if(prior)return;
 await tx.webhook.create({data:{id:eventId,payload:json({event:data.event}),status:"PROCESSED"}});
 if(data.event==="payment.captured"){
 const {payment:{entity:p}}=z.object({payment:z.object({entity:z.object({id:z.string(),order_id:z.string(),amount:z.number().int().positive(),currency:z.string(),status:z.literal("captured")})})}).parse(data.payload);
 await capture(tx,p.order_id,p.id,p.amount,p.currency);
 }
 if(["refund.processed","refund.failed","refund.created"].includes(data.event)){
 const external=z.object({refund:z.object({entity:refundResponse})}).parse(data.payload).refund.entity;
 const refund=await tx.refund.findFirst({where:{OR:[{providerId:external.id},...(external.receipt?[{id:external.receipt}]:[])]}});
 invariant(refund,"REFUND_UNKNOWN","Refund needs reconciliation",409);await applyRefund(tx,refund.id,external);
 }
 });return ok(null);
 });
 });
}

