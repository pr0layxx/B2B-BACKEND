import { z } from "zod";
import { db,json } from "./db.js";
import { invariant } from "./http.js";
export const settingsSchema=z.object({
 brand:z.string().min(1).max(100).default("CozzoN"),
 currency:z.literal("INR").default("INR"), companyAddress:z.string().default(""), gstin:z.string().default(""),
 stateCode:z.string().regex(/^\d{2}$/).default("19"), supportEmail:z.string().email().default("support@example.com"),
 salesEmails:z.array(z.string().email()).max(30).default([]), requireApproval:z.boolean().default(false),
 requireVerification:z.boolean().default(true), requireGstin:z.boolean().default(false),
 showPrices:z.boolean().default(true), reservationMinutes:z.number().int().min(5).max(120).default(20),
 advanceBps:z.number().int().min(1).max(10000).default(10000),
 shippingMinor:z.number().int().min(0).max(10000000).default(0), shippingTaxBps:z.number().int().min(0).max(10000).default(0),
 freeShippingMinor:z.number().int().positive().nullable().default(null),
 bookingTimeZone:z.string().refine(v=>{try{new Intl.DateTimeFormat("en",{timeZone:v});return true;}catch{return false;}}).default("Asia/Kolkata"),
 bookingDays:z.array(z.number().int().min(0).max(6)).default([1,2,3,4,5,6]),
 startHour:z.number().int().min(0).max(23).default(10), endHour:z.number().int().min(1).max(24).default(18),
 slotMinutes:z.number().int().min(15).max(120).default(30), bookingCapacity:z.number().int().min(1).max(20).default(1),
 bookingLeadMinutes:z.number().int().min(0).max(1440).default(60), bookingDaysAhead:z.number().int().min(1).max(90).default(30),
 bookingClosedDates:z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
 guestBooking:z.boolean().default(true), invoicePrefix:z.string().regex(/^[A-Z0-9-]{1,15}$/).default("CZ"),
 templates:z.record(z.string(),z.string().max(10000)).default({}), socialLinks:z.record(z.string(),z.string().url()).default({})
}).strict().refine(s=>s.startHour<s.endHour,{message:"Working hours invalid"});
export type Settings=z.infer<typeof settingsSchema>;
let cache:{expires:number;value:Settings}|undefined;
export async function settings(fresh=false) {
 if(!fresh && cache && cache.expires>Date.now()) return cache.value;
 const row=await db.setting.findUnique({where:{key:"business"}});
 const value=settingsSchema.parse(row?.value ?? {});
 cache={value,expires:Date.now()+15000};return value;
}
export async function updateSettings(input:unknown,actorId:string,requestId:string) {
 const value=settingsSchema.parse(input);
 invariant(value.bookingDays.length>0,"INVALID_SETTINGS","At least one working day required");
 await db.$transaction(async tx=>{
 const old=await tx.setting.findUnique({where:{key:"business"}});
 await tx.setting.upsert({where:{key:"business"},create:{key:"business",value:json(value)},update:{value:json(value)}});
 await tx.audit.create({data:{actorId,requestId,action:"UPDATE",entity:"Setting",entityId:"business",before:json(old?.value??{}),after:json(value)}});
 });
 cache=undefined;return value;
}

