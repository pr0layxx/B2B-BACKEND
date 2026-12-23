import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db,json,type Tx } from "../core/db.js";
import { identity,invariant,ok,id,page,pageArgs } from "../core/http.js";
import { settings } from "../core/settings.js";
import { money,quantity,selection,slabSchema,validateSlabs } from "./pricing.js";
import { calculate } from "./orders.js";
import { Prisma } from "@prisma/client";
import { csvCell,readCsv } from "../core/csv.js";
import { enqueue } from "../core/jobs.js";
const slug=z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100);
const attributes=z.record(z.string(),z.union([z.string().max(1000),z.number().finite(),z.boolean(),z.array(z.string().max(150)).max(100)]));
export const product=z.object({slug,sku:z.string().min(1).max(80),name:z.string().min(1).max(150),description:z.string().max(20000),categoryId:id,attributes,media:z.array(z.string().uuid()).max(30).default([]),status:z.enum(["DRAFT","ACTIVE","INACTIVE","ARCHIVED"]).default("DRAFT"),featured:z.boolean().default(false),moq:quantity,maxQty:quantity.nullable().default(null),increment:quantity.default(1),aggregation:z.enum(["PRODUCT","COLOUR","VARIANT"]).default("PRODUCT"),madeToOrder:z.boolean().default(false),leadDays:z.number().int().min(0).max(365).default(0),hsn:z.string().regex(/^\d{4,8}$/),taxBps:z.number().int().min(0).max(10000),taxInclusive:z.boolean().default(false),slabs:slabSchema}).strict();
export const variant=z.object({sku:z.string().min(1).max(80),attributes,colour:z.string().max(80).optional(),adjustment:z.number().int().min(-10000000).max(10000000).default(0),moq:quantity.default(1),active:z.boolean().default(true),weightGrams:z.number().int().min(0).max(100000).default(0),lowThreshold:z.number().int().min(0).default(0)}).strict();
export const promotion=z.object({label:z.string().min(1).max(100),minimum:quantity,unitPrice:money,startsAt:z.coerce.date(),endsAt:z.coerce.date(),active:z.boolean().default(true)}).strict().refine(b=>b.startsAt<b.endsAt);
async function validateMedia(tx:Tx,media:string[]){
 for(const mediaId of [...new Set(media)].sort()){
 await tx.$queryRaw`SELECT id FROM Media WHERE id=${mediaId} FOR UPDATE`;
 invariant(await tx.media.findFirst({where:{id:mediaId,public:true,deletedAt:null},select:{id:true}}),"INVALID_MEDIA","Product media must be published and available");
 }
}
export async function catalogRoutes(app:FastifyInstance) {
 app.get("/products",async req=>{
 const q=page.extend({q:z.string().max(100).optional(),categoryId:id.optional(),sort:z.enum(["name","recent","price_asc","price_desc"]).default("recent"),attribute:z.string().regex(/^[A-Za-z0-9 _-]{1,60}$/).optional(),value:z.string().max(150).optional(),minPrice:z.coerce.number().int().min(0).optional(),maxPrice:z.coerce.number().int().min(0).optional(),available:z.enum(["true","false"]).optional(),featured:z.enum(["true","false"]).optional()}).parse(req.query);
 invariant((q.attribute===undefined)===(q.value===undefined)&&(!q.minPrice||!q.maxPrice||q.minPrice<=q.maxPrice),"INVALID_FILTER","Invalid filter range or attribute");
 const conditions=[Prisma.sql`p.status='ACTIVE'`];
 if(q.categoryId)conditions.push(Prisma.sql`p.categoryId=${q.categoryId}`);
 if(q.q)conditions.push(Prisma.sql`(LOCATE(${q.q},p.name)>0 OR LOCATE(${q.q},p.sku)>0 OR LOCATE(${q.q},p.description)>0)`);
 if(q.featured)conditions.push(Prisma.sql`p.featured=${q.featured==="true"}`);
 if(q.attribute&&q.value!==undefined){const path='$."'+q.attribute+'"';conditions.push(Prisma.sql`(JSON_CONTAINS(JSON_EXTRACT(p.attributes,${path}),CAST(${JSON.stringify(q.value)} AS JSON)) OR EXISTS(SELECT 1 FROM Variant v WHERE v.productId=p.id AND v.active=true AND JSON_CONTAINS(JSON_EXTRACT(v.attributes,${path}),CAST(${JSON.stringify(q.value)} AS JSON))))`);}
 if(q.minPrice!==undefined)conditions.push(Prisma.sql`(SELECT MIN(unitPrice) FROM PriceSlab WHERE productId=p.id)>=${q.minPrice}`);
 if(q.maxPrice!==undefined)conditions.push(Prisma.sql`(SELECT MIN(unitPrice) FROM PriceSlab WHERE productId=p.id)<=${q.maxPrice}`);
 const availability=Prisma.sql`(p.madeToOrder=true OR EXISTS(SELECT 1 FROM Variant v WHERE v.productId=p.id AND v.active=true AND v.stock-v.reserved-v.damaged>=v.moq))`;
 if(q.available)conditions.push(q.available==="true"?availability:Prisma.sql`NOT ${availability}`);
 const order=q.sort==="name"?Prisma.sql`p.name ASC,p.id`:q.sort==="price_asc"?Prisma.sql`(SELECT MIN(unitPrice) FROM PriceSlab WHERE productId=p.id) ASC,p.id`:q.sort==="price_desc"?Prisma.sql`(SELECT MIN(unitPrice) FROM PriceSlab WHERE productId=p.id) DESC,p.id`:Prisma.sql`p.createdAt DESC,p.id`;
 const where=Prisma.join(conditions," AND ");
 const [ids,count]=await db.$transaction([db.$queryRaw<{id:string}[]>`SELECT p.id FROM Product p WHERE ${where} ORDER BY ${order} LIMIT ${q.limit} OFFSET ${(q.page-1)*q.limit}`,db.$queryRaw<{total:bigint}[]>`SELECT COUNT(*) total FROM Product p WHERE ${where}`]);
 const found=await db.product.findMany({where:{id:{in:ids.map(x=>x.id)},status:"ACTIVE"},include:{slabs:true}});
 const rows=ids.flatMap(x=>found.filter(p=>p.id===x.id)),total=Number(count[0]?.total??0);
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
 app.put("/admin/categories/:id",async req=>{
 const u=await identity(req,"products.update"),cid=id.parse((req.params as {id:string}).id),b=z.object({name:z.string().min(1).max(100),slug,parentId:id.nullable().default(null)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 let parent=b.parentId,depth=0;
 while(parent){invariant(parent!==cid&&depth++<100,"INVALID_CATEGORY","Category hierarchy cycle");const row=await tx.category.findUniqueOrThrow({where:{id:parent}});parent=row.parentId;}
 const old=await tx.category.findUniqueOrThrow({where:{id:cid}}),updated=await tx.category.update({where:{id:cid},data:b});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Category",entityId:cid,before:json(old),after:json(updated)}});return updated;
 },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}));
 });
 app.post("/admin/attributes",async req=>{await identity(req,"products.update");return ok(await db.attribute.create({data:z.object({name:z.string().min(1).max(100),values:z.array(z.string().max(100)).min(1).max(100)}).parse(req.body)}));});
 app.get("/admin/attributes",async req=>{await identity(req,"products.update");return ok(await db.attribute.findMany(pageArgs(page.parse(req.query))));});
 app.put("/admin/attributes/:id",async req=>{const u=await identity(req,"products.update"),aid=id.parse((req.params as {id:string}).id),b=z.object({name:z.string().min(1).max(100),values:z.array(z.string().max(100)).min(1).max(100)}).strict().parse(req.body);return ok(await db.$transaction(async tx=>{const old=await tx.attribute.findUniqueOrThrow({where:{id:aid}}),row=await tx.attribute.update({where:{id:aid},data:b});await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Attribute",entityId:aid,before:json(old),after:json(row)}});return row;}));});
 app.get("/admin/products",async req=>{await identity(req,"products.update");return ok(await db.product.findMany({...pageArgs(page.parse(req.query)),include:{slabs:true,variants:true},orderBy:{createdAt:"desc"}}));});
 app.post("/admin/products",async req=>{
 const u=await identity(req,"products.create"),{slabs,...b}=product.parse(req.body);
 validateSlabs(slabs,b.moq);invariant(!b.maxQty||b.maxQty>=b.moq,"INVALID_MOQ","Maximum below MOQ");
 return ok(await db.$transaction(async tx=>{
 await validateMedia(tx,b.media);
 const p=await tx.product.create({data:{...b,slabs:{create:slabs}}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Product",entityId:p.id,after:json(p)}});return p;
 }));
 });
 app.put("/admin/products/:id",async req=>{
 const u=await identity(req,"products.update"),pid=id.parse((req.params as {id:string}).id),{slabs,...b}=product.parse(req.body);
 validateSlabs(slabs,b.moq);invariant(!b.maxQty||b.maxQty>=b.moq,"INVALID_MOQ","Maximum below MOQ");
 return ok(await db.$transaction(async tx=>{
 await validateMedia(tx,b.media);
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
 const u=await identity(req,"inventory.adjust"),vid=id.parse((req.params as {id:string}).id),b=z.object({delta:z.number().int().min(-1000000).max(1000000),damagedDelta:z.number().int().min(-1000000).max(1000000).default(0),incomingDelta:z.number().int().min(-1000000).max(1000000).default(0),inProductionDelta:z.number().int().min(-1000000).max(1000000).default(0),reason:z.string().min(3).max(500)}).strict().parse(req.body),s=await settings();
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Variant WHERE id=${vid} FOR UPDATE`;
 const old=await tx.variant.findUniqueOrThrow({where:{id:vid}});
 const n=await tx.$executeRaw`UPDATE Variant SET stock=stock+${b.delta},damaged=damaged+${b.damagedDelta},incoming=incoming+${b.incomingDelta},inProduction=inProduction+${b.inProductionDelta} WHERE id=${vid} AND stock+${b.delta}>=reserved+damaged+${b.damagedDelta} AND stock+${b.delta}<=2147483647 AND damaged+${b.damagedDelta}>=0 AND incoming+${b.incomingDelta} BETWEEN 0 AND 2147483647 AND inProduction+${b.inProductionDelta} BETWEEN 0 AND 2147483647`;
 invariant(n,"INSUFFICIENT_STOCK","Adjustment would violate inventory constraints",409);
 await tx.movement.create({data:{variantId:vid,delta:b.delta,reservedDelta:0,reason:b.reason,actorId:u.id}});
 const row=await tx.variant.findUniqueOrThrow({where:{id:vid}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"ADJUST",entity:"Inventory",entityId:vid,before:json(old),after:json(row),reason:b.reason}});
 if(old.stock-old.reserved-old.damaged>old.lowThreshold&&row.stock-row.reserved-row.damaged<=row.lowThreshold)for(const to of s.salesEmails)await enqueue(tx,"email","low-stock:"+req.id+":"+to,{to,template:"lowStock",variables:{sku:row.sku,available:String(row.stock-row.reserved-row.damaged)}});
 return row;
 }));
 });
 app.get("/admin/inventory/:id/movements",async req=>{await identity(req,"inventory.adjust");return ok(await db.movement.findMany({where:{variantId:id.parse((req.params as {id:string}).id)},...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"}}));});
 app.get("/admin/products/export",async(req,reply)=>{
 await identity(req,"products.update");const q=page.extend({q:z.string().max(100).optional(),categoryId:id.optional(),status:z.enum(["DRAFT","ACTIVE","INACTIVE","ARCHIVED"]).optional()}).parse(req.query);
 const rows=await db.product.findMany({where:{categoryId:q.categoryId,status:q.status,OR:q.q?[{sku:{contains:q.q}},{name:{contains:q.q}}]:undefined},...pageArgs(q),orderBy:{sku:"asc"},include:{slabs:true,variants:true}});
 const csv=["sku,product,variants",...rows.map(p=>{
 const data=product.parse(Object.fromEntries(Object.keys(product.shape).map(k=>[k,p[k as keyof typeof p]])));
 const variants=p.variants.map(v=>variant.parse(Object.fromEntries(Object.keys(variant.shape).map(k=>[k,v[k as keyof typeof v]??undefined]))));
 return [p.sku,data,variants].map(csvCell).join(",");
 })].join("\r\n");
 return reply.type("text/csv; charset=utf-8").header("Content-Disposition",'attachment; filename="products.csv"').send(csv);
 });
 app.post("/admin/products/import",async req=>{
 const u=await identity(req,"products.create");await identity(req,"products.update");
 const {csv}=z.object({csv:z.string().max(900000)}).strict().parse(req.body),rows=readCsv(csv,100),header=rows.shift();
 invariant(header?.join(",")==="sku,product,variants","INVALID_CSV","Expected sku,product,variants header");
 const parsed=rows.map(row=>{
 invariant(row.length===3,"INVALID_CSV","Expected three columns");
 let data:unknown,variants:unknown;try{data=JSON.parse(row[1]!);variants=JSON.parse(row[2]!);}catch{invariant(false,"INVALID_CSV","Invalid JSON in product or variants column");}
 const {slabs,...p}=product.parse(data);validateSlabs(slabs,p.moq);invariant(!p.maxQty||p.maxQty>=p.moq,"INVALID_MOQ","Maximum below MOQ");
 invariant(row[0]===p.sku||row[0]==="'"+p.sku,"INVALID_CSV","SKU mismatch");
 return {p,slabs,variants:z.array(variant).max(100).parse(variants)};
 });
 return ok(await db.$transaction(async tx=>{
 for(const {p,slabs,variants} of parsed){
 await validateMedia(tx,p.media);
 const old=await tx.product.findUnique({where:{sku:p.sku}});
 if(old)await tx.priceSlab.deleteMany({where:{productId:old.id}});
 const row=await tx.product.upsert({where:{sku:p.sku},create:{...p,slabs:{create:slabs}},update:{...p,slabs:{create:slabs}}});
 for(const v of variants){const previous=await tx.variant.findUnique({where:{sku:v.sku}});invariant(!previous||previous.productId===row.id,"SKU_CONFLICT","Variant belongs to another product",409);await tx.variant.upsert({where:{sku:v.sku},create:{...v,productId:row.id},update:v});}
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"IMPORT",entity:"Product",entityId:row.id,after:json(p)}});
 }return {imported:parsed.length};
 },{timeout:30000}));
 });
 app.get("/admin/products/:id/promotions",async req=>{await identity(req,"products.update");return ok(await db.promotion.findMany({where:{productId:id.parse((req.params as {id:string}).id)},...pageArgs(page.parse(req.query)),orderBy:{startsAt:"desc"}}));});
 app.post("/admin/products/:id/promotions",async req=>{const u=await identity(req,"products.update"),productId=id.parse((req.params as {id:string}).id),b=promotion.parse(req.body);return ok(await db.$transaction(async tx=>{const row=await tx.promotion.create({data:{...b,productId}});await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"CREATE",entity:"Promotion",entityId:row.id,after:json(row)}});return row;}));});
 app.put("/admin/promotions/:id",async req=>{const u=await identity(req,"products.update"),pid=id.parse((req.params as {id:string}).id),b=promotion.parse(req.body);return ok(await db.$transaction(async tx=>{const row=await tx.promotion.update({where:{id:pid},data:b});await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"UPDATE",entity:"Promotion",entityId:pid,after:json(row)}});return row;}));});
}

