import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db,json } from "../core/db.js";
import { identity,invariant,ok,id,page,pageArgs } from "../core/http.js";
import { settings } from "../core/settings.js";
import { money,quantity,selection,slabSchema,validateSlabs } from "./pricing.js";
import { calculate } from "./orders.js";
const slug=z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100);
const attributes=z.record(z.string(),z.union([z.string().max(1000),z.number().finite(),z.boolean(),z.array(z.string().max(150)).max(100)]));
const product=z.object({slug,sku:z.string().min(1).max(80),name:z.string().min(1).max(150),description:z.string().max(20000),categoryId:id,attributes,media:z.array(z.string().uuid()).max(30).default([]),status:z.enum(["DRAFT","ACTIVE","INACTIVE","ARCHIVED"]).default("DRAFT"),featured:z.boolean().default(false),moq:quantity,maxQty:quantity.nullable().default(null),increment:quantity.default(1),aggregation:z.enum(["PRODUCT","COLOUR","VARIANT"]).default("PRODUCT"),madeToOrder:z.boolean().default(false),leadDays:z.number().int().min(0).max(365).default(0),hsn:z.string().regex(/^\d{4,8}$/),taxBps:z.number().int().min(0).max(10000),taxInclusive:z.boolean().default(false),slabs:slabSchema}).strict();
const variant=z.object({sku:z.string().min(1).max(80),attributes,colour:z.string().max(80).optional(),adjustment:z.number().int().min(-10000000).max(10000000).default(0),moq:quantity.default(1),active:z.boolean().default(true),weightGrams:z.number().int().min(0).max(100000).default(0),lowThreshold:z.number().int().min(0).default(0)}).strict();
export async function catalogRoutes(app:FastifyInstance) {
 app.get("/products",async req=>{
 const q=page.extend({q:z.string().max(100).optional(),categoryId:id.optional(),sort:z.enum(["name","recent"]).default("recent")}).parse(req.query);
 const where={status:"ACTIVE",categoryId:q.categoryId,name:q.q?{contains:q.q}:undefined};
 const [rows,total]=await db.$transaction([db.product.findMany({where,...pageArgs(q),orderBy:q.sort==="name"?{name:"asc"}:{createdAt:"desc"},include:{slabs:true}}),db.product.count({where})]);
 const s=await settings();return {...ok(rows.map(({slabs,...p})=>({...p,slabs:s.showPrices?slabs:undefined}))),meta:{page:q.page,limit:q.limit,total}};
 });
 app.get("/products/:slug",async req=>{
 const p=await db.product.findFirst({where:{slug:slug.parse((req.params as {slug:string}).slug),status:"ACTIVE"},include:{slabs:true,variants:{where:{active:true}}}});
 invariant(p,"NOT_FOUND","Product unavailable",404);
 const s=await settings();
 return ok({...p,slabs:s.showPrices?p.slabs:undefined,variants:p.variants.map(v=>({id:v.id,sku:v.sku,attributes:v.attributes,colour:v.colour,moq:v.moq,weightGrams:v.weightGrams,available:Math.max(0,v.stock-v.reserved-v.damaged),adjustment:s.showPrices?v.adjustment:undefined}))});
 });
 app.get("/products/:id/matrix",async req=>{
 const p=await db.product.findFirst({where:{id:id.parse((req.params as {id:string}).id),status:"ACTIVE"},include:{variants:{where:{active:true}}}});
 invariant(p,"NOT_FOUND","Product unavailable",404);
 return ok(p.variants.map(v=>({id:v.id,sku:v.sku,attributes:v.attributes,available:Math.max(0,v.stock-v.damaged-v.reserved)})));
 });
 app.post("/products/:id/price",async req=>{
 const u=await identity(req),b=z.object({items:selection,stateCode:z.string().regex(/^\d{2}$/)}).parse(req.body);
 return ok(await calculate(db,u.id,b.items,b.stateCode,id.parse((req.params as {id:string}).id)));
 });
 app.get("/categories",async req=>ok(await db.category.findMany({...pageArgs(page.parse(req.query)),orderBy:{name:"asc"}})));
 app.post("/admin/categories",async req=>{
 await identity(req,"products.update");return ok(await db.category.create({data:z.object({name:z.string().min(1).max(100),slug,parentId:id.optional()}).strict().parse(req.body)}));
 });
 app.post("/admin/attributes",async req=>{await identity(req,"products.update");return ok(await db.attribute.create({data:z.object({name:z.string().min(1).max(100),values:z.array(z.string().max(100)).min(1).max(100)}).parse(req.body)}));});
 app.get("/admin/attributes",async req=>{await identity(req,"products.update");return ok(await db.attribute.findMany(pageArgs(page.parse(req.query))));});
 app.get("/admin/products",async req=>{await identity(req,"products.update");return ok(await db.product.findMany({...pageArgs(page.parse(req.query)),include:{slabs:true,variants:true},orderBy:{createdAt:"desc"}}));});
 app.post("/admin/products",async req=>{
 const u=await identity(req,"products.create"),{slabs,...b}=product.parse(req.body);
 validateSlabs(slabs,b.moq);invariant(!b.maxQty||b.maxQty>=b.moq,"INVALID_MOQ","Maximum below MOQ");
 return ok(await db.$transaction(async tx=>{
 const p=await tx.product.create({data:{...b,slabs:{create:slabs}}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Product",entityId:p.id,after:json(p)}});return p;
 }));
 });
 app.put("/admin/products/:id",async req=>{
 const u=await identity(req,"products.update"),pid=id.parse((req.params as {id:string}).id),{slabs,...b}=product.parse(req.body);
 validateSlabs(slabs,b.moq);invariant(!b.maxQty||b.maxQty>=b.moq,"INVALID_MOQ","Maximum below MOQ");
 return ok(await db.$transaction(async tx=>{
 const old=await tx.product.findUniqueOrThrow({where:{id:pid},include:{slabs:true}});
 await tx.priceSlab.deleteMany({where:{productId:pid}});
 const p=await tx.product.update({where:{id:pid},data:{...b,slabs:{create:slabs}},include:{slabs:true}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Product",entityId:pid,before:json(old),after:json(p)}});return p;
 }));
 });
 app.post("/admin/products/:id/variants",async req=>{await identity(req,"products.update");return ok(await db.variant.create({data:{...variant.parse(req.body),productId:id.parse((req.params as {id:string}).id)}}));});
 app.put("/admin/variants/:id",async req=>{await identity(req,"products.update");return ok(await db.variant.update({where:{id:id.parse((req.params as {id:string}).id)},data:variant.parse(req.body)}));});
 app.put("/admin/products/:id/customer-prices",async req=>{
 const u=await identity(req,"products.update"),productId=id.parse((req.params as {id:string}).id),b=z.object({userId:id,unitPrice:money}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 invariant(await tx.user.findUnique({where:{id:b.userId},select:{id:true}}),"NOT_FOUND","Customer not found",404);
 const old=await tx.customerPrice.findUnique({where:{userId_productId:{userId:b.userId,productId}}});
 const row=await tx.customerPrice.upsert({where:{userId_productId:{userId:b.userId,productId}},create:{...b,productId},update:{unitPrice:b.unitPrice}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"CustomerPrice",entityId:row.id,before:json(old),after:json(row)}});return row;
 }));
 });
 app.post("/admin/inventory/:id/adjust",async req=>{
 const u=await identity(req,"inventory.adjust"),vid=id.parse((req.params as {id:string}).id),b=z.object({delta:z.number().int().min(-1000000).max(1000000),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const n=await tx.$executeRaw`UPDATE Variant SET stock=stock+${b.delta} WHERE id=${vid} AND stock+${b.delta}>=reserved+damaged AND stock+${b.delta}<=2147483647`;
 invariant(n,"INSUFFICIENT_STOCK","Adjustment would violate inventory constraints",409);
 await tx.movement.create({data:{variantId:vid,delta:b.delta,reservedDelta:0,reason:b.reason,actorId:u.id}});
 return tx.variant.findUniqueOrThrow({where:{id:vid}});
 }));
 });
 app.get("/admin/inventory/:id/movements",async req=>{await identity(req,"inventory.adjust");return ok(await db.movement.findMany({where:{variantId:id.parse((req.params as {id:string}).id)},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
}

