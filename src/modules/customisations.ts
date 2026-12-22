import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db,json,type Tx } from "../core/db.js";
import { id,identity,invariant,ok,page,pageArgs } from "../core/http.js";
import { exact,money,quantity,tax } from "./pricing.js";
const config=z.object({description:z.string().max(2000),eligibleProducts:z.array(id).max(1000),minimum:quantity,maximum:quantity.nullable(),setupCharge:money,unitCharge:money,taxBps:z.number().int().min(0).max(10000),leadDays:z.number().int().min(0).max(365),artworkRequired:z.boolean(),manualQuote:z.boolean()}).strict().refine(v=>v.maximum===null||v.maximum>=v.minimum);
export const customSelection=z.array(z.object({serviceId:id,variantId:id,quantity,instructions:z.string().max(2000).optional()})).max(100).default([]);
export async function customPricing(tx:Tx,items:z.infer<typeof customSelection>,lines:{variantId:string;productId:string;quantity:number}[],inState:boolean){
 const services=await tx.customisation.findMany({where:{id:{in:items.map(i=>i.serviceId)},active:true}});
 const keys=new Set<string>(),setup=new Set<string>();
 return items.map(i=>{
 const key=i.serviceId+":"+i.variantId;
 invariant(!keys.has(key),"DUPLICATE_CUSTOMISATION","Duplicate service for variant");keys.add(key);
 const line=lines.find(l=>l.variantId===i.variantId),service=services.find(s=>s.id===i.serviceId);
 invariant(line&&service&&i.quantity<=line.quantity,"INVALID_CUSTOMISATION","Customisation unavailable or exceeds selected quantity");
 const c=config.parse(service.config);
 invariant(!c.manualQuote&&(!c.eligibleProducts.length||c.eligibleProducts.includes(line.productId))&&i.quantity>=c.minimum&&(!c.maximum||i.quantity<=c.maximum),"INVALID_CUSTOMISATION","Customisation requires quotation or violates eligibility");
 const charge=setup.has(service.id)?0:c.setupCharge;setup.add(service.id);
 const t=tax(exact(charge+i.quantity*c.unitCharge),c.taxBps,false,inState);
 return {...i,amount:t.net,tax:t.tax,leadDays:c.leadDays,snapshot:{name:service.name,config:c,tax:t,instructions:i.instructions},status:c.artworkRequired?"AWAITING_ARTWORK":"APPROVED"};
 });
}
export async function customRoutes(app:FastifyInstance) {
 const body=z.object({name:z.string().min(1).max(100),config,active:z.boolean().default(true)}).strict();
 app.get("/customisations",async req=>ok(await db.customisation.findMany({where:{active:true},...pageArgs(page.parse(req.query))})));
 app.post("/admin/customisations",async req=>{await identity(req,"customisations.manage");const b=body.parse(req.body);return ok(await db.customisation.create({data:{...b,config:json(b.config)}}));});
 app.put("/admin/customisations/:id",async req=>{await identity(req,"customisations.manage");const b=body.parse(req.body);return ok(await db.customisation.update({where:{id:id.parse((req.params as {id:string}).id)},data:{...b,config:json(b.config)}}));});
 app.post("/customisations/:id/artwork",async req=>{
 const u=await identity(req),cid=id.parse((req.params as {id:string}).id),{mediaId}=z.object({mediaId:id}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM OrderCustomisation WHERE id=${cid} FOR UPDATE`;
 const c=await tx.orderCustomisation.findFirst({where:{id:cid,order:{userId:u.id,productionStatus:"PENDING"}}});
 const media=await tx.media.findFirst({where:{id:mediaId,ownerId:u.id}});
 invariant(c&&media,"NOT_FOUND","Artwork or customisation unavailable",404);
 const count=await tx.artworkRevision.count({where:{customisationId:cid}});
 const r=await tx.artworkRevision.create({data:{customisationId:cid,mediaId,revision:count+1}});
 await tx.orderCustomisation.update({where:{id:cid},data:{status:"PENDING_REVIEW"}});return r;
 }));
 });
 app.post("/admin/artwork/:id/review",async req=>{
 const u=await identity(req,"customisations.manage"),rid=id.parse((req.params as {id:string}).id),{approve}=z.object({approve:z.boolean()}).parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const r=await tx.artworkRevision.findUniqueOrThrow({where:{id:rid}});
 await tx.$queryRaw`SELECT id FROM OrderCustomisation WHERE id=${r.customisationId} FOR UPDATE`;
 const latest=await tx.artworkRevision.findFirst({where:{customisationId:r.customisationId},orderBy:{revision:"desc"}});
 invariant(latest?.id===rid&&latest.status==="PENDING","INVALID_TRANSITION","Artwork revision is outdated or reviewed",409);
 const status=approve?"APPROVED":"REJECTED";
 await tx.artworkRevision.update({where:{id:rid},data:{status,approvedAt:approve?new Date():null}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:status,entity:"ArtworkRevision",entityId:rid}});
 return tx.orderCustomisation.update({where:{id:r.customisationId},data:{status}});
 }));
 });
 app.get("/orders/:id/production",async req=>{
 const u=await identity(req),oid=id.parse((req.params as {id:string}).id);
 const row=await db.order.findFirst({where:{id:oid,userId:u.id},select:{productionStatus:true,customisations:{select:{id:true,status:true,snapshot:true,revisions:{select:{id:true,revision:true,status:true,approvedAt:true}}}},production:{select:{status:true,estimatedCompletion:true,completedAt:true}}}});
 invariant(row,"NOT_FOUND","Order not found",404);return ok(row);
 });
 app.post("/admin/orders/:id/production",async req=>{
 const u=await identity(req,"production.manage"),oid=id.parse((req.params as {id:string}).id),b=z.object({stage:z.enum(["IN_PROGRESS","QUALITY","REWORK","COMPLETE"]),assignedTo:id.optional(),estimatedCompletion:z.coerce.date().optional(),notes:z.string().max(2000).optional()}).parse(req.body);
 const next:Record<string,string[]>= {PENDING:["IN_PROGRESS"],IN_PROGRESS:["QUALITY"],QUALITY:["REWORK","COMPLETE"],REWORK:["QUALITY"]};
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${oid} FOR UPDATE`;
 const order=await tx.order.findUniqueOrThrow({where:{id:oid},include:{customisations:true}});
 invariant(order.status==="CONFIRMED"&&order.paymentStatus!=="UNPAID"&&order.customisations.every(c=>c.status==="APPROVED")&&next[order.productionStatus]?.includes(b.stage),"INVALID_TRANSITION","Order is not eligible for production transition",409);
 const job=await tx.productionJob.upsert({where:{orderId:oid},create:{orderId:oid,status:b.stage,assignedTo:b.assignedTo,estimatedCompletion:b.estimatedCompletion,notes:b.notes},update:{status:b.stage,assignedTo:b.assignedTo,estimatedCompletion:b.estimatedCompletion,notes:b.notes,completedAt:b.stage==="COMPLETE"?new Date():null}});
 await tx.productionHistory.create({data:{jobId:job.id,actorId:u.id,stage:b.stage}});await tx.order.update({where:{id:oid},data:{productionStatus:b.stage}});return job;
 }));
 });
}

