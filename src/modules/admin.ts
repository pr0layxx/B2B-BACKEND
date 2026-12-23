import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db,json } from "../core/db.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { settings,updateSettings } from "../core/settings.js";
import argon2 from "argon2";
import { Secret } from "otpauth";
import { encryptSecret } from "../core/encryption.js";
import { randomBytes } from "node:crypto";
import { statfs } from "node:fs/promises";
import { env } from "../core/config.js";
const permissions=["products.create","products.update","inventory.adjust","orders.create","orders.view","orders.cancel","orders.fulfil","settings.update","customers.view","customers.manage","bookings.manage","crm.manage","quotations.manage","content.manage","audit.view","jobs.manage","reports.view","system.view","customisations.manage","production.manage","media.manage","invoices.view","payments.record","payments.refund"];
const kind=z.enum(["CMS","PORTFOLIO","TESTIMONIAL"]);
export const content=z.object({kind,slug:z.string().regex(/^[a-z0-9-]{1,100}$/),title:z.string().max(200),body:z.record(z.string(),z.union([z.string().max(20000).refine(v=>!/[<>]/.test(v)),z.number().finite(),z.boolean(),z.array(z.string().max(200).refine(v=>!/[<>]/.test(v))).max(100)])),status:z.enum(["DRAFT","PUBLISHED","ARCHIVED"]),displayOrder:z.number().int().default(0),publishAt:z.coerce.date().nullable().default(null)}).strict();
export async function adminRoutes(app:FastifyInstance){
 app.get("/admin/roles",async req=>{await identity(req,"*");return ok({availablePermissions:permissions,roles:await db.role.findMany({...pageArgs(page.parse(req.query)),include:{permissions:true}})});});
 app.post("/admin/roles",async req=>{
 const u=await identity(req,"*"),b=z.object({name:z.string().min(1).max(100),permissions:z.array(z.enum(permissions)).min(1).max(permissions.length)}).strict().parse(req.body);
 invariant(b.name!=="Customer"&&b.name!=="Super Admin","INVALID_ROLE","Reserved role name");
 return ok(await db.$transaction(async tx=>{
 await tx.permission.createMany({data:[...new Set(b.permissions)].map(key=>({key})),skipDuplicates:true});
 const r=await tx.role.create({data:{name:b.name,permissions:{create:[...new Set(b.permissions)].map(permissionKey=>({permissionKey}))}}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Role",entityId:r.id,after:json(b)}});return r;
 }));
 });
 app.put("/admin/roles/:id",async req=>{
 const u=await identity(req,"*"),rid=id.parse((req.params as {id:string}).id),b=z.object({name:z.string().min(1).max(100),permissions:z.array(z.enum(permissions)).min(1).max(permissions.length)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const r=await tx.role.findUniqueOrThrow({where:{id:rid},include:{permissions:true}});
 invariant(!["Customer","Super Admin"].includes(r.name)&&!r.permissions.some(p=>p.permissionKey==="*")&&!["Customer","Super Admin"].includes(b.name),"INVALID_ROLE","Reserved role cannot be modified");
 await tx.permission.createMany({data:[...new Set(b.permissions)].map(key=>({key})),skipDuplicates:true});
 await tx.rolePermission.deleteMany({where:{roleId:rid}});
 await tx.role.update({where:{id:rid},data:{name:b.name,permissions:{create:[...new Set(b.permissions)].map(permissionKey=>({permissionKey}))}}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Role",entityId:rid,before:json(r),after:json(b)}});return {id:rid};
 }));
 });
 app.post("/admin/staff",async req=>{
 const u=await identity(req,"*"),b=z.object({email:z.string().email().max(254).transform(v=>v.toLowerCase()),name:z.string().min(1).max(100),password:z.string().min(16).max(128),roleId:id,totpSecret:z.string().regex(/^[A-Z2-7]{26,128}$/)}).strict().parse(req.body);
 Secret.fromBase32(b.totpSecret);
 const hash=await argon2.hash(b.password,{type:argon2.argon2id});
 return ok(await db.$transaction(async tx=>{
 const role=await tx.role.findUnique({where:{id:b.roleId},include:{permissions:true}});
 invariant(role&&role.permissions.length&&!role.permissions.some(p=>p.permissionKey==="*"),"INVALID_ROLE","Choose a non-super-administrator staff role");
 const staff=await tx.user.create({data:{email:b.email,name:b.name,passwordHash:hash,verifiedAt:new Date(),totpSecret:encryptSecret(b.totpSecret),roles:{create:{roleId:b.roleId}}},select:{id:true,email:true,name:true,status:true}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Staff",entityId:staff.id,after:json(staff)}});return staff;
 }));
 });
 app.get("/admin/staff",async req=>{await identity(req,"*");return ok(await db.user.findMany({where:{roles:{some:{role:{permissions:{some:{}}}}}},...pageArgs(page.parse(req.query)),select:{id:true,name:true,email:true,status:true,roles:{select:{role:{select:{id:true,name:true}}}}}}));});
 app.patch("/admin/staff/:id",async req=>{
 const u=await identity(req,"*"),uid=id.parse((req.params as {id:string}).id),b=z.object({status:z.enum(["ACTIVE","BLOCKED","INACTIVE"]),roleId:id.optional()}).strict().parse(req.body);
 await db.$transaction(async tx=>{
 const staff=await tx.user.findUnique({where:{id:uid},include:{roles:{include:{role:{include:{permissions:true}}}}}});
 invariant(staff&&staff.roles.some(r=>r.role.permissions.length)&&!staff.roles.some(r=>r.role.permissions.some(p=>p.permissionKey==="*")),"INVALID_STAFF","Protected account");
 if(b.roleId){const role=await tx.role.findUnique({where:{id:b.roleId},include:{permissions:true}});invariant(role&&role.permissions.length&&!role.permissions.some(p=>p.permissionKey==="*"),"INVALID_ROLE","Choose a staff role");await tx.userRole.deleteMany({where:{userId:uid}});await tx.userRole.create({data:{userId:uid,roleId:b.roleId}});}
 await tx.user.update({where:{id:uid},data:{status:b.status}});
 await tx.session.updateMany({where:{userId:uid},data:{revokedAt:new Date()}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Staff",entityId:uid,after:json(b)}});
 });return ok(null);
 });
 app.get("/settings/public",async()=>{const {brand,platformName,logoMediaId,faviconMediaId,companyInformation,contactPhone,cancellationPolicy,returnPolicy,featureFlags,registrationEnabled,testimonialsVisible,portfolioVisible,currency,supportEmail,showPrices,socialLinks,paymentMethods}=await settings();return ok({brand,platformName,logoMediaId,faviconMediaId,companyInformation,contactPhone,cancellationPolicy,returnPolicy,featureFlags,registrationEnabled,testimonialsVisible,portfolioVisible,currency,supportEmail,showPrices,socialLinks,paymentMethods});});
 app.get("/admin/settings",async req=>{await identity(req,"settings.update");return ok(await settings(true));});
 app.put("/admin/settings",async req=>{const u=await identity(req,"settings.update");return ok(await updateSettings(req.body,u.id,req.id));});
 app.get("/content/:kind",async req=>{
 const k=kind.parse((req.params as {kind:string}).kind);
 const s=await settings();if(k==="PORTFOLIO"&&!s.portfolioVisible||k==="TESTIMONIAL"&&!s.testimonialsVisible)return ok([]);
 return ok(await db.content.findMany({where:{kind:k,status:"PUBLISHED",OR:[{publishAt:null},{publishAt:{lte:new Date()}}]},...pageArgs(page.parse(req.query)),orderBy:{displayOrder:"asc"}}));
 });
 app.get("/content/:kind/:slug",async req=>{const p=z.object({kind,slug:z.string().max(100)}).parse(req.params),s=await settings();invariant(!(p.kind==="PORTFOLIO"&&!s.portfolioVisible||p.kind==="TESTIMONIAL"&&!s.testimonialsVisible),"NOT_FOUND","Content unavailable",404);const row=await db.content.findFirst({where:{...p,status:"PUBLISHED",OR:[{publishAt:null},{publishAt:{lte:new Date()}}]}});invariant(row,"NOT_FOUND","Content not found",404);return ok(row);});
 app.get("/admin/content",async req=>{await identity(req,"content.manage");return ok(await db.content.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.post("/admin/content",async req=>{await identity(req,"content.manage");const b=content.parse(req.body);return ok(await db.content.create({data:{...b,body:json(b.body)}}));});
 app.put("/admin/content/:id",async req=>{await identity(req,"content.manage");const b=content.parse(req.body);return ok(await db.content.update({where:{id:id.parse((req.params as {id:string}).id)},data:{...b,body:json(b.body)}}));});
 app.get("/admin/customers",async req=>{await identity(req,"customers.view");const q=page.extend({q:z.string().max(100).optional(),status:z.enum(["ACTIVE","BLOCKED","INACTIVE"]).optional()}).parse(req.query);return ok(await db.user.findMany({where:{status:q.status,roles:{some:{role:{name:"Customer"}}},OR:q.q?[{name:{contains:q.q}},{email:{contains:q.q}},{business:{name:{contains:q.q}}}]:undefined},...pageArgs(q),select:{id:true,email:true,name:true,status:true,verifiedAt:true,business:true,createdAt:true,lastLogin:true},orderBy:{createdAt:"desc"}}));});
 app.get("/admin/customers/:id",async req=>{
 await identity(req,"customers.view");const uid=id.parse((req.params as {id:string}).id);
 const row=await db.user.findFirst({where:{id:uid,roles:{some:{role:{name:"Customer"}}}},select:{id:true,name:true,email:true,status:true,verifiedAt:true,business:true,addresses:true,createdAt:true,firstLogin:true,lastLogin:true,orders:{take:20,orderBy:{createdAt:"desc"},select:{id:true,number:true,status:true,total:true,paid:true,refunded:true,createdAt:true}}}});
 invariant(row,"NOT_FOUND","Customer unavailable",404);
 const totals=await db.order.aggregate({where:{userId:uid},_sum:{total:true,paid:true,refunded:true},_count:true});return ok({...row,totals});
 });
 app.post("/admin/customers",async req=>{
 const u=await identity(req,"customers.manage"),b=z.object({name:z.string().min(1).max(100),email:z.string().email().max(254).transform(v=>v.toLowerCase()),business:z.string().min(1).max(150),phone:z.string().max(30).optional(),gstin:z.string().regex(/^[0-9A-Z]{15}$/).optional(),verified:z.boolean().default(false)}).strict().parse(req.body);
 const hash=await argon2.hash(randomBytes(32).toString("base64url"),{type:argon2.argon2id});
 return ok(await db.$transaction(async tx=>{
 await tx.role.createMany({data:[{name:"Customer"}],skipDuplicates:true});
 const role=await tx.role.findUniqueOrThrow({where:{name:"Customer"}});
 const customer=await tx.user.create({data:{name:b.name,email:b.email,passwordHash:hash,roles:{create:{roleId:role.id}},business:{create:{name:b.business,phone:b.phone,gstin:b.gstin,verified:b.verified}}},select:{id:true,name:true,email:true,business:true}});
 await tx.lead.upsert({where:{email:b.email},create:{email:b.email,name:b.name,business:b.business,phone:b.phone,source:"MANUAL"},update:{}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Customer",entityId:customer.id,after:json(customer)}});return customer;
 }));
 });
 app.patch("/admin/customers/:id",async req=>{
 const u=await identity(req,"customers.manage"),uid=id.parse((req.params as {id:string}).id),b=z.object({status:z.enum(["ACTIVE","BLOCKED","INACTIVE"]).optional(),verified:z.boolean().optional(),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 await db.$transaction(async tx=>{
 const row=await tx.user.findUnique({where:{id:uid},include:{roles:{include:{role:{include:{permissions:true}}}}}});
 invariant(row&&!row.roles.some(r=>r.role.permissions.length),"FORBIDDEN","Only customer accounts can be modified",403);
 if(b.status){await tx.user.update({where:{id:uid},data:{status:b.status}});if(b.status!=="ACTIVE")await tx.session.updateMany({where:{userId:uid},data:{revokedAt:new Date()}});}
 if(b.verified!==undefined)await tx.business.update({where:{userId:uid},data:{verified:b.verified}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Customer",entityId:uid,after:json(b),reason:b.reason}});
 });return ok(null);
 });
 app.get("/admin/audit",async req=>{await identity(req,"audit.view");return ok(await db.audit.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/admin/jobs",async req=>{await identity(req,"jobs.manage");return ok(await db.job.findMany({...pageArgs(page.parse(req.query)),select:{id:true,type:true,status:true,attempts:true,error:true,runAt:true,completedAt:true},orderBy:{runAt:"desc"}}));});
 app.post("/admin/jobs/:id/retry",async req=>{await identity(req,"jobs.manage");const n=await db.job.updateMany({where:{id:id.parse((req.params as {id:string}).id),status:"FAILED"},data:{status:"READY",attempts:0,runAt:new Date(),lockOwner:null,lockUntil:null}});invariant(n.count,"INVALID_TRANSITION","Job is not failed",409);return ok(null);});
 app.get("/admin/dashboard",async req=>{
 await identity(req,"reports.view");
 const q=z.object({from:z.coerce.date(),to:z.coerce.date()}).parse(req.query);invariant(q.from<q.to,"INVALID_RANGE","Invalid date range");
 const where={createdAt:{gte:q.from,lt:q.to}};
 const [orders,counts,revenue,customers,bookings,backlog]=await Promise.all([db.order.count({where}),db.order.groupBy({by:["status"],where,_count:true}),db.order.aggregate({where,_sum:{total:true,paid:true,refunded:true}}),db.user.count({where}),db.booking.count({where}),db.job.count({where:{status:"READY"}})]);
 return ok({orders,counts,revenue:revenue._sum,customers,bookings,backlog});
 });
 app.get("/admin/system",async req=>{
 await identity(req,"system.view");
 const [jobs,heartbeat,disk]=await Promise.all([db.job.groupBy({by:["status"],_count:true}),db.job.findFirst({where:{type:"expire",status:"DONE"},orderBy:{completedAt:"desc"},select:{completedAt:true}}),statfs(env.STORAGE_PATH).catch(()=>null)]);
 return ok({database:"ready",uptime:process.uptime(),memory:process.memoryUsage(),jobs,worker:{lastCompletedAt:heartbeat?.completedAt,healthy:!!heartbeat?.completedAt&&Date.now()-+heartbeat.completedAt<180000},disk:disk?{freeBytes:disk.bavail*disk.bsize,totalBytes:disk.blocks*disk.bsize}:null,version:"0.2.0"});
 });
}

