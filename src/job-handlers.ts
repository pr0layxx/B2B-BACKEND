import nodemailer from "nodemailer";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { mkdir,rename } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import path from "node:path";
import { db,json } from "./core/db.js";
import { env } from "./core/config.js";
import { settings } from "./core/settings.js";
import { enqueue } from "./core/jobs.js";
import { safePath } from "./modules/media.js";
const transporter=env.SMTP_HOST?nodemailer.createTransport({host:env.SMTP_HOST,port:env.SMTP_PORT,secure:env.SMTP_PORT===465,auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASSWORD}:undefined,connectionTimeout:15000,socketTimeout:30000}):nodemailer.createTransport({jsonTransport:true});
const defaults:Record<string,string>={verify:"Your verification token is {{token}}.",reset:"Your password reset token is {{token}}.",booking:"Your consultation is confirmed for {{start}} ({{timeZone}}). Manage booking token: {{token}}.",bookingTeam:"Consultation booked: {{name}}, {{business}}, {{email}}, {{phone}}, {{start}} ({{timeZone}}). {{reason}}",bookingReminder:"Your consultation is scheduled for {{start}} ({{timeZone}}).",bookingCancelled:"Your consultation at {{start}} was cancelled.",payment:"Payment received for order {{order}}.",invoice:"Your invoice for {{order}} is attached.",shipment:"Your order {{order}} has shipped. AWB: {{awb}}"};
export async function email(payload:unknown){
 const b=z.object({to:z.string().email(),template:z.string(),variables:z.record(z.string(),z.string()),bookingId:z.string().optional(),attachment:z.string().optional()}).parse(payload);
 if(b.bookingId&&!(await db.booking.findFirst({where:{id:b.bookingId,status:"CONFIRMED",start:b.variables.start?new Date(b.variables.start):undefined}})))return;
 const s=await settings();
 const template=s.templates[b.template]??defaults[b.template];if(!template)throw new Error("Template missing");
 const text=template.replace(/\{\{([a-zA-Z]+)\}\}/g,(_m,key:string)=>b.variables[key]??"");
 const result=await transporter.sendMail({from:env.SMTP_FROM,to:b.to,subject:s.brand+" "+b.template,text,attachments:b.attachment?[{path:safePath(b.attachment)}]:undefined});
 if(!env.SMTP_HOST&&env.NODE_ENV!=="production"){
 const folder=safePath("dev-mail");await mkdir(folder,{recursive:true});
 const {writeFile}=await import("node:fs/promises");
 await writeFile(path.join(folder,crypto.randomUUID()+".json"),JSON.stringify(result),{mode:0o600});
 }
}
export async function invoice(payload:unknown){
 const {orderId}=z.object({orderId:z.string().uuid()}).parse(payload);
 const o=await db.order.findUniqueOrThrow({where:{id:orderId},include:{items:true,user:true}});
 if(o.paymentStatus!=="PAID"||o.status==="RECONCILIATION"||o.status==="CANCELLED")return;
 const s=await settings(),type=o.productionStatus==="NOT_REQUIRED"?"TAX_INVOICE":"PAYMENT_RECEIPT";
 const row=await db.invoice.upsert({where:{orderId_type:{orderId,type}},create:{orderId,type,number:s.invoicePrefix+"-"+type+"-"+orderId.toUpperCase(),snapshot:json({order:o.number,billing:o.billing,shipping:o.shippingAddress,tax:o.taxSnapshot,items:o.items,subtotal:o.subtotal,taxAmount:o.tax,shippingAmount:o.shipping,total:o.total,paid:o.paid})},update:{}});
 if(!row.path){
 const relative="invoices/"+row.id+".pdf",full=safePath(relative),temp=full+"."+crypto.randomUUID()+".tmp";
 await mkdir(path.dirname(full),{recursive:true});
 const doc=new PDFDocument({margin:45,autoFirstPage:true});const stream=createWriteStream(temp,{flags:"wx",mode:0o600});doc.pipe(stream);
 doc.fontSize(20).text(s.brand);doc.fontSize(12).text(type.replaceAll("_"," ")).text(row.number).text("Issued: "+row.createdAt.toISOString().slice(0,10));
 doc.moveDown().text("Order "+o.number).text("Customer: "+o.user.name).text("Login email: "+o.user.email);
 doc.moveDown().text("Billing: "+JSON.stringify(o.billing)).text("Shipping: "+JSON.stringify(o.shippingAddress));
 for(const item of o.items){doc.moveDown().text("SKU details: "+JSON.stringify(item.snapshot)).text("Qty "+item.quantity+" | unit INR "+(item.unitPrice/100).toFixed(2)+" | net INR "+(item.subtotal/100).toFixed(2)+" | GST INR "+(item.tax/100).toFixed(2));}
 doc.moveDown().text("Subtotal INR "+(o.subtotal/100).toFixed(2)).text("Shipping INR "+(o.shipping/100).toFixed(2)).text("GST INR "+(o.tax/100).toFixed(2)).fontSize(15).text("Total INR "+(o.total/100).toFixed(2));doc.end();
 await finished(stream);await rename(temp,full);
 await db.invoice.update({where:{id:row.id},data:{path:relative}});
 }
 await enqueue(db,"email","invoice-mail:"+row.id,{to:o.user.email,template:"invoice",variables:{order:o.number},attachment:"invoices/"+row.id+".pdf"});
}
