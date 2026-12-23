import type { FastifyInstance } from "fastify";
import { z } from "zod";
import PDFDocument from "pdfkit";
import { createWriteStream } from "node:fs";
import { mkdir,rename,unlink } from "node:fs/promises";
import { finished } from "node:stream/promises";
import path from "node:path";
import { db } from "../core/db.js";
import { identity,id,invariant } from "../core/http.js";
import { settings } from "../core/settings.js";
import { enqueue } from "../core/jobs.js";
import { safePath,streamStored,storedFileMode } from "./media.js";
import { env } from "../core/config.js";
import { quoteOffer } from "./orders.js";
export async function quotationPdf(payload:unknown){
 const {revisionId}=z.object({revisionId:id}).parse(payload);
 const r=await db.quotationRevision.findUniqueOrThrow({where:{id:revisionId},include:{quotation:true}});
 const customer=await db.user.findUniqueOrThrow({where:{id:r.quotation.userId}}),s=await settings();
 let relative=r.path;
 if(!relative){
 const snapshot=z.object({offer:quoteOffer,lines:z.array(z.object({sku:z.string(),name:z.string(),quantity:z.number().int(),unitPrice:z.number().int()}))}).parse(r.snapshot);
 relative="quotations/"+r.id+".pdf";const full=safePath(relative),temp=full+"."+crypto.randomUUID()+".tmp";
 await mkdir(path.dirname(full),{recursive:true,mode:env.NGINX_ACCEL?0o2750:0o700});
 const pdf=new PDFDocument({margin:45}),out=createWriteStream(temp,{flags:"wx",mode:storedFileMode});pdf.pipe(out);
 try{
 pdf.fontSize(20).text(s.brand).fontSize(14).text("Quotation "+r.quotationId+" / Revision "+r.revision).fontSize(10).text("Customer: "+customer.name).text("Expires: "+snapshot.offer.expiresAt.toISOString());
 for(const line of snapshot.lines)pdf.moveDown().text(line.name+" | "+line.sku).text("Quantity "+line.quantity+" | Unit INR "+(line.unitPrice/100).toFixed(2));
 for(const c of snapshot.offer.customPrices)pdf.text("Customisation "+c.serviceId+" | Quantity "+c.quantity+" | INR "+(c.amount/100).toFixed(2));
 pdf.moveDown().text("Final GST and shipping calculated at conversion using the delivery address.").text(snapshot.offer.terms);pdf.end();
 await finished(out);await rename(temp,full);await db.quotationRevision.updateMany({where:{id:r.id,path:null},data:{path:relative}});
 }catch(error){pdf.destroy();out.destroy();await unlink(temp).catch(()=>{});throw error;}
 }
 await enqueue(db,"email","quotation-mail:"+r.id,{to:customer.email,template:"quotation",variables:{quotation:r.quotationId},attachment:relative});
}
export async function quotationDocumentRoutes(app:FastifyInstance){
 app.get("/quotations/revisions/:id/download",async(req,reply)=>{
 const u=await identity(req),r=await db.quotationRevision.findUnique({where:{id:id.parse((req.params as {id:string}).id)},include:{quotation:{select:{userId:true}}}});
 invariant(r?.path&&(r.quotation.userId===u.id||u.permissions.includes("quotations.manage")||u.permissions.includes("*")),"NOT_FOUND","Quotation document unavailable",404);
 return streamStored(reply.header("Cache-Control","private, no-store").header("Content-Disposition",'attachment; filename="quotation-'+r.id+'.pdf"'),r.path,"application/pdf");
 });
}
