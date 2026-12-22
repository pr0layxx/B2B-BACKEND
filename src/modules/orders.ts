import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { randomUUID,createHash } from "node:crypto";
import { db,json,type Tx } from "../core/db.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { settings } from "../core/settings.js";
import { selection,validateQuantity,priceFor,tax,exact } from "./pricing.js";
import { enqueue } from "../core/jobs.js";
import { customPricing,customSelection } from "./customisations.js";
type Selection=z.infer<typeof selection>;
export async function calculate(tx:Tx,userId:string,requested:Selection,stateCode:string,productId?:string,custom:z.infer<typeof customSelection>=[]) {
 const s=await settings();
 const variants=await tx.variant.findMany({where:{id:{in:requested.map(i=>i.variantId)}},include:{product:{include:{slabs:true,customerPrices:{where:{userId}}}}}});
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
 const slab=priceFor(p.slabs,qty),unitPrice=exact((p.customerPrices[0]?.unitPrice??slab.unitPrice)+v.adjustment);
 const t=tax(exact(i.quantity*unitPrice),p.taxBps,p.taxInclusive,stateCode===s.stateCode);
 return {variantId:v.id,productId:p.id,quantity:i.quantity,unitPrice,subtotal:t.net,tax:t.tax,madeToOrder:p.madeToOrder,leadDays:p.leadDays,snapshot:{name:p.name,sku:v.sku,attributes:v.attributes,hsn:p.hsn,slab,adjustment:v.adjustment,tax:t}};
 });
 const customisations=await customPricing(tx,custom,lines,stateCode===s.stateCode);
 const subtotal=exact(lines.reduce((a,v)=>a+v.subtotal,0)+customisations.reduce((a,v)=>a+v.amount,0));
 const shipping=s.freeShippingMinor!==null&&subtotal>=s.freeShippingMinor?0:s.shippingMinor;
 const shippingTax=tax(shipping,s.shippingTaxBps,false,stateCode===s.stateCode);
 const taxTotal=exact(lines.reduce((a,l)=>a+l.tax,shippingTax.tax)+customisations.reduce((a,l)=>a+l.tax,0));
 return {lines,customisations,quantity:requested.reduce((a,i)=>a+i.quantity,0),subtotal,shipping,tax:taxTotal,total:exact(subtotal+shipping+taxTotal),currency:s.currency,shippingTax,leadDays:Math.max(...lines.map(l=>l.leadDays),...customisations.map(c=>c.leadDays))};
}
const address=z.object({name:z.string().min(1).max(100),line1:z.string().min(1).max(200),line2:z.string().max(200).optional(),city:z.string().min(1).max(100),stateCode:z.string().regex(/^\d{2}$/),postalCode:z.string().regex(/^\d{6}$/),country:z.literal("IN").default("IN")}).strict();
const checkout=z.object({items:selection,customisations:customSelection,billingId:id,shippingId:id,expectedTotal:z.number().int().min(0),notes:z.string().max(2000).optional()}).strict();
export async function createOrder(userId:string,source:string,key:string,b:z.infer<typeof checkout>) {
 const s=await settings(true),scope="checkout:"+userId,fingerprint=createHash("sha256").update(JSON.stringify({source,b})).digest("hex");
 try{return await db.$transaction(async tx=>{
 const existing=await tx.idempotency.findUnique({where:{scope_key:{scope,key}}});
 if(existing){invariant(existing.fingerprint===fingerprint,"IDEMPOTENCY_CONFLICT","Key reused with different request",409);return tx.order.findUniqueOrThrow({where:{id:existing.resultId},include:{items:true}});}
 const user=await tx.user.findUniqueOrThrow({where:{id:userId},include:{business:true}});
 invariant(user.status==="ACTIVE"&&(source!=="ONLINE"||!s.requireVerification||user.verifiedAt)&&(!s.requireApproval||user.business?.verified)&&(!s.requireGstin||user.business?.gstin),"CUSTOMER_INELIGIBLE","Customer verification required",403);
 const [billing,shipping]=await Promise.all([tx.address.findFirst({where:{id:b.billingId,userId}}),tx.address.findFirst({where:{id:b.shippingId,userId}})]);
 invariant(billing&&shipping,"INVALID_ADDRESS","Address not owned by customer");
 // Lock variants before inserting order-item foreign keys, avoiding shared-to-exclusive lock upgrades.
 for(const variantId of b.items.map(i=>i.variantId).sort())await tx.$queryRaw`SELECT id FROM Variant WHERE id=${variantId} FOR UPDATE`;
 const quoted=await calculate(tx,userId,b.items,shipping.stateCode,undefined,b.customisations);
 invariant(quoted.total===b.expectedTotal,"PRICE_CHANGED","Checkout amount changed",409);
 const orderId=randomUUID(),expiry=new Date(Date.now()+s.reservationMinutes*60000);
 await tx.idempotency.create({data:{scope,key,fingerprint,resultId:orderId}});
 const order=await tx.order.create({data:{id:orderId,number:"CZ-"+orderId.toUpperCase(),userId,source,subtotal:quoted.subtotal,shipping:quoted.shipping,tax:quoted.tax,total:quoted.total,currency:quoted.currency,billing:json({...billing,gstin:user.business?.gstin}),shippingAddress:json(shipping),taxSnapshot:json({shipping:quoted.shippingTax,companyState:s.stateCode,company:s.brand,gstin:s.gstin,address:s.companyAddress}),expiresAt:expiry,notes:b.notes,productionStatus:quoted.lines.some(l=>l.madeToOrder)||quoted.customisations.length?"PENDING":"NOT_REQUIRED"}});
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
 const rows=await db.order.findMany({where:{status:"PENDING_PAYMENT",expiresAt:{lt:new Date()},paid:0},select:{id:true},take:100});
 for(const row of rows)await db.$transaction(async tx=>{
 const n=await tx.order.updateMany({where:{id:row.id,status:"PENDING_PAYMENT",paid:0,expiresAt:{lt:new Date()}},data:{status:"CANCELLED"}});
 if(n.count){await settleReservations(tx,row.id,false);await tx.orderHistory.create({data:{orderId:row.id,status:"CANCELLED",reason:"Reservation expired"}});}
 });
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
 for(const item of items){const v=await tx.variant.findFirst({where:{id:item.variantId,active:true,product:{status:"ACTIVE"}}});invariant(v,"INVALID_VARIANT","Variant unavailable");await tx.cartItem.upsert({where:{userId_variantId:{userId:u.id,variantId:item.variantId}},create:{...item,userId:u.id},update:{quantity:item.quantity}});}
 });return ok(null);
 });
 app.delete("/cart/:id",async req=>{const u=await identity(req);await db.cartItem.deleteMany({where:{userId:u.id,variantId:id.parse((req.params as {id:string}).id)}});return ok(null);});
 app.delete("/cart",async req=>{const u=await identity(req);await db.cartItem.deleteMany({where:{userId:u.id}});return ok(null);});
 app.post("/checkout/price",async req=>{const u=await identity(req),b=z.object({items:selection,customisations:customSelection,stateCode:z.string().regex(/^\d{2}$/)}).parse(req.body);return ok(await calculate(db,u.id,b.items,b.stateCode,undefined,b.customisations));});
 app.post("/checkout",async req=>{const u=await identity(req);return ok(await createOrder(u.id,"ONLINE",z.string().min(8).max(120).parse(req.headers["idempotency-key"]),checkout.parse(req.body)));});
 app.post("/admin/orders",async req=>{await identity(req,"orders.create");const {userId,source,...b}=checkout.extend({userId:id,source:z.enum(["MANUAL","PHONE","WHATSAPP","SAMPLE"])}).parse(req.body);return ok(await createOrder(userId,source,z.string().min(8).max(120).parse(req.headers["idempotency-key"]),b));});
 app.get("/orders",async req=>{const u=await identity(req);return ok(await db.order.findMany({where:{userId:u.id},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/orders/:id",async req=>{const u=await identity(req),o=await db.order.findFirst({where:{id:id.parse((req.params as {id:string}).id),userId:u.id},include:{items:true,history:true,shipments:true,invoices:{select:{id:true,number:true,type:true}}}});invariant(o,"NOT_FOUND","Order not found",404);return ok(o);});
 app.get("/admin/orders",async req=>{await identity(req,"orders.view");return ok(await db.order.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.post("/admin/orders/:id/cancel",async req=>{
 const u=await identity(req,"orders.cancel"),oid=id.parse((req.params as {id:string}).id),{reason}=z.object({reason:z.string().min(3).max(500)}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:oid}});
 invariant((o.status==="PENDING_PAYMENT"&&o.paid===0)||(o.status==="CONFIRMED"&&o.paid===o.refunded&&o.fulfilmentStatus==="PENDING"&&["PENDING","NOT_REQUIRED"].includes(o.productionStatus)),"INVALID_TRANSITION","Order requires finance or production review before cancellation",409);
 await tx.order.update({where:{id:oid},data:{status:"CANCELLED"}});
 await settleReservations(tx,oid,false);
 const consumed=await tx.reservation.findMany({where:{orderId:oid,status:"CONSUMED"},orderBy:{variantId:"asc"}});
 for(const r of consumed){
 const n=await tx.reservation.updateMany({where:{id:r.id,status:"CONSUMED"},data:{status:"RESTORED"}});
 if(n.count){await tx.variant.update({where:{id:r.variantId},data:{stock:{increment:r.quantity}}});await tx.movement.create({data:{variantId:r.variantId,delta:r.quantity,reservedDelta:0,reason:"CANCELLED",actorId:u.id,reference:oid}});}
 }
 await tx.orderHistory.create({data:{orderId:oid,status:"CANCELLED",reason}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CANCEL",entity:"Order",entityId:oid,reason}});
 return tx.order.findUniqueOrThrow({where:{id:oid}});
 }));
 });
 app.post("/admin/orders/:id/shipments",async req=>{
 await identity(req,"orders.fulfil");const oid=id.parse((req.params as {id:string}).id);
 const b=z.object({courier:z.string().min(1).max(100),awb:z.string().min(1).max(100),items:z.array(z.object({itemId:id,quantity:z.number().int().positive()})).min(1).max(250)}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:oid},include:{items:true}});
 invariant(o.status==="CONFIRMED"&&o.paymentStatus==="PAID"&&o.refundStatus==="NONE"&&["NOT_REQUIRED","COMPLETE"].includes(o.productionStatus),"INVALID_TRANSITION","Order is not ready to dispatch",409);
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

