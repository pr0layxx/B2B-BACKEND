import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { randomBytes,createHash } from "node:crypto";
import { db,json } from "../core/db.js";
import { identity,invariant,ok,id,page,pageArgs } from "../core/http.js";
import { settings,type Settings } from "../core/settings.js";
import { enqueue } from "../core/jobs.js";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
export function availableAt(start:Date,s:Settings,now=new Date()){
 if(start.getTime()<now.getTime()+s.bookingLeadMinutes*60000||start.getTime()>now.getTime()+s.bookingDaysAhead*86400000)return false;
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:s.bookingTimeZone,weekday:"short",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(start).map(p=>[p.type,p.value]));
 const day=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].indexOf(parts.weekday??"");
 const minute=Number(parts.hour)*60+Number(parts.minute),date=parts.year+"-"+parts.month+"-"+parts.day;
 return s.bookingDays.includes(day)&&!s.bookingClosedDates.includes(date)&&minute>=s.startHour*60&&minute+s.slotMinutes<=s.endHour*60&&(minute-s.startHour*60)%s.slotMinutes===0&&start.getUTCSeconds()===0&&start.getUTCMilliseconds()===0;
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
 if((occupied.find(x=>+x.start===t)?.reserved??0)<s.bookingCapacity)rows.push(d);
 }return ok({timeZone:s.bookingTimeZone,slots:rows});
 });
 app.post("/bookings",{config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async(req,reply)=>{
 const b=booking.parse(req.body),s=await settings(true),start=new Date(b.start);
 if(!s.guestBooking){const u=await identity(req);invariant(u.email===b.email,"FORBIDDEN","Email must match account",403);}
 invariant(availableAt(start,s),"SLOT_UNAVAILABLE","Booking time is unavailable",409);
 const token=randomBytes(32).toString("base64url");
 const row=await db.$transaction(async tx=>{
 await tx.$executeRaw`INSERT INTO BookingSlot (start,capacity,reserved) VALUES (${start},${s.bookingCapacity},0) ON DUPLICATE KEY UPDATE capacity=${s.bookingCapacity}`;
 const count=await tx.$executeRaw`UPDATE BookingSlot SET reserved=reserved+1 WHERE start=${start} AND reserved<capacity`;
 invariant(count,"SLOT_UNAVAILABLE","Slot is full",409);
 const row=await tx.booking.create({data:{...b,start,tokenHash:hash(token)}});
 await tx.lead.upsert({where:{email:b.email},create:{email:b.email,name:b.name,business:b.business,phone:b.phone,source:"BOOKING"},update:{name:b.name,business:b.business,phone:b.phone}});
 const variables={name:b.name,business:b.business,email:b.email,phone:b.phone,reason:b.reason,start:start.toISOString(),timeZone:s.bookingTimeZone};
 await enqueue(tx,"email","booking:"+row.id,{to:b.email,template:"booking",variables:{...variables,token}});
 for(const to of s.salesEmails)await enqueue(tx,"email","team:"+row.id+":"+to,{to,template:"bookingTeam",variables});
 if(+start>Date.now()+86400000)await enqueue(tx,"email","reminder:"+row.id,{to:b.email,template:"bookingReminder",variables,bookingId:row.id},new Date(+start-86400000));
 return row;
 });return reply.code(201).send(ok({id:row.id,start:row.start,status:row.status,token}));
 });
 app.post("/bookings/:id/cancel",async req=>{
 const bid=id.parse((req.params as {id:string}).id),{token}=z.object({token:z.string().max(100)}).parse(req.body);
 await db.$transaction(async tx=>{
 const row=await tx.booking.findFirst({where:{id:bid,tokenHash:hash(token)}});invariant(row,"NOT_FOUND","Booking not found",404);
 const count=await tx.booking.updateMany({where:{id:bid,status:"CONFIRMED",start:{gt:new Date()}},data:{status:"CANCELLED"}});
 invariant(count.count,"INVALID_TRANSITION","Booking cannot be cancelled",409);
 await tx.bookingSlot.update({where:{start:row.start},data:{reserved:{decrement:1}}});
 await enqueue(tx,"email","booking-cancel:"+bid,{to:row.email,template:"bookingCancelled",variables:{start:row.start.toISOString()}});
 });return ok(null);
 });
 app.post("/bookings/:id/reschedule",async req=>{
 const bid=id.parse((req.params as {id:string}).id),b=z.object({token:z.string().max(100),start:z.string().datetime({offset:true})}).strict().parse(req.body);
 const s=await settings(true),start=new Date(b.start);
 invariant(availableAt(start,s),"SLOT_UNAVAILABLE","Booking time is unavailable",409);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Booking WHERE id=${bid} FOR UPDATE`;
 const row=await tx.booking.findFirst({where:{id:bid,tokenHash:hash(b.token),status:"CONFIRMED",start:{gt:new Date()}}});
 invariant(row,"NOT_FOUND","Booking unavailable",404);
 if(+row.start===+start)return {id:row.id,start:row.start,status:row.status};
 await tx.$executeRaw`INSERT INTO BookingSlot (start,capacity,reserved) VALUES (${start},${s.bookingCapacity},0) ON DUPLICATE KEY UPDATE capacity=${s.bookingCapacity}`;
 const count=await tx.$executeRaw`UPDATE BookingSlot SET reserved=reserved+1 WHERE start=${start} AND reserved<capacity`;
 invariant(count,"SLOT_UNAVAILABLE","Slot is full",409);
 await tx.bookingSlot.update({where:{start:row.start},data:{reserved:{decrement:1}}});
 await tx.booking.update({where:{id:bid},data:{start}});
 const variables={name:row.name,business:row.business,email:row.email,phone:row.phone,reason:row.reason,start:start.toISOString(),timeZone:s.bookingTimeZone};
 const key=bid+":"+start.toISOString();
 await enqueue(tx,"email","reschedule:"+key,{to:row.email,template:"booking",variables:{...variables,token:b.token}});
 for(const to of s.salesEmails)await enqueue(tx,"email","reschedule-team:"+key+":"+to,{to,template:"bookingTeam",variables});
 if(+start>Date.now()+86400000)await enqueue(tx,"email","reminder:"+key,{to:row.email,template:"bookingReminder",variables,bookingId:bid},new Date(+start-86400000));
 return {id:bid,start,status:"CONFIRMED"};
 }));
 });
 app.get("/admin/bookings",async req=>{await identity(req,"bookings.manage");return ok(await db.booking.findMany({...pageArgs(page.parse(req.query)),orderBy:{start:"desc"},select:{id:true,start:true,email:true,name:true,business:true,phone:true,reason:true,quantity:true,status:true,createdAt:true}}));});
 app.get("/admin/leads",async req=>{await identity(req,"crm.manage");const q=page.extend({q:z.string().max(100).optional(),stage:z.string().max(40).optional()}).parse(req.query);return ok(await db.lead.findMany({where:{stage:q.stage,OR:q.q?[{name:{contains:q.q}},{email:{contains:q.q}}]:undefined},...pageArgs(q),orderBy:{createdAt:"desc"}}));});
 app.patch("/admin/leads/:id",async req=>{await identity(req,"crm.manage");return ok(await db.lead.update({where:{id:id.parse((req.params as {id:string}).id)},data:z.object({stage:z.enum(["NEW","CONTACTED","QUALIFIED","PROPOSED","NEGOTIATION","WON","LOST"]).optional(),notes:z.string().max(10000).optional(),followUp:z.coerce.date().nullable().optional(),assigneeId:id.nullable().optional()}).strict().parse(req.body)}));});
 app.post("/quotations",async req=>{
 const u=await identity(req),b=z.object({requirements:z.string().min(3).max(10000),quantity:z.number().int().positive()}).parse(req.body);
 return ok(await db.quotation.create({data:{userId:u.id,details:json(b)}}));
 });
 app.get("/quotations",async req=>{const u=await identity(req);return ok(await db.quotation.findMany({where:{userId:u.id},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/admin/quotations",async req=>{await identity(req,"quotations.manage");return ok(await db.quotation.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.put("/admin/quotations/:id",async req=>{
 await identity(req,"quotations.manage");const qid=id.parse((req.params as {id:string}).id),b=z.object({revision:z.number().int().positive(),terms:z.string().min(1).max(10000),amount:z.number().int().positive(),expiresAt:z.coerce.date()}).parse(req.body);
 invariant(b.expiresAt>new Date(),"INVALID_EXPIRY","Expiry must be in future");
 return ok(await db.$transaction(async tx=>{
 const n=await tx.quotation.updateMany({where:{id:qid,revision:b.revision,status:{in:["REQUESTED","OFFERED"]}},data:{revision:{increment:1},status:"OFFERED",details:json(b),expiresAt:b.expiresAt}});
 invariant(n.count,"CONFLICT","Quotation has changed",409);
 await tx.quotationRevision.create({data:{quotationId:qid,revision:b.revision+1,snapshot:json(b)}});return tx.quotation.findUniqueOrThrow({where:{id:qid}});
 }));
 });
 app.post("/quotations/:id/respond",async req=>{
 const u=await identity(req),b=z.object({revision:z.number().int().positive(),accept:z.boolean()}).parse(req.body);
 const n=await db.quotation.updateMany({where:{id:id.parse((req.params as {id:string}).id),userId:u.id,revision:b.revision,status:"OFFERED",expiresAt:{gt:new Date()}},data:{status:b.accept?"ACCEPTED":"REJECTED"}});
 invariant(n.count,"QUOTATION_UNAVAILABLE","Offer expired or changed",409);return ok(null);
 });
}

