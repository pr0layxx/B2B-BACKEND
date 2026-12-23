import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db,json } from "../core/db.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { csvCell } from "../core/csv.js";
import { settings } from "../core/settings.js";
const review=z.object({orderId:id,rating:z.number().int().min(1).max(5),comment:z.string().trim().min(3).max(3000),displayName:z.string().trim().min(1).max(100)}).strict();
export async function feedbackRoutes(app:FastifyInstance){
 app.post("/feedback",async req=>{
 const u=await identity(req),b=review.parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const order=await tx.order.findFirst({where:{id:b.orderId,userId:u.id,status:"COMPLETED"}});
 invariant(order,"NOT_FOUND","Completed order unavailable",404);
 return tx.feedback.create({data:b,select:{id:true,status:true,rating:true,comment:true,displayName:true,createdAt:true}});
 }));
 });
 app.get("/feedback",async req=>ok(!(await settings()).testimonialsVisible?[]:await db.feedback.findMany({where:{status:"PUBLISHED"},...pageArgs(page.parse(req.query)),orderBy:[{featured:"desc"},{displayOrder:"asc"},{createdAt:"desc"}],select:{id:true,rating:true,comment:true,displayName:true,featured:true,createdAt:true}})));
 app.get("/admin/feedback",async req=>{
 await identity(req,"content.manage");const q=page.extend({status:z.enum(["PENDING","PUBLISHED","REJECTED","ARCHIVED"]).optional()}).parse(req.query);
 return ok(await db.feedback.findMany({where:{status:q.status},...pageArgs(q),orderBy:{createdAt:"desc"}}));
 });
 app.patch("/admin/feedback/:id",async req=>{
 const u=await identity(req,"content.manage"),fid=id.parse((req.params as {id:string}).id),b=z.object({status:z.enum(["PUBLISHED","REJECTED","ARCHIVED"]),featured:z.boolean().default(false),displayOrder:z.number().int().default(0),reason:z.string().min(3).max(500)}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const old=await tx.feedback.findUniqueOrThrow({where:{id:fid}});
 const updated=await tx.feedback.update({where:{id:fid},data:{status:b.status,featured:b.featured,displayOrder:b.displayOrder}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"MODERATE",entity:"Feedback",entityId:fid,reason:b.reason,before:json({status:old.status}),after:json({status:updated.status,featured:updated.featured,displayOrder:updated.displayOrder})}});return updated;
 }));
 });
}
const period=z.object({from:z.coerce.date(),to:z.coerce.date()}).refine(q=>q.from<q.to&&+q.to-+q.from<=366*86400000,"Date range must be 366 days or less");
const serialize=(rows:Record<string,unknown>[])=>rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,typeof value==="bigint"?value.toString():value])));
export async function reportRoutes(app:FastifyInstance){
 app.get("/admin/reports/sales",async req=>{
 await identity(req,"reports.view");const {from,to}=period.parse(req.query);
 const [days,categories,variants,customers,leadStages,production]=await Promise.all([
 db.$queryRaw<Record<string,unknown>[]>`SELECT DATE(createdAt) day,COUNT(*) orders,SUM(total-cancelledAmount) gross,SUM(paid-refunded) net,SUM(refunded) refunded FROM \`Order\` WHERE createdAt>=${from} AND createdAt<${to} GROUP BY day ORDER BY day`,
 db.$queryRaw<Record<string,unknown>[]>`SELECT c.id,c.name,SUM(i.quantity-i.cancelled) units,SUM(ROUND(i.subtotal*(i.quantity-i.cancelled)/i.quantity)) taxable FROM OrderItem i JOIN Variant v ON i.variantId=v.id JOIN Product p ON v.productId=p.id JOIN Category c ON p.categoryId=c.id JOIN \`Order\` o ON o.id=i.orderId WHERE o.createdAt>=${from} AND o.createdAt<${to} AND o.status NOT IN ('CANCELLED','PENDING_PAYMENT','RECONCILIATION') GROUP BY c.id,c.name ORDER BY units DESC LIMIT 100`,
 db.$queryRaw<Record<string,unknown>[]>`SELECT v.id,v.sku,SUM(i.quantity-i.cancelled) units FROM OrderItem i JOIN Variant v ON i.variantId=v.id JOIN \`Order\` o ON o.id=i.orderId WHERE o.createdAt>=${from} AND o.createdAt<${to} AND o.status NOT IN ('CANCELLED','PENDING_PAYMENT','RECONCILIATION') GROUP BY v.id,v.sku ORDER BY units DESC LIMIT 100`,
 db.$queryRaw<Record<string,unknown>[]>`SELECT COUNT(*) customers,SUM(o.orders>1) repeatCustomers FROM (SELECT userId,COUNT(*) orders FROM \`Order\` WHERE createdAt>=${from} AND createdAt<${to} AND status IN ('CONFIRMED','COMPLETED') GROUP BY userId) o`,
 db.lead.groupBy({by:["assigneeId","stage"],where:{createdAt:{gte:from,lt:to}},_count:true}),
 db.productionJob.groupBy({by:["status"],_count:true})
 ]);
 return ok({days:serialize(days),categories:serialize(categories),variants:serialize(variants),customers:serialize(customers),leadStages,production});
 });
 app.get("/admin/reports/orders.csv",async(req,reply)=>{
 await identity(req,"reports.view");const {from,to}=period.parse(req.query),q=page.parse(req.query);
 const rows=await db.order.findMany({where:{createdAt:{gte:from,lt:to}},...pageArgs(q),orderBy:[{createdAt:"desc"},{id:"asc"}],select:{number:true,createdAt:true,status:true,total:true,cancelledAmount:true,paid:true,refunded:true}});
 const csv=["number,createdAt,status,total,cancelledAmount,paid,refunded",...rows.map(r=>[r.number,r.createdAt.toISOString(),r.status,r.total,r.cancelledAmount,r.paid,r.refunded].map(csvCell).join(","))].join("\r\n");
 return reply.type("text/csv; charset=utf-8").header("Content-Disposition",'attachment; filename="orders.csv"').send(csv);
 });
 app.get("/admin/inventory",async req=>{
 await identity(req,"inventory.adjust");const q=page.extend({low:z.enum(["true","false"]).optional()}).parse(req.query);
 const rows=await db.$queryRaw<Record<string,unknown>[]>`SELECT id,sku,productId,stock,reserved,damaged,incoming,inProduction,lowThreshold,stock-reserved-damaged available FROM Variant WHERE (${q.low!=="true"} OR stock-reserved-damaged<=lowThreshold) ORDER BY stock-reserved-damaged,id LIMIT ${q.limit} OFFSET ${(q.page-1)*q.limit}`;
 return ok(serialize(rows));
 });
 app.get("/admin/notifications",async req=>{
 await identity(req,"jobs.manage");const q=page.extend({status:z.enum(["SENDING","SENT","FAILED"]).optional()}).parse(req.query);
 return ok(await db.deliveryLog.findMany({where:{status:q.status},...pageArgs(q),orderBy:{createdAt:"desc"}}));
 });
}
