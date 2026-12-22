import { z } from "zod";
import type { SwaggerTransform } from "@fastify/swagger";
import { selection,quantity,money } from "../modules/pricing.js";
import { customSelection } from "../modules/customisations.js";
import { settingsSchema } from "./settings.js";
import { id } from "./http.js";
const quote=z.object({items:selection,customisations:customSelection,stateCode:z.string().regex(/^\d{2}$/)});
const checkout=z.object({items:selection,customisations:customSelection,billingId:id,shippingId:id,expectedTotal:money,notes:z.string().max(2000).optional()});
const credential=z.string().min(12).max(128);
const contact=z.object({email:z.string().email(),name:z.string().min(1).max(100)});
const bodies:Record<string,z.ZodType> = {
 "POST /auth/register":contact.extend({password:credential,business:z.string(),phone:z.string().optional(),gstin:z.string().optional()}),
 "POST /auth/login":z.object({email:z.string().email(),password:z.string(),totp:z.string().optional()}),
 "POST /auth/refresh":z.object({refreshToken:z.string()}),
 "POST /auth/verify-email":z.object({token:z.string()}),
 "POST /auth/forgot-password":z.object({email:z.string().email()}),
 "POST /auth/reset-password":z.object({token:z.string(),password:credential}),
 "POST /auth/change-password":z.object({current:z.string(),password:credential}),
 "POST /checkout/price":quote,
 "POST /checkout":checkout,
 "POST /admin/orders":checkout.extend({userId:id,source:z.enum(["MANUAL","PHONE","WHATSAPP","SAMPLE"])}),
 "POST /products/:id/price":quote.omit({customisations:true}),
 "PUT /cart":selection,
 "POST /payments/orders":z.object({orderId:id,advance:z.boolean().default(false)}),
 "POST /payments/verify":z.object({providerOrder:z.string(),providerPayment:z.string(),signature:z.string()}),
 "POST /payments/development/capture":z.object({paymentId:id}),
 "POST /admin/payments/manual":z.object({orderId:id,amount:money,reference:z.string(),reason:z.string()}),
 "POST /admin/payments/:id/refunds":z.object({amount:money,reason:z.string()}),
 "POST /admin/inventory/:id/adjust":z.object({delta:z.number().int(),reason:z.string()}),
 "POST /admin/orders/:id/cancel":z.object({reason:z.string()}),
 "PUT /admin/settings":settingsSchema,
 "POST /bookings":contact.extend({start:z.string().datetime({offset:true}),business:z.string(),phone:z.string(),reason:z.string(),quantity:quantity.optional()}),
 "POST /bookings/:id/cancel":z.object({token:z.string()}),
 "POST /bookings/:id/reschedule":z.object({token:z.string(),start:z.string().datetime({offset:true})}),
 "POST /quotations":z.object({requirements:z.string(),quantity}),
 "POST /quotations/:id/respond":z.object({revision:z.number().int().positive(),accept:z.boolean()}),
 "POST /admin/orders/:id/shipments":z.object({courier:z.string(),awb:z.string(),items:z.array(z.object({itemId:id,quantity}))}),
 "PATCH /admin/shipments/:id":z.object({status:z.enum(["DELIVERED","RTO"])}),
 "POST /customisations/:id/artwork":z.object({mediaId:id}),
 "POST /admin/artwork/:id/review":z.object({approve:z.boolean()})
};
const publicRoutes=new Set(["GET /products","GET /products/:slug","GET /products/:id/matrix","GET /categories","GET /settings/public","GET /bookings/slots","POST /bookings","POST /bookings/:id/cancel","POST /bookings/:id/reschedule","GET /customisations","GET /content/:kind","GET /content/:kind/:slug","POST /auth/login","POST /auth/register","POST /auth/refresh","POST /auth/verify-email","POST /auth/reset-password","POST /auth/forgot-password","POST /payments/webhook"]);
const errors={type:"object",properties:{success:{type:"boolean",enum:[false]},error:{type:"object",properties:{code:{type:"string"},message:{type:"string"},details:{type:"array",items:{}}}},requestId:{type:"string"}}};
function jsonSchema(value:z.ZodType){return z.toJSONSchema(value,{target:"openapi-3.0",io:"input",unrepresentable:"any"});}
export const documentRoute:SwaggerTransform=({schema,url,route})=>{
 if(!url.startsWith("/api/v1"))return {schema,url};
 const path=url.slice(7),method=String(route.method).toUpperCase(),key=method+" "+path;
 const body=bodies[key];
 const properties=Object.fromEntries([...path.matchAll(/:([A-Za-z]+)/g)].map(m=>[m[1],{type:"string",...(m[1]==="id"?{format:"uuid"}:{})}]));
 const params=Object.keys(properties).length?{type:"object",properties,required:Object.keys(properties)}:undefined;
 return {url,schema:{...schema,tags:[path.split("/")[1]??"api"],description:key+(path.startsWith("/admin/")?" (administrator permission required).":""),
 security:publicRoutes.has(key)?[]:[{bearerAuth:[]}],
 ...(body?{body:jsonSchema(body)}:{}),...(params?{params}:{}),
 ...(key==="POST /checkout"||key==="POST /admin/orders"||key==="POST /admin/payments/:id/refunds"?{headers:{type:"object",properties:{"idempotency-key":{type:"string"}},required:["idempotency-key"]}}:{}),
 response:{200:{description:"Success",type:"object",properties:{success:{type:"boolean",enum:[true]},message:{type:"string"},data:{},meta:{type:"object",additionalProperties:true}}},400:errors,401:errors,403:errors,404:errors,409:errors,500:errors,...(schema?.response as Record<string,unknown>|undefined)}}};
};

