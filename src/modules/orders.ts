import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { randomUUID,createHash } from "node:crypto";
import { db,json,type Tx } from "../core/db.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { settings,type Settings } from "../core/settings.js";
import { selection,validateQuantity,priceFor,tax,exact,roundRatio } from "./pricing.js";
import { enqueue } from "../core/jobs.js";
import { customPricing,customSelection,negotiatedCustom } from "./customisations.js";
type Selection=z.infer<typeof selection>;
const shippingMethod=z.enum(["DELIVERY","PICKUP"]).default("DELIVERY");
export const negotiatedLine=z.object({variantId:id,quantity:z.number().int().positive().max(100000),unitPrice:z.number().int().min(0).max(1000000000)}).strict();
export const quoteOffer=z.object({revision:z.number().int().positive(),terms:z.string().min(1).max(10000),items:z.array(negotiatedLine).min(1).max(250).refine(items=>new Set(items.map(x=>x.variantId)).size===items.length),customisations:customSelection,customPrices:z.array(negotiatedCustom).max(100).default([]),expiresAt:z.coerce.date()}).strict();
export function shippingCost(s:Settings,stateCode:string,postalCode:string|undefined,method:string,subtotal:number,quantity:number,weight:number){
 const rule=[...s.shippingRules].sort((a,b)=>a.priority-b.priority).find(r=>(method==="PICKUP"?r.method==="PICKUP":r.method!=="PICKUP")&&(!r.states.length||r.states.includes(stateCode))&&(!r.postalPrefixes.length||r.postalPrefixes.some(p=>postalCode?.startsWith(p))));
 invariant(rule?.method!=="BLOCK"&&(method!=="PICKUP"||rule),"SHIPPING_UNAVAILABLE","Delivery method unavailable for this address",409);
 if(!rule)return {amount:s.freeShippingMinor!==null&&subtotal>=s.freeShippingMinor?0:s.shippingMinor,taxBps:s.shippingTaxBps,rule:"DEFAULT"};
 const units=rule.method==="WEIGHT"?Math.ceil(weight/1000):rule.method==="QUANTITY"?quantity:0;
 return {amount:rule.freeAbove!==null&&subtotal>=rule.freeAbove?0:exact(rule.baseMinor+rule.unitMinor*units),taxBps:rule.taxBps,rule:rule.name};
}
export async function calculate(tx:Tx,userId:string,requested:Selection,stateCode:string,productId?:string,custom:z.infer<typeof customSelection>=[],options:{postalCode?:string;method?:string;negotiated?:z.infer<typeof negotiatedLine>[];customPrices?:z.infer<typeof negotiatedCustom>[]}={}) {
 const s=await settings();
 const now=new Date();
 const variants=await tx.variant.findMany({where:{id:{in:requested.map(i=>i.variantId)}},include:{product:{include:{slabs:true,customerPrices:{where:{userId}},promotions:{where:{active:true,startsAt:{lte:now},endsAt:{gt:now}},orderBy:{unitPrice:"asc"}}}}}});
 const groups=new Map<string,number>();
 for(const i of requested) {
 const v=variants.find(v=>v.id===i.variantId);
 invariant(v&&v.active&&v.product.status==="ACTIVE"&&(!productId||v.productId===productId),"INVALID_VARIANT","Variant unavailable");
 const p=v.product;const key=p.aggregation==="VARIANT"?v.id:p.aggregation==="COLOUR"?p.id+":"+v.colour:p.id;
 groups.set(key,(groups.get(key)??0)+i.quantity);
 }
 const lines=requested.map(i=>{
 const v=variants.find(v=>v.id===i.variantId)!;const p=v.product;
 const key=p.aggregation==="VARIANT"?v.id:p.aggregation==="COLOUR"?p.id+":"+v.colour:p.id;
 const qty=groups.get(key)!;validateQuantity(qty,p.moq,p.maxQty,p.increment);
 invariant(i.quantity>=v.moq,"MOQ","Variant MOQ not met");
 invariant(p.madeToOrder||v.stock-v.reserved-v.damaged>=i.quantity,"INSUFFICIENT_STOCK","Requested quantity unavailable",409);
 const slab=priceFor(p.slabs,qty),promotion=p.promotions.find(x=>x.minimum<=qty&&x.unitPrice<slab.unitPrice),negotiated=options.negotiated?.find(x=>x.variantId===v.id&&x.quantity===i.quantity);
 const unitPrice=exact(negotiated?negotiated.unitPrice:(p.customerPrices[0]?.unitPrice??promotion?.unitPrice??slab.unitPrice)+v.adjustment);
 const t=tax(exact(i.quantity*unitPrice),p.taxBps,p.taxInclusive,stateCode===s.stateCode);
 return {variantId:v.id,productId:p.id,quantity:i.quantity,unitPrice,weightGrams:v.weightGrams,madeToOrder:p.madeToOrder,leadDays:p.leadDays,subtotal:t.net,tax:t.tax,snapshot:{name:p.name,sku:v.sku,attributes:v.attributes,hsn:p.hsn,slab,adjustment:v.adjustment,priceSource:negotiated?"QUOTATION":p.customerPrices.length?"CUSTOMER":promotion?"PROMOTION":"SLAB",promotionId:promotion?.id,taxBps:p.taxBps,taxInclusive:p.taxInclusive,tax:t}};
 });
 const customisations=await customPricing(tx,custom,lines,stateCode===s.stateCode,options.customPrices);
 const subtotal=exact(lines.reduce((a,v)=>a+v.subtotal,0)+customisations.reduce((a,v)=>a+v.amount,0));
 const quantity=requested.reduce((a,i)=>a+i.quantity,0);
 const shippingQuote=shippingCost(s,stateCode,options.postalCode,options.method??"DELIVERY",subtotal,quantity,lines.reduce((a,l)=>a+l.weightGrams*l.quantity,0));
 const shipping=shippingQuote.amount;
 const shippingTax=tax(shipping,shippingQuote.taxBps,false,stateCode===s.stateCode);
 const taxTotal=exact(lines.reduce((a,l)=>a+l.tax,shippingTax.tax)+customisations.reduce((a,l)=>a+l.tax,0));
 return {lines,customisations,quantity,subtotal,shipping,shippingRule:shippingQuote.rule,tax:taxTotal,total:exact(subtotal+shipping+taxTotal),currency:s.currency,shippingTax,leadDays:Math.max(...lines.map(l=>l.leadDays),...customisations.map(c=>c.leadDays))};
}
export const address=z.object({name:z.string().min(1).max(100),line1:z.string().min(1).max(200),line2:z.string().max(200).optional(),city:z.string().min(1).max(100),stateCode:z.string().regex(/^\d{2}$/),postalCode:z.string().regex(/^\d{6}$/),country:z.literal("IN").default("IN")}).strict();
export const checkout=z.object({items:selection,customisations:customSelection,billingId:id,shippingId:id,expectedTotal:z.number().int().min(0),notes:z.string().max(2000).optional(),shippingMethod}).strict();
export async function createOrder(userId:string,source:string,key:string,b:z.infer<typeof checkout>,quotationId?:string) {
 const s=await settings(true),scope="checkout:"+userId,fingerprint=createHash("sha256").update(JSON.stringify({source,b,quotationId})).digest("hex");
 try{return await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM User WHERE id=${userId} FOR UPDATE`;
 const existing=await tx.idempotency.findUnique({where:{scope_key:{scope,key}}});
 if(existing){invariant(existing.fingerprint===fingerprint,"IDEMPOTENCY_CONFLICT","Key reused with different request",409);return tx.order.findUniqueOrThrow({where:{id:existing.resultId},include:{items:true}});}
 const user=await tx.user.findUniqueOrThrow({where:{id:userId},include:{business:true}});
 invariant(user.status==="ACTIVE"&&(!["ONLINE","QUOTATION"].includes(source)||!s.requireVerification||user.verifiedAt)&&(!s.requireApproval||user.business?.verified)&&(!s.requireGstin||user.business?.gstin),"CUSTOMER_INELIGIBLE","Customer verification required",403);
 const [billing,shipping]=await Promise.all([tx.address.findFirst({where:{id:b.billingId,userId}}),tx.address.findFirst({where:{id:b.shippingId,userId}})]);
 invariant(billing&&shipping,"INVALID_ADDRESS","Address not owned by customer");
 let negotiated:z.infer<typeof negotiatedLine>[]|undefined;
 let customPrices:z.infer<typeof negotiatedCustom>[]|undefined;
 if(quotationId){
 await tx.$queryRaw`SELECT id FROM Quotation WHERE id=${quotationId} FOR UPDATE`;
 const q=await tx.quotation.findFirst({where:{id:quotationId,userId,status:"ACCEPTED",expiresAt:{gt:new Date()},orderId:null}});
 invariant(q,"QUOTATION_UNAVAILABLE","Accepted quotation expired or already converted",409);
 const offer=quoteOffer.parse(q.details);
 invariant(JSON.stringify(b.items)===JSON.stringify(offer.items.map(({variantId,quantity})=>({variantId,quantity})))&&JSON.stringify(b.customisations)===JSON.stringify(offer.customisations),"QUOTATION_CHANGED","Quotation selection differs",409);
 negotiated=offer.items;
 customPrices=offer.customPrices;
 }
 // Lock variants before inserting order-item foreign keys, avoiding shared-to-exclusive lock upgrades.
 for(const variantId of b.items.map(i=>i.variantId).sort())await tx.$queryRaw`SELECT id FROM Variant WHERE id=${variantId} FOR UPDATE`;
 const quoted=await calculate(tx,userId,b.items,shipping.stateCode,undefined,b.customisations,{postalCode:shipping.postalCode,method:b.shippingMethod,negotiated,customPrices});
 invariant(quoted.total===b.expectedTotal,"PRICE_CHANGED","Checkout amount changed",409);
 invariant(quoted.total>0,"INVALID_TOTAL","Order payable amount must be positive",409);
 const orderId=randomUUID(),expiry=new Date(Date.now()+s.reservationMinutes*60000);
 await tx.idempotency.create({data:{scope,key,fingerprint,resultId:orderId}});
 const order=await tx.order.create({data:{id:orderId,number:"CZ-"+orderId.toUpperCase(),userId,source,subtotal:quoted.subtotal,shipping:quoted.shipping,tax:quoted.tax,total:quoted.total,advanceBps:s.advanceBps,currency:quoted.currency,billing:json({...billing,gstin:user.business?.gstin}),shippingAddress:json(shipping),taxSnapshot:json({shipping:quoted.shippingTax,shippingRule:quoted.shippingRule,shippingMethod:b.shippingMethod,companyState:s.stateCode,company:s.brand,gstin:s.gstin,address:s.companyAddress}),expiresAt:expiry,notes:b.notes,productionStatus:quoted.lines.some(l=>l.madeToOrder)||quoted.customisations.length?"PENDING":"NOT_REQUIRED"}});
 if(quotationId)await tx.quotation.update({where:{id:quotationId},data:{status:"CONVERTED",orderId}});
 for(const c of quoted.customisations)await tx.orderCustomisation.create({data:{orderId,serviceId:c.serviceId,variantId:c.variantId,quantity:c.quantity,amount:c.amount,tax:c.tax,snapshot:json(c.snapshot),status:c.status}});
 for(const l of [...quoted.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId))){
 const item=await tx.orderItem.create({data:{orderId,variantId:l.variantId,quantity:l.quantity,unitPrice:l.unitPrice,subtotal:l.subtotal,tax:l.tax,snapshot:json({...l.snapshot,madeToOrder:l.madeToOrder})}});
 if(!l.madeToOrder){
 const count=await tx.$executeRaw`UPDATE Variant SET reserved=reserved+${l.quantity} WHERE id=${l.variantId} AND active=true AND stock-damaged-reserved>=${l.quantity}`;
 invariant(count,"INSUFFICIENT_STOCK","Stock changed during checkout",409);
 await tx.reservation.create({data:{orderId,itemId:item.id,variantId:l.variantId,quantity:l.quantity,expiresAt:expiry}});
 await tx.movement.create({data:{variantId:l.variantId,delta:0,reservedDelta:l.quantity,reason:"CHECKOUT",reference:orderId}});
 }
 }
 await tx.orderHistory.create({data:{orderId,status:"PENDING_PAYMENT"}});
 await tx.cartItem.deleteMany({where:{userId,variantId:{in:b.items.map(i=>i.variantId)}}});
 return tx.order.findUniqueOrThrow({where:{id:order.id},include:{items:true}});
 },{isolationLevel:Prisma.TransactionIsolationLevel.ReadCommitted});}
 catch(error){if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==="P2002"){
 const existing=await db.idempotency.findUnique({where:{scope_key:{scope,key}}});if(existing){invariant(existing.fingerprint===fingerprint,"IDEMPOTENCY_CONFLICT","Key reused",409);return db.order.findUniqueOrThrow({where:{id:existing.resultId},include:{items:true}});}
 }throw error;}
}
export async function settleReservations(tx:Tx,orderId:string,consume:boolean) {
 const rows=await tx.reservation.findMany({where:{orderId,status:"HELD"},orderBy:{variantId:"asc"}});
 for(const row of rows){
 const n=await tx.reservation.updateMany({where:{id:row.id,status:"HELD"},data:{status:consume?"CONSUMED":"RELEASED"}});
 if(!n.count)continue;
 const count=await tx.$executeRaw`UPDATE Variant SET reserved=reserved-${row.quantity},stock=stock-${consume?row.quantity:0} WHERE id=${row.variantId} AND reserved>=${row.quantity} AND stock>=${consume?row.quantity:0}`;
 invariant(count,"INVENTORY_CONFLICT","Reservation inconsistency",409);
 await tx.movement.create({data:{variantId:row.variantId,delta:consume?-row.quantity:0,reservedDelta:-row.quantity,reason:consume?"PAYMENT":"RELEASE",reference:orderId}});
 }
}
export async function expireOrders(){
 const rows=await db.order.findMany({where:{status:"PENDING_PAYMENT",expiresAt:{lt:new Date()}},select:{id:true},take:100});
 for(const row of rows)await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${row.id} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:row.id}});
 if(o.status!=="PENDING_PAYMENT"||o.expiresAt>=new Date())return;
 const status=o.paid>o.refunded?"RECONCILIATION":"CANCELLED";
 await tx.order.update({where:{id:row.id},data:{status,refundStatus:status==="RECONCILIATION"?"REVIEW":o.refundStatus}});
 await settleReservations(tx,row.id,false);await tx.orderHistory.create({data:{orderId:row.id,status,reason:"Reservation expired"}});
 });
 await db.guestCart.deleteMany({where:{expiresAt:{lt:new Date()}}});
}
export async function cancelItems(tx:Tx,orderId:string,actorId:string,requestId:string,b:{items:{itemId:string;quantity:number}[];reason:string;productionDisposition?:"RESTOCK"|"SCRAP"},key:string){
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${orderId} FOR UPDATE`;
 const scope="cancel:"+orderId,fingerprint=createHash("sha256").update(JSON.stringify(b)).digest("hex"),prior=await tx.idempotency.findUnique({where:{scope_key:{scope,key}}});
 if(prior){invariant(prior.fingerprint===fingerprint,"IDEMPOTENCY_CONFLICT","Cancellation request differs",409);return tx.cancellation.findUniqueOrThrow({where:{id:prior.resultId}});}
 const order=await tx.order.findUniqueOrThrow({where:{id:orderId},include:{items:true,customisations:true,reservations:true}});
 invariant(["PENDING_PAYMENT","CONFIRMED"].includes(order.status),"INVALID_TRANSITION","Order cannot be cancelled",409);
 const producing=!["NOT_REQUIRED","PENDING"].includes(order.productionStatus);
 invariant(!producing||b.productionDisposition,"PRODUCTION_REVIEW","Production disposition required",409);
 invariant(new Set(b.items.map(i=>i.itemId)).size===b.items.length,"INVALID_QUANTITY","Duplicate item");
 let subtotal=0,cgst=0,sgst=0,igst=0;
 const snapshot=z.object({tax:z.object({cgst:z.number().int(),sgst:z.number().int(),igst:z.number().int()})});
 for(const request of [...b.items].sort((a,b)=>a.itemId.localeCompare(b.itemId))){
 const i=order.items.find(i=>i.id===request.itemId);
 invariant(i&&request.quantity<=i.quantity-i.cancelled-i.dispatched,"INVALID_QUANTITY","Cancellation exceeds unshipped quantity",409);
 const before=i.quantity-i.cancelled,after=before-request.quantity;
 const c=order.customisations.filter(c=>c.variantId===i.variantId);
 invariant(!c.length||after===0,"INVALID_QUANTITY","Customised lines must be cancelled in full",409);
 const removed=(value:number)=>roundRatio(value,before,i.quantity)-roundRatio(value,after,i.quantity);
 const t=snapshot.parse(i.snapshot).tax;
 subtotal+=removed(i.subtotal);cgst+=removed(t.cgst);sgst+=removed(t.sgst);igst+=removed(t.igst);
 if(c.length)for(const custom of c){const ct=snapshot.parse(custom.snapshot).tax;subtotal+=custom.amount;cgst+=ct.cgst;sgst+=ct.sgst;igst+=ct.igst;await tx.orderCustomisation.update({where:{id:custom.id},data:{status:"CANCELLED"}});}
 await tx.orderItem.update({where:{id:i.id},data:{cancelled:{increment:request.quantity}}});
 const reservation=order.reservations.find(r=>r.itemId===i.id&&["HELD","CONSUMED"].includes(r.status));
 if(reservation){
 invariant(reservation.quantity>=request.quantity,"INVENTORY_CONFLICT","Reservation quantity inconsistent",409);
 const held=reservation.status==="HELD",restock=!held&&(!producing||b.productionDisposition==="RESTOCK");
 if(held||restock){
 const n=await tx.$executeRaw`UPDATE Variant SET reserved=reserved-${held?request.quantity:0},stock=stock+${restock?request.quantity:0} WHERE id=${i.variantId} AND reserved>=${held?request.quantity:0} AND stock<=${2147483647-(restock?request.quantity:0)}`;
 invariant(n,"INVENTORY_CONFLICT","Stock cancellation conflict",409);}
 await tx.reservation.update({where:{id:reservation.id},data:reservation.quantity===request.quantity?{status:held?"RELEASED":restock?"RESTORED":"SCRAPPED"}:{quantity:{decrement:request.quantity}}});
 await tx.movement.create({data:{variantId:i.variantId,delta:restock?request.quantity:0,reservedDelta:held?-request.quantity:0,reason:"PARTIAL_CANCEL",actorId,reference:orderId}});
 }
 }
 const remaining=await tx.orderItem.findMany({where:{orderId}}),allCancelled=remaining.every(i=>i.cancelled===i.quantity);
 if(allCancelled){const st=z.object({shipping:z.object({cgst:z.number().int(),sgst:z.number().int(),igst:z.number().int()})}).parse(order.taxSnapshot).shipping;subtotal+=order.shipping;cgst+=st.cgst;sgst+=st.sgst;igst+=st.igst;}
 const amount=exact(subtotal+cgst+sgst+igst),cancelledAmount=exact(order.cancelledAmount+amount),effective=order.total-cancelledAmount;
 invariant(effective>=0,"INVALID_AMOUNT","Cancellation exceeds order total");
 const net=order.paid-order.refunded;
 const row=await tx.cancellation.create({data:{orderId,items:json({items:b.items,subtotal,cgst,sgst,igst,productionDisposition:b.productionDisposition}),amount,reason:b.reason,actorId}});
 await tx.idempotency.create({data:{scope,key,fingerprint,resultId:row.id}});
 const confirmed=!allCancelled&&order.status==="PENDING_PAYMENT"&&net>=Math.max(1,roundRatio(effective,order.advanceBps,10000));
 if(confirmed)await settleReservations(tx,orderId,true);
 const paymentStatus=net>=effective&&effective>0?"PAID":net>0?"PARTIAL":"UNPAID";
 await tx.order.update({where:{id:orderId},data:{cancelledAmount,status:allCancelled?"CANCELLED":confirmed?"CONFIRMED":order.status,productionStatus:allCancelled&&producing?"CANCELLED":order.productionStatus,paymentStatus,refundStatus:net>effective?"REVIEW":order.refundStatus}});
 if(confirmed)await tx.orderHistory.create({data:{orderId,status:"CONFIRMED",reason:"Advance threshold met after cancellation"}});
 if(!allCancelled&&paymentStatus==="PAID"&&["NOT_REQUIRED","COMPLETE"].includes(order.productionStatus))await enqueue(tx,"invoice","invoice:"+orderId,{orderId,type:"TAX_INVOICE"});
 if(allCancelled&&producing)await tx.productionJob.updateMany({where:{orderId},data:{status:"CANCELLED",completedAt:new Date()}});
 await tx.orderHistory.create({data:{orderId,status:allCancelled?"CANCELLED":"PARTIAL_CANCELLED",reason:b.reason}});
 await tx.audit.create({data:{actorId,requestId,action:"CANCEL_ITEMS",entity:"Order",entityId:orderId,reason:b.reason,after:json({amount,cancelledAmount,refundDue:Math.max(0,net-effective)})}});
 return row;
}
export async function commerceRoutes(app:FastifyInstance) {
 app.get("/businesses/me",async req=>{const u=await identity(req);return ok(await db.business.findUnique({where:{userId:u.id}}));});
 app.put("/businesses/me",async req=>{const u=await identity(req),b=z.object({name:z.string().min(1).max(150),phone:z.string().max(30).optional(),gstin:z.string().regex(/^[A-Z0-9]{15}$/).optional(),type:z.string().max(100).optional(),website:z.string().url().optional()}).strict().parse(req.body);return ok(await db.business.upsert({where:{userId:u.id},create:{...b,userId:u.id},update:{...b,verified:false}}));});
 app.get("/businesses/addresses",async req=>{const u=await identity(req);return ok(await db.address.findMany({where:{userId:u.id},...pageArgs(page.parse(req.query))}));});
 app.post("/businesses/addresses",async req=>{const u=await identity(req);return ok(await db.address.create({data:{...address.parse(req.body),userId:u.id}}));});
 app.post("/admin/customers/:id/addresses",async req=>{await identity(req,"customers.manage");return ok(await db.address.create({data:{...address.parse(req.body),userId:id.parse((req.params as {id:string}).id)}}));});
 app.put("/businesses/addresses/:id",async req=>{const u=await identity(req);const n=await db.address.updateMany({where:{id:id.parse((req.params as {id:string}).id),userId:u.id},data:address.parse(req.body)});invariant(n.count,"NOT_FOUND","Address not found",404);return ok(null);});
 app.delete("/businesses/addresses/:id",async req=>{const u=await identity(req);await db.address.deleteMany({where:{id:id.parse((req.params as {id:string}).id),userId:u.id}});return ok(null);});
 app.get("/cart",async req=>{const u=await identity(req);return ok(await db.cartItem.findMany({where:{userId:u.id},take:250,include:{variant:{select:{sku:true,attributes:true,productId:true}}}}));});
 app.put("/cart",async req=>{
 const u=await identity(req),items=selection.parse(req.body);
 await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM User WHERE id=${u.id} FOR UPDATE`;
 const existing=await tx.cartItem.count({where:{userId:u.id,variantId:{notIn:items.map(i=>i.variantId)}}});
 invariant(existing+items.length<=250,"CART_LIMIT","Cart exceeds item limit",409);
 for(const item of items){const v=await tx.variant.findFirst({where:{id:item.variantId,active:true,product:{status:"ACTIVE"}}});invariant(v,"INVALID_VARIANT","Variant unavailable");await tx.cartItem.upsert({where:{userId_variantId:{userId:u.id,variantId:item.variantId}},create:{...item,userId:u.id},update:{quantity:item.quantity}});}
 });return ok(null);
 });
 app.delete("/cart/:id",async req=>{const u=await identity(req);await db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM User WHERE id=${u.id} FOR UPDATE`;await tx.cartItem.deleteMany({where:{userId:u.id,variantId:id.parse((req.params as {id:string}).id)}});});return ok(null);});
 app.delete("/cart",async req=>{const u=await identity(req);await db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM User WHERE id=${u.id} FOR UPDATE`;await tx.cartItem.deleteMany({where:{userId:u.id}});});return ok(null);});
 app.post("/checkout/price",async req=>{const u=await identity(req),b=z.object({items:selection,customisations:customSelection,stateCode:z.string().regex(/^\d{2}$/),postalCode:z.string().regex(/^\d{6}$/).optional(),shippingMethod}).parse(req.body);return ok(await calculate(db,u.id,b.items,b.stateCode,undefined,b.customisations,{postalCode:b.postalCode,method:b.shippingMethod}));});
 app.post("/checkout",async req=>{const u=await identity(req);return ok(await createOrder(u.id,"ONLINE",z.string().min(8).max(120).parse(req.headers["idempotency-key"]),checkout.parse(req.body)));});
 app.post("/admin/orders",async req=>{await identity(req,"orders.create");const {userId,source,...b}=checkout.extend({userId:id,source:z.enum(["MANUAL","PHONE","WHATSAPP","SAMPLE"])}).parse(req.body);return ok(await createOrder(userId,source,z.string().min(8).max(120).parse(req.headers["idempotency-key"]),b));});
 app.get("/orders",async req=>{const u=await identity(req);return ok(await db.order.findMany({where:{userId:u.id},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/orders/:id",async req=>{const u=await identity(req),o=await db.order.findFirst({where:{id:id.parse((req.params as {id:string}).id),userId:u.id},include:{items:true,history:true,shipments:true,invoices:{select:{id:true,number:true,type:true}}}});invariant(o,"NOT_FOUND","Order not found",404);return ok(o);});
 app.get("/admin/orders",async req=>{await identity(req,"orders.view");const q=page.extend({status:z.string().max(40).optional(),paymentStatus:z.string().max(40).optional(),userId:id.optional(),q:z.string().max(100).optional()}).parse(req.query);return ok(await db.order.findMany({where:{status:q.status,paymentStatus:q.paymentStatus,userId:q.userId,number:q.q?{contains:q.q}:undefined},...pageArgs(q),orderBy:{createdAt:"desc"}}));});
 app.get("/admin/orders/:id",async req=>{await identity(req,"orders.view");return ok(await db.order.findUniqueOrThrow({where:{id:id.parse((req.params as {id:string}).id)},include:{items:true,payments:{include:{refunds:true}},history:true,shipments:true,invoices:true,customisations:{include:{revisions:true}},cancellations:true,production:true}}));});
 app.post("/admin/orders/:id/cancel",async req=>{
 const u=await identity(req,"orders.cancel"),oid=id.parse((req.params as {id:string}).id),{reason}=z.object({reason:z.string().min(3).max(500)}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:oid},include:{items:true}});
 if(o.status==="CANCELLED")return o;
 invariant((o.status==="PENDING_PAYMENT"&&o.paid===0)||(o.status==="CONFIRMED"&&o.paid===o.refunded&&o.fulfilmentStatus==="PENDING"&&["PENDING","NOT_REQUIRED"].includes(o.productionStatus)),"INVALID_TRANSITION","Order requires finance or production review before cancellation",409);
 await cancelItems(tx,oid,u.id,req.id,{reason,items:o.items.filter(i=>i.quantity>i.cancelled).map(i=>({itemId:i.id,quantity:i.quantity-i.cancelled}))},"legacy-full-cancel");
 return tx.order.findUniqueOrThrow({where:{id:oid}});
 }));
 });
 app.post("/admin/orders/:id/cancellations",async req=>{
 const u=await identity(req,"orders.cancel"),oid=id.parse((req.params as {id:string}).id),key=z.string().min(8).max(120).parse(req.headers["idempotency-key"]);
 const b=z.object({items:z.array(z.object({itemId:id,quantity:z.number().int().positive().max(100000)})).min(1).max(250),reason:z.string().min(3).max(500),productionDisposition:z.enum(["RESTOCK","SCRAP"]).optional()}).strict().parse(req.body);
 return ok(await db.$transaction(tx=>cancelItems(tx,oid,u.id,req.id,b,key)));
 });
 app.post("/admin/orders/:id/reconcile",async req=>{
 const u=await identity(req,"payments.record"),oid=id.parse((req.params as {id:string}).id),b=z.object({action:z.enum(["RESUME","CANCEL_REFUNDED"]),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:oid},include:{reservations:{orderBy:{variantId:"asc"}},items:true}});
 invariant(o.status==="RECONCILIATION"&&o.fulfilmentStatus==="PENDING"&&["PENDING","NOT_REQUIRED"].includes(o.productionStatus),"INVALID_TRANSITION","Order requires manual fulfilment review",409);
 const net=o.paid-o.refunded,effective=o.total-o.cancelledAmount;
 invariant(b.action==="RESUME"?net>=Math.max(1,roundRatio(effective,o.advanceBps,10000))&&net<=effective:net===0,"FINANCIAL_REVIEW","Captured balance must be reconciled first",409);
 if(b.action==="RESUME"){
 for(const r of o.reservations)if(r.status==="RELEASED"){
 const i=o.items.find(i=>i.id===r.itemId);invariant(i,"INVENTORY_CONFLICT","Order line unavailable",409);
 const quantity=i.quantity-i.cancelled;
 if(!quantity)continue;
 const n=await tx.$executeRaw`UPDATE Variant SET stock=stock-${quantity} WHERE id=${r.variantId} AND active=true AND stock-damaged-reserved>=${quantity}`;
 invariant(n,"INSUFFICIENT_STOCK","Inventory no longer available",409);
 await tx.reservation.update({where:{id:r.id},data:{status:"CONSUMED",quantity}});
 await tx.movement.create({data:{variantId:r.variantId,delta:-quantity,reservedDelta:0,reason:"RECONCILE",actorId:u.id,reference:oid}});
 }
 await settleReservations(tx,oid,true);
 const paymentStatus=net===effective?"PAID":"PARTIAL";
 await tx.order.update({where:{id:oid},data:{status:"CONFIRMED",paymentStatus,refundStatus:o.refunded?"PARTIAL":"NONE"}});
 if(paymentStatus==="PAID"&&o.productionStatus==="NOT_REQUIRED")await enqueue(tx,"invoice","invoice:"+oid,{orderId:oid,type:"TAX_INVOICE"});
 }else{
 await tx.order.update({where:{id:oid},data:{status:"CONFIRMED"}});
 const remaining=o.items.filter(i=>i.quantity>i.cancelled).map(i=>({itemId:i.id,quantity:i.quantity-i.cancelled}));
 if(remaining.length)await cancelItems(tx,oid,u.id,req.id,{items:remaining,reason:b.reason},"reconcile-cancel");
 else await tx.order.update({where:{id:oid},data:{status:"CANCELLED"}});
 }
 await tx.orderHistory.create({data:{orderId:oid,status:b.action==="RESUME"?"CONFIRMED":"CANCELLED",reason:b.reason}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:b.action,entity:"Order",entityId:oid,reason:b.reason}});
 return tx.order.findUniqueOrThrow({where:{id:oid}});
 }));
 });
 app.post("/admin/orders/:id/shipments",async req=>{
 await identity(req,"orders.fulfil");const oid=id.parse((req.params as {id:string}).id);
 const b=z.object({courier:z.string().min(1).max(100),awb:z.string().min(1).max(100),items:z.array(z.object({itemId:id,quantity:z.number().int().positive()})).min(1).max(250)}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:oid},include:{items:true}});
 invariant(o.status==="CONFIRMED"&&o.paymentStatus==="PAID"&&o.paid-o.refunded===o.total-o.cancelledAmount&&!["PENDING","REVIEW","FULL"].includes(o.refundStatus)&&["NOT_REQUIRED","COMPLETE"].includes(o.productionStatus),"INVALID_TRANSITION","Order is not ready to dispatch",409);
 invariant(await tx.invoice.findFirst({where:{orderId:oid,type:"TAX_INVOICE",path:{not:null}}}),"INVOICE_REQUIRED","Tax invoice must be generated before dispatch",409);
 for(const item of b.items){const n=await tx.$executeRaw`UPDATE OrderItem SET dispatched=dispatched+${item.quantity} WHERE id=${item.itemId} AND orderId=${oid} AND quantity-cancelled-dispatched>=${item.quantity}`;invariant(n,"INVALID_QUANTITY","Shipment quantity exceeds remaining units");}
 const shipment=await tx.shipment.create({data:{orderId:oid,courier:b.courier,awb:b.awb,items:json(b.items),status:"DISPATCHED"}});
 const remaining=await tx.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) n FROM OrderItem WHERE orderId=${oid} AND dispatched+cancelled<quantity`;
 await tx.order.update({where:{id:oid},data:{fulfilmentStatus:Number(remaining[0]?.n??1)?"PARTIAL":"DISPATCHED"}});
 await enqueue(tx,"email","shipment:"+shipment.id,{to:(await tx.user.findUniqueOrThrow({where:{id:o.userId}})).email,template:"shipment",variables:{awb:b.awb,order:o.number}});return shipment;
 }));
 });
 app.patch("/admin/shipments/:id",async req=>{
 await identity(req,"orders.fulfil");
 const sid=id.parse((req.params as {id:string}).id),{status}=z.object({status:z.enum(["DELIVERED","RTO"])}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const shipment=await tx.shipment.findUniqueOrThrow({where:{id:sid}});
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${shipment.orderId} FOR UPDATE`;
 const n=await tx.shipment.updateMany({where:{id:sid,status:"DISPATCHED"},data:{status}});
 invariant(n.count,"INVALID_TRANSITION","Shipment is not dispatched",409);
 const pending=await tx.shipment.count({where:{orderId:shipment.orderId,status:{not:"DELIVERED"}}});
 const order=await tx.order.findUniqueOrThrow({where:{id:shipment.orderId}});
 if(status==="RTO")await tx.order.update({where:{id:order.id},data:{fulfilmentStatus:"RTO"}});
 else if(!pending&&order.fulfilmentStatus==="DISPATCHED"){await tx.order.update({where:{id:order.id},data:{fulfilmentStatus:"DELIVERED",status:"COMPLETED"}});await tx.orderHistory.create({data:{orderId:order.id,status:"COMPLETED"}});}
 return tx.shipment.findUniqueOrThrow({where:{id:sid}});
 }));
 });
}

