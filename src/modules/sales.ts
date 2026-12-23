import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomBytes,createHash } from "node:crypto";
import { db,json,type Tx } from "../core/db.js";
import { identity,invariant,ok,id,page,pageArgs } from "../core/http.js";
import { settings,type Settings } from "../core/settings.js";
import { enqueue } from "../core/jobs.js";
import { calculate,checkout,createOrder,quoteOffer } from "./orders.js";
import argon2 from "argon2";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function capacityAt(start:Date,s:Settings,now=new Date()){
 if(start.getTime()<now.getTime()+s.bookingLeadMinutes*60000||start.getTime()>now.getTime()+s.bookingDaysAhead*86400000)return false;
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:s.bookingTimeZone,weekday:"short",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(start).map(p=>[p.type,p.value]));
 const day=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].indexOf(parts.weekday??"");
 const minute=Number(parts.hour)*60+Number(parts.minute),date=parts.year+"-"+parts.month+"-"+parts.day;
 if(s.bookingClosedDates.includes(date)||start.getUTCSeconds()!==0||start.getUTCMilliseconds()!==0||s.bookingBreaks.some(b=>b.day===day&&minute<b.endMinute&&minute+s.slotMinutes>b.startMinute))return 0;
 const windows=s.bookingWindows.length?s.bookingWindows:s.bookingDays.map(day=>({day,startMinute:s.startHour*60,endMinute:s.endHour*60,capacity:s.bookingCapacity}));
 return windows.find(w=>w.day===day&&minute>=w.startMinute&&minute+s.slotMinutes<=w.endMinute&&(minute-w.startMinute)%s.slotMinutes===0)?.capacity??0;
}
export function availableAt(start:Date,s:Settings,now=new Date()){return !!capacityAt(start,s,now);}
async function lockCalendar(tx:Tx){
 await tx.bookingLock.createMany({data:[{key:"calendar"}],skipDuplicates:true});
 await tx.$queryRaw`SELECT \`key\` FROM BookingLock WHERE \`key\`='calendar' FOR UPDATE`;
}
async function reserveSlot(tx:Tx,start:Date,capacity:number,duration:number){
 const end=new Date(+start+duration*60000);
 const conflicts=await tx.$queryRaw<{start:Date}[]>`SELECT start FROM BookingSlot WHERE reserved>0 AND start<${end} AND DATE_ADD(start,INTERVAL durationMinutes MINUTE)>${start} AND (start<>${start} OR durationMinutes<>${duration}) LIMIT 1 FOR UPDATE`;
 invariant(!conflicts.length,"SLOT_UNAVAILABLE","Slot overlaps an existing appointment",409);
 await tx.$executeRaw`INSERT INTO BookingSlot (start,capacity,reserved,durationMinutes) VALUES (${start},${capacity},0,${duration}) ON DUPLICATE KEY UPDATE capacity=${capacity},durationMinutes=${duration}`;
 const count=await tx.$executeRaw`UPDATE BookingSlot SET reserved=reserved+1 WHERE start=${start} AND reserved<capacity`;
 invariant(count,"SLOT_UNAVAILABLE","Slot is full",409);
}
const booking=z.object({start:z.string().datetime({offset:true}),email:z.string().email().max(254).transform(x=>x.toLowerCase()),name:z.string().min(1).max(100),business:z.string().min(1).max(150),phone:z.string().min(5).max(30),reason:z.string().min(1).max(2000),quantity:z.number().int().positive().optional()}).strict();
export async function salesRoutes(app:FastifyInstance) {
 app.get("/bookings/slots",async req=>{
 const {date}=z.object({date:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).parse(req.query);
 const s=await settings(),base=new Date(date+"T00:00:00Z");
 invariant(!Number.isNaN(+base),"INVALID_DATE","Invalid date");
 const start=new Date(+base-15*3600000),end=new Date(+base+39*3600000);
 const occupied=await db.bookingSlot.findMany({where:{start:{gte:start,lt:end}}});
 const local=new Intl.DateTimeFormat("en-CA",{timeZone:s.bookingTimeZone,year:"numeric",month:"2-digit",day:"2-digit"});
 const rows:Date[]=[];
 for(let t=+start;t<+end;t+=60000){
 const d=new Date(t);if(local.format(d)!==date||!availableAt(d,s))continue;
 const overlapping=occupied.some(x=>x.reserved>0&&+x.start<t+s.slotMinutes*60000&&+x.start+x.durationMinutes*60000>t&&(+x.start!==t||x.durationMinutes!==s.slotMinutes));
 if(!overlapping&&(occupied.find(x=>+x.start===t)?.reserved??0)<Number(capacityAt(d,s)))rows.push(d);
 }return ok({timeZone:s.bookingTimeZone,slots:rows});
 });
 app.post("/bookings",{config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async(req,reply)=>{
 const b=booking.parse(req.body),s=await settings(true),start=new Date(b.start);
 if(!s.guestBooking){const u=await identity(req);invariant(u.email===b.email,"FORBIDDEN","Email must match account",403);}
 const capacity=Number(capacityAt(start,s));invariant(capacity,"SLOT_UNAVAILABLE","Booking time is unavailable",409);
 const token=randomBytes(32).toString("base64url");
 const row=await db.$transaction(async tx=>{
 await lockCalendar(tx);await reserveSlot(tx,start,capacity,s.slotMinutes);
 const row=await tx.booking.create({data:{...b,start,tokenHash:hash(token)}});
 await tx.lead.upsert({where:{email:b.email},create:{email:b.email,name:b.name,business:b.business,phone:b.phone,source:"BOOKING"},update:{name:b.name,business:b.business,phone:b.phone}});
 const variables={name:b.name,business:b.business,email:b.email,phone:b.phone,reason:b.reason,start:start.toISOString(),timeZone:s.bookingTimeZone};
 await enqueue(tx,"email","booking:"+row.id,{to:b.email,template:"booking",variables:{...variables,token}});
 for(const to of s.salesEmails)await enqueue(tx,"email","team:"+row.id+":"+to,{to,template:"bookingTeam",variables});
 for(const minutes of new Set(s.bookingReminderMinutes))if(+start>Date.now()+minutes*60000)await enqueue(tx,"email","reminder:"+row.id+":"+minutes,{to:b.email,template:"bookingReminder",variables,bookingId:row.id},new Date(+start-minutes*60000));
 return row;
 });return reply.code(201).send(ok({id:row.id,start:row.start,status:row.status,token}));
 });
 app.post("/bookings/:id/cancel",async req=>{
 const bid=id.parse((req.params as {id:string}).id),{token}=z.object({token:z.string().max(100)}).parse(req.body);
 const s=await settings(true);
 await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Booking WHERE id=${bid} FOR UPDATE`;
 const row=await tx.booking.findFirst({where:{id:bid,tokenHash:hash(token)}});invariant(row,"NOT_FOUND","Booking not found",404);
 const count=await tx.booking.updateMany({where:{id:bid,status:"CONFIRMED",start:{gt:new Date(Date.now()+s.bookingCancellationMinutes*60000)}},data:{status:"CANCELLED"}});
 invariant(count.count,"INVALID_TRANSITION","Booking cannot be cancelled",409);
 await tx.bookingSlot.update({where:{start:row.start},data:{reserved:{decrement:1}}});
 await enqueue(tx,"email","booking-cancel:"+bid,{to:row.email,template:"bookingCancelled",variables:{start:row.start.toISOString()}});
 });return ok(null);
 });
 app.post("/bookings/:id/reschedule",async req=>{
 const bid=id.parse((req.params as {id:string}).id),b=z.object({token:z.string().max(100),start:z.string().datetime({offset:true})}).strict().parse(req.body);
 const s=await settings(true),start=new Date(b.start);
 const capacity=Number(capacityAt(start,s));invariant(capacity,"SLOT_UNAVAILABLE","Booking time is unavailable",409);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Booking WHERE id=${bid} FOR UPDATE`;
 const row=await tx.booking.findFirst({where:{id:bid,tokenHash:hash(b.token),status:"CONFIRMED",start:{gt:new Date(Date.now()+s.bookingCancellationMinutes*60000)}}});
 invariant(row,"NOT_FOUND","Booking unavailable",404);
 if(+row.start===+start)return {id:row.id,start:row.start,status:row.status};
 await lockCalendar(tx);
 await tx.bookingSlot.update({where:{start:row.start},data:{reserved:{decrement:1}}});
 await reserveSlot(tx,start,capacity,s.slotMinutes);
 await tx.booking.update({where:{id:bid},data:{start}});
 const variables={name:row.name,business:row.business,email:row.email,phone:row.phone,reason:row.reason,start:start.toISOString(),timeZone:s.bookingTimeZone};
 const key=bid+":"+start.toISOString();
 await enqueue(tx,"email","reschedule:"+key,{to:row.email,template:"booking",variables:{...variables,token:b.token}});
 for(const to of s.salesEmails)await enqueue(tx,"email","reschedule-team:"+key+":"+to,{to,template:"bookingTeam",variables});
 for(const minutes of new Set(s.bookingReminderMinutes))if(+start>Date.now()+minutes*60000)await enqueue(tx,"email","reminder:"+key+":"+minutes,{to:row.email,template:"bookingReminder",variables,bookingId:bid},new Date(+start-minutes*60000));
 return {id:bid,start,status:"CONFIRMED"};
 }));
 });
 app.get("/admin/bookings",async req=>{await identity(req,"bookings.manage");return ok(await db.booking.findMany({...pageArgs(page.parse(req.query)),orderBy:{start:"desc"},select:{id:true,start:true,email:true,name:true,business:true,phone:true,reason:true,quantity:true,status:true,createdAt:true}}));});
 app.patch("/admin/bookings/:id",async req=>{
 const u=await identity(req,"bookings.manage"),bid=id.parse((req.params as {id:string}).id),b=z.object({status:z.enum(["CANCELLED","COMPLETED","NO_SHOW"]),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Booking WHERE id=${bid} FOR UPDATE`;
 const row=await tx.booking.findUniqueOrThrow({where:{id:bid}});
 invariant(row.status==="CONFIRMED"&&(b.status==="CANCELLED"||row.start<=new Date()),"INVALID_TRANSITION","Booking cannot change status",409);
 await tx.booking.update({where:{id:bid},data:{status:b.status}});
 await tx.bookingSlot.update({where:{start:row.start},data:{reserved:{decrement:1}}});
 if(b.status==="CANCELLED")await enqueue(tx,"email","booking-cancel:"+bid,{to:row.email,template:"bookingCancelled",variables:{start:row.start.toISOString()}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:b.status,entity:"Booking",entityId:bid,reason:b.reason}});
 return {id:bid,status:b.status};
 }));
 });
 const leadInput=z.object({name:z.string().min(1).max(100),email:z.string().email().max(254).transform(v=>v.toLowerCase()),business:z.string().max(150).optional(),phone:z.string().max(30).optional(),notes:z.string().max(10000).optional()}).strict();
 app.post("/enquiries",{config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async req=>{
 const b=leadInput.parse(req.body),s=await settings();
 await db.$transaction(async tx=>{
 const lead=await tx.lead.upsert({where:{email:b.email},create:{...b,source:"ENQUIRY"},update:{}});
 // Do not alter existing internal lead notes from an unauthenticated enquiry.
 await tx.leadActivity.create({data:{leadId:lead.id,actorId:"public",type:"ENQUIRY",notes:b.notes??"New enquiry"}});
 for(const to of s.salesEmails)await enqueue(tx,"email","enquiry:"+req.id+":"+to,{to,template:"enquiry",variables:{name:b.name,email:b.email,reason:b.notes??""}});
 });return ok(null);
 });
 app.post("/admin/leads",async req=>{
 const u=await identity(req,"crm.manage"),b=leadInput.parse(req.body);
 return ok(await db.$transaction(async tx=>{const row=await tx.lead.create({data:{...b,source:"MANUAL"}});await tx.leadActivity.create({data:{leadId:row.id,actorId:u.id,type:"CREATED",notes:b.notes??"Manual lead"}});return row;}));
 });
 app.get("/admin/leads",async req=>{await identity(req,"crm.manage");const q=page.extend({q:z.string().max(100).optional(),stage:z.string().max(40).optional()}).parse(req.query);return ok(await db.lead.findMany({where:{stage:q.stage,OR:q.q?[{name:{contains:q.q}},{email:{contains:q.q}}]:undefined},...pageArgs(q),orderBy:{createdAt:"desc"}}));});
 app.patch("/admin/leads/:id",async req=>{
 const u=await identity(req,"crm.manage"),lid=id.parse((req.params as {id:string}).id),b=z.object({stage:z.enum(["NEW","CONTACTED","QUALIFIED","PROPOSED","NEGOTIATION","WON","LOST"]).optional(),notes:z.string().max(10000).optional(),followUp:z.coerce.date().nullable().optional(),assigneeId:id.nullable().optional(),estimatedValue:z.number().int().min(0).max(2147483647).nullable().optional(),lostReason:z.string().max(500).nullable().optional(),tags:z.array(z.string().max(100)).max(30).optional()}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 if(b.assigneeId)invariant(await tx.user.findFirst({where:{id:b.assigneeId,status:"ACTIVE",roles:{some:{role:{permissions:{some:{permissionKey:{in:["*","crm.manage"]}}}}}}}}),"INVALID_ASSIGNEE","Sales staff unavailable");
 const old=await tx.lead.findUniqueOrThrow({where:{id:lid}}),row=await tx.lead.update({where:{id:lid},data:{...b,tags:b.tags?json(b.tags):undefined,reminderSentAt:b.followUp!==undefined?null:undefined}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Lead",entityId:lid,before:json(old),after:json(row)}});return row;
 }));
 });
 app.get("/admin/leads/:id/activities",async req=>{await identity(req,"crm.manage");return ok(await db.leadActivity.findMany({where:{leadId:id.parse((req.params as {id:string}).id)},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.post("/admin/leads/:id/activities",async req=>{const u=await identity(req,"crm.manage"),leadId=id.parse((req.params as {id:string}).id),b=z.object({type:z.enum(["CALL","EMAIL","MESSAGE","NOTE","MEETING"]),notes:z.string().min(1).max(10000)}).strict().parse(req.body);return ok(await db.leadActivity.create({data:{...b,leadId,actorId:u.id}}));});
 app.post("/admin/leads/:id/convert",async req=>{
 const u=await identity(req,"crm.manage"),lid=id.parse((req.params as {id:string}).id);
 const passwordHash=await argon2.hash(randomBytes(32).toString("base64url"),{type:argon2.argon2id});
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Lead\` WHERE id=${lid} FOR UPDATE`;
 const lead=await tx.lead.findUniqueOrThrow({where:{id:lid}});
 await tx.role.createMany({data:[{name:"Customer"}],skipDuplicates:true});
 const role=await tx.role.findUniqueOrThrow({where:{name:"Customer"}});
 let user=await tx.user.findUnique({where:{email:lead.email},select:{id:true,roles:{select:{roleId:true}}}});
 invariant(!user||user.roles.some(r=>r.roleId===role.id),"FORBIDDEN","Email belongs to staff",409);
 if(!user)user=await tx.user.create({data:{email:lead.email,name:lead.name,passwordHash,business:{create:{name:lead.business??lead.name,phone:lead.phone}},roles:{create:{roleId:role.id}}},select:{id:true,roles:{select:{roleId:true}}}});
 await tx.lead.update({where:{id:lid},data:{stage:"WON",convertedUserId:user.id}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CONVERT",entity:"Lead",entityId:lid,after:{userId:user.id}}});
 return {userId:user.id};
 }));
 });
 app.post("/quotations",async req=>{
 const u=await identity(req),b=z.object({requirements:z.string().min(3).max(10000),quantity:z.number().int().positive()}).parse(req.body);
 return ok(await db.quotation.create({data:{userId:u.id,details:json(b)}}));
 });
 app.get("/quotations",async req=>{const u=await identity(req);return ok(await db.quotation.findMany({where:{userId:u.id},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/admin/quotations",async req=>{await identity(req,"quotations.manage");return ok(await db.quotation.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.put("/admin/quotations/:id",async req=>{
 const u=await identity(req,"quotations.manage");const qid=id.parse((req.params as {id:string}).id),b=quoteOffer.parse(req.body);
 invariant(b.expiresAt>new Date(),"INVALID_EXPIRY","Expiry must be in future");
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Quotation WHERE id=${qid} FOR UPDATE`;
 const previous=await tx.quotation.findUniqueOrThrow({where:{id:qid}});
 const legacyAccepted=previous.status==="ACCEPTED"&&!previous.orderId&&!quoteOffer.safeParse(previous.details).success;
 const variants=await tx.variant.findMany({where:{id:{in:b.items.map(i=>i.variantId)},active:true,product:{status:"ACTIVE"}},include:{product:{select:{name:true,hsn:true}}}});
 invariant(variants.length===b.items.length,"INVALID_VARIANT","Quotation includes unavailable variants");
 invariant(b.customPrices.every(c=>b.customisations.some(x=>x.serviceId===c.serviceId&&x.variantId===c.variantId&&x.quantity===c.quantity)),"INVALID_CUSTOMISATION","Negotiated customisation must correspond to selection");
 const n=await tx.quotation.updateMany({where:{id:qid,revision:b.revision,status:{in:legacyAccepted?["ACCEPTED"]:["REQUESTED","OFFERED"]}},data:{revision:{increment:1},status:"OFFERED",details:json(b),expiresAt:b.expiresAt}});
 invariant(n.count,"CONFLICT","Quotation has changed",409);
 const revision=await tx.quotationRevision.create({data:{quotationId:qid,revision:b.revision+1,snapshot:json({offer:b,lines:b.items.map(i=>({...i,sku:variants.find(v=>v.id===i.variantId)!.sku,name:variants.find(v=>v.id===i.variantId)!.product.name}))})}});
 await enqueue(tx,"quotationPdf","quotation-pdf:"+revision.id,{revisionId:revision.id});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"OFFER",entity:"Quotation",entityId:qid,after:json(b)}});
 return tx.quotation.findUniqueOrThrow({where:{id:qid}});
 }));
 });
 app.get("/quotations/:id",async req=>{const u=await identity(req),qid=id.parse((req.params as {id:string}).id),row=await db.quotation.findFirst({where:{id:qid,userId:u.id},include:{revisions:{select:{id:true,revision:true,createdAt:true,path:true},orderBy:{revision:"desc"}}}});invariant(row,"NOT_FOUND","Quotation unavailable",404);return ok(row);});
 app.post("/quotations/:id/respond",async req=>{
 const u=await identity(req),b=z.object({revision:z.number().int().positive(),accept:z.boolean()}).parse(req.body);
 const n=await db.quotation.updateMany({where:{id:id.parse((req.params as {id:string}).id),userId:u.id,revision:b.revision,status:"OFFERED",expiresAt:{gt:new Date()}},data:{status:b.accept?"ACCEPTED":"REJECTED"}});
 invariant(n.count,"QUOTATION_UNAVAILABLE","Offer expired or changed",409);return ok(null);
 });
 for(const action of ["price","convert"] as const)app.post("/quotations/:id/"+action,async req=>{
 const u=await identity(req),qid=id.parse((req.params as {id:string}).id);
 const q=await db.quotation.findFirst({where:{id:qid,userId:u.id,status:action==="convert"?{in:["ACCEPTED","CONVERTED"]}:"ACCEPTED"}});
 invariant(q,"QUOTATION_UNAVAILABLE","Quotation unavailable",404);
 const offer=quoteOffer.parse(q.details),items=offer.items.map(({variantId,quantity})=>({variantId,quantity}));
 const args=z.object({billingId:id,shippingId:id,expectedTotal:z.number().int().min(0).optional(),shippingMethod:z.enum(["DELIVERY","PICKUP"]).default("DELIVERY")}).strict().parse(req.body);
 if(action==="convert")return ok(await createOrder(u.id,"QUOTATION",z.string().min(8).max(120).parse(req.headers["idempotency-key"]),checkout.parse({...args,items,customisations:offer.customisations}),qid));
 invariant(q.expiresAt&&q.expiresAt>new Date(),"QUOTATION_UNAVAILABLE","Quotation expired",409);
 const address=await db.address.findFirst({where:{id:args.shippingId,userId:u.id}});
 invariant(address,"INVALID_ADDRESS","Address unavailable",404);
 return ok(await calculate(db,u.id,items,address.stateCode,undefined,offer.customisations,{postalCode:address.postalCode,method:args.shippingMethod,negotiated:offer.items,customPrices:offer.customPrices}));
 });
}
export async function followUpReminders(){
 const s=await settings(),leads=await db.lead.findMany({where:{followUp:{lte:new Date()},reminderSentAt:null,stage:{notIn:["WON","LOST"]}},orderBy:{followUp:"asc"},take:100});
 for(const lead of leads){
 const assigned=lead.assigneeId?await db.user.findUnique({where:{id:lead.assigneeId},select:{email:true,status:true}}):null;
 const recipients=assigned?.status==="ACTIVE"?[assigned.email]:s.salesEmails;
 if(recipients.length)await db.$transaction(async tx=>{
 const current=await tx.lead.updateMany({where:{id:lead.id,followUp:lead.followUp,reminderSentAt:null},data:{reminderSentAt:new Date()}});
 if(current.count)for(const to of recipients)await enqueue(tx,"email","followup:"+lead.id+":"+lead.followUp?.toISOString()+":"+to,{to,template:"followup",variables:{name:lead.name,email:lead.email,followUp:lead.followUp?.toISOString()??""}});
 });
 }
}

