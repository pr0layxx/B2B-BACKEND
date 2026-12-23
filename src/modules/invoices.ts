import type { FastifyInstance } from "fastify";
import PDFDocument from "pdfkit";
import { z } from "zod";
import { mkdir,rename,unlink } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import path from "node:path";
import { db,json,type Tx } from "../core/db.js";
import { env } from "../core/config.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { settings } from "../core/settings.js";
import { enqueue } from "../core/jobs.js";
import { safePath,storedFileMode } from "./media.js";
import { exact,roundRatio } from "./pricing.js";
const amount=z.number().int().min(0).max(2147483647);
const taxComponents=z.object({cgst:amount,sgst:amount,igst:amount});
const address=z.object({name:z.string(),line1:z.string(),line2:z.string().nullable().optional(),city:z.string(),stateCode:z.string(),postalCode:z.string(),gstin:z.string().nullable().optional()});
const seller=z.object({company:z.string(),gstin:z.string(),address:z.string(),companyState:z.string(),shipping:taxComponents.passthrough()});
const line=z.object({name:z.string(),hsn:z.string(),sku:z.string(),quantity:amount,unitPrice:amount,subtotal:amount,tax:amount,cgst:amount,sgst:amount,igst:amount});
const document=z.object({order:z.string(),recipient:z.string(),billing:address,shipping:address,seller:seller.omit({shipping:true}),lines:z.array(line),subtotal:amount,shippingAmount:amount,taxAmount:amount,total:amount,paid:amount,reference:z.string().optional(),referenceDate:z.string().optional(),reason:z.string().optional(),receiptAmount:amount.optional()});
export function fiscalYear(date:Date){
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",year:"numeric",month:"numeric"}).formatToParts(date).map(p=>[p.type,p.value]));
 const year=Number(parts.year)-(Number(parts.month)<4?1:0);return String(year).slice(-2)+String(year+1).slice(-2);
}
async function nextNumber(tx:Tx,prefix:string,date:Date){
 const year=fiscalYear(date),scope=prefix.slice(0,3)+"/"+year;
 await tx.$executeRaw`INSERT INTO InvoiceSequence (scope,\`next\`) VALUES (${scope},1) ON DUPLICATE KEY UPDATE scope=scope`;
 const rows=await tx.$queryRaw<{next:number}[]>`SELECT \`next\` FROM InvoiceSequence WHERE scope=${scope} FOR UPDATE`;
 const next=rows[0]!.next;
 invariant(next<=9999999,"INVOICE_SEQUENCE","Invoice numbering exhausted",409);
 await tx.invoiceSequence.update({where:{scope},data:{next:{increment:1}}});
 return scope+"/"+String(next).padStart(6,"0");
}
const ratio=(value:number,remain:number,qty:number)=>roundRatio(value,remain,qty);
const format=(minor:number)=>String(Math.floor(minor/100))+"."+String(minor%100).padStart(2,"0");
function snapshotTax(value:unknown){return taxComponents.parse(value);}
async function generatePdf(row:{id:string;number:string;type:string;createdAt:Date;snapshot:unknown;path:string|null}){
 if(row.path)return row.path;
 const data=document.parse(row.snapshot),relative="invoices/"+row.id+".pdf",full=safePath(relative),temp=full+"."+crypto.randomUUID()+".tmp";
 await mkdir(path.dirname(full),{recursive:true,mode:env.NGINX_ACCEL?0o2750:0o700});
 const doc=new PDFDocument({margin:40}),stream=createWriteStream(temp,{flags:"wx",mode:storedFileMode});doc.pipe(stream);
 try{
 doc.fontSize(20).text(data.seller.company).fontSize(10).text(data.seller.address).text("GSTIN: "+data.seller.gstin);
 doc.moveDown().fontSize(16).text(row.type.replaceAll("_"," ")).fontSize(10).text(row.number+" | "+row.createdAt.toISOString().slice(0,10)).text("Order: "+data.order);
 if(data.reference)doc.text("Original invoice: "+data.reference+" ("+data.referenceDate+")");
 if(data.reason)doc.text("Reason: "+data.reason);
 const addressText=(a:z.infer<typeof address>)=>[a.name,a.line1,a.line2,a.city,a.stateCode,a.postalCode,a.gstin?"GSTIN "+a.gstin:null].filter(Boolean).join(", ");
 doc.moveDown().text("Bill to: "+addressText(data.billing)).text("Ship to: "+addressText(data.shipping)).text("Place of supply (state code): "+data.shipping.stateCode).text("Reverse charge: No");
 for(const item of data.lines){
 doc.moveDown().fontSize(11).text(item.name+" | "+item.sku+" | HSN/SAC "+item.hsn);
 doc.fontSize(10).text("Quantity "+item.quantity+" | Unit INR "+format(item.unitPrice)+" | Taxable INR "+format(item.subtotal));
 doc.text("CGST "+format(item.cgst)+" | SGST "+format(item.sgst)+" | IGST "+format(item.igst));
 }
 doc.moveDown().text("Taxable value INR "+format(data.subtotal)).text("Shipping INR "+format(data.shippingAmount)).text("GST INR "+format(data.taxAmount)).fontSize(14).text("Total INR "+format(data.total));
 if(data.receiptAmount!==undefined)doc.text("Payment received INR "+format(data.receiptAmount));
 doc.fontSize(10).text("Paid to date INR "+format(data.paid)).moveDown().text("Authorised signatory: "+data.seller.company);
 doc.end();await finished(stream);await rename(temp,full);
 await db.invoice.updateMany({where:{id:row.id,path:null},data:{path:relative}});
 return relative;
 }catch(error){doc.destroy();stream.destroy();await unlink(temp).catch(()=>{});throw error;}
}
export async function invoice(payload:unknown){
 const b=z.object({orderId:id,type:z.enum(["TAX_INVOICE","PAYMENT_RECEIPT"]).optional(),issuanceKey:z.string().max(100).default("initial"),receiptAmount:amount.optional()}).parse(payload);
 const s=await settings(true);
 const row=await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${b.orderId} FOR UPDATE`;
 const o=await tx.order.findUniqueOrThrow({where:{id:b.orderId},include:{items:true,user:true,customisations:true}});
 if(["RECONCILIATION","CANCELLED"].includes(o.status)||o.paid<=0)return null;
 const type=b.type??(["NOT_REQUIRED","COMPLETE"].includes(o.productionStatus)&&o.paymentStatus==="PAID"?"TAX_INVOICE":"PAYMENT_RECEIPT");
 if(type==="TAX_INVOICE"&&(o.paymentStatus!=="PAID"||!["NOT_REQUIRED","COMPLETE"].includes(o.productionStatus)))return null;
 const existing=await tx.invoice.findUnique({where:{orderId_type_issuanceKey:{orderId:o.id,type,issuanceKey:b.issuanceKey}}});
 if(existing)return existing;
 const tax=seller.parse(o.taxSnapshot),lines:z.infer<typeof line>[]=[];
 if(env.NODE_ENV==="production"&&type==="TAX_INVOICE")invariant(tax.gstin&&tax.address,"INVOICE_CONFIGURATION","Seller GSTIN and registered address are required",409);
 for(const i of o.items){
 const remain=i.quantity-i.cancelled;if(!remain)continue;
 const snap=z.object({name:z.string(),sku:z.string(),hsn:z.string(),tax:taxComponents.passthrough()}).parse(i.snapshot);
 const t=snapshotTax(snap.tax),cgst=ratio(t.cgst,remain,i.quantity),sgst=ratio(t.sgst,remain,i.quantity),igst=ratio(t.igst,remain,i.quantity);
 lines.push({name:snap.name,sku:snap.sku,hsn:snap.hsn,quantity:remain,unitPrice:i.unitPrice,subtotal:ratio(i.subtotal,remain,i.quantity),cgst,sgst,igst,tax:cgst+sgst+igst});
 }
 for(const c of o.customisations){
 const i=o.items.find(i=>i.variantId===c.variantId);if(i&&i.cancelled===i.quantity)continue;
 const snap=z.object({name:z.string(),tax:taxComponents}).parse(c.snapshot);
 lines.push({name:snap.name,sku:"SERVICE",hsn:"CUSTOMISATION",quantity:c.quantity,unitPrice:Math.floor(c.amount/c.quantity),subtotal:c.amount,tax:c.tax,...snap.tax});
 }
 const subtotal=exact(lines.reduce((a,l)=>a+l.subtotal,0)),shippingAmount=o.shipping,shippingTax=snapshotTax(tax.shipping);
 if(shippingAmount||shippingTax.cgst||shippingTax.sgst||shippingTax.igst)lines.push({name:"Shipping",sku:"SHIPPING",hsn:"9965",quantity:1,unitPrice:shippingAmount,subtotal:shippingAmount,tax:shippingTax.cgst+shippingTax.sgst+shippingTax.igst,...shippingTax});
 const taxAmount=exact(lines.reduce((a,l)=>a+l.tax,0)),total=exact(subtotal+shippingAmount+taxAmount);
 invariant(total===o.total-o.cancelledAmount,"INVOICE_TOTAL","Tax document requires financial reconciliation",409);
 const snapshot=document.parse({order:o.number,recipient:o.user.email,billing:o.billing,shipping:o.shippingAddress,seller:tax,lines,subtotal,shippingAmount,taxAmount,total,paid:o.paid,receiptAmount:b.receiptAmount});
 const number=await nextNumber(tx,s.invoicePrefix,new Date());
 return tx.invoice.create({data:{orderId:o.id,type,issuanceKey:b.issuanceKey,number,snapshot:json(snapshot)}});
 });
 if(!row)return;
 // Historical invoices are immutable and may have the earlier snapshot format.
 if(row.path){const o=await db.order.findUniqueOrThrow({where:{id:b.orderId},include:{user:true}});await enqueue(db,"email","invoice-mail:"+row.id,{to:o.user.email,template:"invoice",variables:{order:o.number},attachment:row.path});return;}
 const relative=await generatePdf(row),snapshot=document.parse(row.snapshot);
 await enqueue(db,"email","invoice-mail:"+row.id,{to:snapshot.recipient,template:"invoice",variables:{order:snapshot.order},attachment:relative});
}
export async function correctionJob(payload:unknown){
 const {invoiceId}=z.object({invoiceId:id}).parse(payload),row=await db.invoice.findUniqueOrThrow({where:{id:invoiceId}});
 const relative=await generatePdf(row),snapshot=document.parse(row.snapshot);
 await enqueue(db,"email","invoice-mail:"+row.id,{to:snapshot.recipient,template:"invoice",variables:{order:snapshot.order},attachment:relative});
}
export async function invoiceRoutes(app:FastifyInstance){
 app.get("/admin/invoices",async req=>{await identity(req,"invoices.view");return ok(await db.invoice.findMany({...pageArgs(page.parse(req.query)),orderBy:{createdAt:"desc"},select:{id:true,orderId:true,number:true,type:true,createdAt:true,path:true}}));});
 app.post("/admin/invoices/:id/corrections",async req=>{
 const u=await identity(req,"payments.refund"),invoiceId=id.parse((req.params as {id:string}).id);
 const b=z.object({type:z.enum(["CREDIT_NOTE","DEBIT_NOTE"]),reason:z.string().min(3).max(500),subtotal:amount,cgst:amount,sgst:amount,igst:amount}).strict().parse(req.body),key=z.string().min(8).max(100).parse(req.headers["idempotency-key"]),s=await settings(true);
 invariant(!(b.igst&&(b.cgst||b.sgst))&&Math.abs(b.cgst-b.sgst)<=1,"INVALID_TAX","Invalid GST split");
 const taxAmount=exact(b.cgst+b.sgst+b.igst),total=exact(b.subtotal+taxAmount);
 invariant(total>0,"INVALID_AMOUNT","Correction total must be positive");
 return ok(await db.$transaction(async tx=>{
 const base=await tx.invoice.findUniqueOrThrow({where:{id:invoiceId}});
 invariant(base.type==="TAX_INVOICE"&&base.path,"INVALID_INVOICE","Issued tax invoice required",409);
 await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id=${base.orderId} FOR UPDATE`;
 const original=document.parse(base.snapshot),issuanceKey=invoiceId+":"+key;
 const previous=await tx.invoice.findUnique({where:{orderId_type_issuanceKey:{orderId:base.orderId,type:b.type,issuanceKey}}});
 if(previous){const old=document.parse(previous.snapshot);invariant(old.reason===b.reason&&old.total===total&&old.lines[0]?.cgst===b.cgst&&old.lines[0]?.sgst===b.sgst&&old.lines[0]?.igst===b.igst,"IDEMPOTENCY_CONFLICT","Correction request differs",409);return previous;}
 if(b.type==="CREDIT_NOTE"){
 const credits=await tx.invoice.findMany({where:{orderId:base.orderId,type:"CREDIT_NOTE"}});
 const credited=credits.reduce((sum,c)=>sum+document.parse(c.snapshot).total,0);
 invariant(credited+total<=original.total,"INVALID_AMOUNT","Credit exceeds original invoice",409);
 }
 const snapshot=document.parse({...original,lines:[{name:b.reason,sku:"ADJUSTMENT",hsn:"REFERENCE",quantity:1,unitPrice:b.subtotal,subtotal:b.subtotal,tax:taxAmount,cgst:b.cgst,sgst:b.sgst,igst:b.igst}],subtotal:b.subtotal,shippingAmount:0,taxAmount,total,reference:base.number,referenceDate:base.createdAt.toISOString().slice(0,10),reason:b.reason});
 const row=await tx.invoice.create({data:{orderId:base.orderId,type:b.type,issuanceKey,number:await nextNumber(tx,s.invoicePrefix,new Date()),snapshot:json(snapshot)}});
 await enqueue(tx,"correction","correction:"+row.id,{invoiceId:row.id});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"ISSUE",entity:"Invoice",entityId:row.id,reason:b.reason,after:json({type:b.type,total,reference:base.number})}});
 return row;
 }));
 });
}
