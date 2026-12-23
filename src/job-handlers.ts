import nodemailer from "nodemailer";
import { z } from "zod";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { db } from "./core/db.js";
import { env } from "./core/config.js";
import { settings } from "./core/settings.js";
import { safePath } from "./modules/media.js";
const transporter=env.SMTP_HOST?nodemailer.createTransport({host:env.SMTP_HOST,port:env.SMTP_PORT,secure:env.SMTP_PORT===465,requireTLS:env.NODE_ENV==="production"&&env.SMTP_PORT!==465,auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASSWORD}:undefined,connectionTimeout:15000,socketTimeout:30000}):nodemailer.createTransport({jsonTransport:true});
const defaults:Record<string,string>={verify:"Your verification token is {{token}}.",reset:"Your password reset token is {{token}}.",booking:"Your consultation is confirmed for {{start}} ({{timeZone}}). Manage booking token: {{token}}.",bookingTeam:"Consultation booked: {{name}}, {{business}}, {{email}}, {{phone}}, {{start}} ({{timeZone}}). {{reason}}",bookingReminder:"Your consultation is scheduled for {{start}} ({{timeZone}}).",bookingCancelled:"Your consultation at {{start}} was cancelled.",payment:"Payment received for order {{order}}.",invoice:"Your invoice for {{order}} is attached.",shipment:"Your order {{order}} has shipped. AWB: {{awb}}"};
defaults.artwork="Artwork for order {{order}} is {{status}}. Log in to review.";
defaults.production="Your order {{order}} is now at the {{stage}} production stage.";
defaults.quotation="Your quotation {{quotation}} is attached for review.";
defaults.lowStock="Inventory alert: {{sku}} has {{available}} units available.";
defaults.enquiry="New enquiry from {{name}} ({{email}}): {{reason}}";
defaults.followup="Follow up with {{name}} ({{email}}) at {{followUp}}.";
export async function email(payload:unknown,jobId?:string){
 const b=z.object({to:z.string().email(),template:z.string(),variables:z.record(z.string(),z.string()),bookingId:z.string().optional(),attachment:z.string().optional()}).parse(payload);
 if(b.bookingId&&!(await db.booking.findFirst({where:{id:b.bookingId,status:"CONFIRMED",start:b.variables.start?new Date(b.variables.start):undefined}})))return;
 if(jobId&&await db.deliveryLog.findFirst({where:{jobId,status:"SENT"}}))return;
 const delivery=await db.deliveryLog.create({data:{jobId,template:b.template,recipient:b.to,status:"SENDING"}});
 try{
 const s=await settings();
 const template=s.templates[b.template]??defaults[b.template];if(!template)throw new Error("Template missing");
 const text=template.replace(/\{\{([a-zA-Z]+)\}\}/g,(_m,key:string)=>b.variables[key]??"");
 const result=await transporter.sendMail({from:env.SMTP_FROM,to:b.to,subject:s.brand+" "+b.template,text,attachments:b.attachment?[{path:safePath(b.attachment)}]:undefined});
 if(!env.SMTP_HOST&&env.NODE_ENV!=="production"){
 const folder=safePath("dev-mail");await mkdir(folder,{recursive:true});
 const {writeFile}=await import("node:fs/promises");
 await writeFile(path.join(folder,crypto.randomUUID()+".json"),JSON.stringify(result),{mode:0o600});
 }
 await db.deliveryLog.update({where:{id:delivery.id},data:{status:"SENT",messageId:result.messageId}});
 }catch(error){await db.deliveryLog.update({where:{id:delivery.id},data:{status:"FAILED",error:error instanceof Error?error.name:"Delivery error"}});throw error;}
}
export { invoice } from "./modules/invoices.js";
