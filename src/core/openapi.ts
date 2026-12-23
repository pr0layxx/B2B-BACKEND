import { z } from "zod";
import type { SwaggerTransform } from "@fastify/swagger";
import { selection,quantity,money } from "../modules/pricing.js";
import { customSelection,config as customConfig } from "../modules/customisations.js";
import { settingsSchema } from "./settings.js";
import { id } from "./http.js";
import { checkout,quoteOffer,address } from "../modules/orders.js";
import { product,variant,promotion } from "../modules/catalog.js";
import { content } from "../modules/admin.js";
import { Prisma } from "@prisma/client";
const quote=z.object({items:selection,customisations:customSelection,stateCode:z.string().regex(/^\d{2}$/),postalCode:z.string().optional(),shippingMethod:z.enum(["DELIVERY","PICKUP"]).default("DELIVERY")});
const credential=z.string().min(12).max(128);
const contact=z.object({email:z.string().email(),name:z.string().min(1).max(100)});
const bodies:Record<string,z.ZodType> = {
 "POST /auth/register":contact.extend({password:credential,business:z.string(),phone:z.string().optional(),gstin:z.string().optional()}),
 "POST /auth/login":z.object({email:z.string().email(),password:z.string(),totp:z.string().optional()}),
 "POST /auth/refresh":z.object({refreshToken:z.string()}),
 "POST /auth/verify-email":z.object({token:z.string()}),
 "POST /auth/forgot-password":z.object({email:z.string().email()}),
 "POST /auth/resend-verification":z.object({email:z.string().email()}),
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
 "POST /admin/orders/:id/cancellations":z.object({items:z.array(z.object({itemId:id,quantity})),reason:z.string(),productionDisposition:z.enum(["RESTOCK","SCRAP"]).optional()}),
 "PUT /admin/settings":settingsSchema,
 "POST /bookings":contact.extend({start:z.string().datetime({offset:true}),business:z.string(),phone:z.string(),reason:z.string(),quantity:quantity.optional()}),
 "POST /bookings/:id/cancel":z.object({token:z.string()}),
 "POST /bookings/:id/reschedule":z.object({token:z.string(),start:z.string().datetime({offset:true})}),
 "POST /quotations":z.object({requirements:z.string(),quantity}),
 "POST /quotations/:id/respond":z.object({revision:z.number().int().positive(),accept:z.boolean()}),
 "POST /admin/orders/:id/shipments":z.object({courier:z.string(),awb:z.string(),items:z.array(z.object({itemId:id,quantity}))}),
 "PATCH /admin/shipments/:id":z.object({status:z.enum(["DELIVERED","RTO"])}),
 "POST /customisations/:id/artwork":z.object({mediaId:id})
 ,"POST /customisations/artwork/:id/respond":z.object({approve:z.boolean(),notes:z.string().optional()})
 ,"POST /admin/products":product
 ,"PUT /admin/products/:id":product
 ,"POST /admin/products/:id/variants":variant
 ,"PUT /admin/variants/:id":variant
 ,"POST /admin/categories":z.object({name:z.string(),slug:z.string(),parentId:id.optional()})
 ,"POST /admin/attributes":z.object({name:z.string(),values:z.array(z.string())})
 ,"PUT /admin/products/:id/customer-prices":z.object({userId:id,unitPrice:money})
 ,"POST /admin/products/:id/promotions":promotion
 ,"PUT /admin/promotions/:id":promotion
 ,"POST /admin/products/import":z.object({csv:z.string()})
 ,"POST /businesses/addresses":address
 ,"POST /admin/customers/:id/addresses":address
 ,"PUT /businesses/addresses/:id":address
 ,"PUT /businesses/me":z.object({name:z.string(),phone:z.string().optional(),gstin:z.string().optional(),type:z.string().optional(),website:z.string().optional()})
 ,"PUT /guest-cart":selection.or(z.tuple([]))
 ,"POST /admin/customisations":z.object({name:z.string(),config:customConfig,active:z.boolean().default(true)})
 ,"PUT /admin/customisations/:id":z.object({name:z.string(),config:customConfig,active:z.boolean().default(true)})
 ,"POST /admin/orders/:id/production":z.object({stage:z.enum(["IN_PROGRESS","QUALITY","REWORK","COMPLETE"]),assignedTo:id.optional(),estimatedCompletion:z.string().datetime().optional(),notes:z.string().optional()})
 ,"POST /admin/artwork/:id/review":z.object({approve:z.boolean(),proofMediaId:id.optional(),notes:z.string().optional()})
 ,"PUT /admin/quotations/:id":quoteOffer
 ,"POST /quotations/:id/price":z.object({billingId:id,shippingId:id,shippingMethod:z.enum(["DELIVERY","PICKUP"]).default("DELIVERY")})
 ,"POST /quotations/:id/convert":z.object({billingId:id,shippingId:id,expectedTotal:money,shippingMethod:z.enum(["DELIVERY","PICKUP"]).default("DELIVERY")})
 ,"PATCH /admin/leads/:id":z.object({stage:z.enum(["NEW","CONTACTED","QUALIFIED","PROPOSED","NEGOTIATION","WON","LOST"]).optional(),notes:z.string().optional(),followUp:z.string().datetime().nullable().optional(),assigneeId:id.nullable().optional()})
 ,"POST /admin/content":content
 ,"PUT /admin/content/:id":content
 ,"POST /admin/customers":contact.extend({business:z.string(),phone:z.string().optional(),gstin:z.string().optional(),verified:z.boolean().default(false)})
 ,"PATCH /admin/customers/:id":z.object({status:z.enum(["ACTIVE","BLOCKED","INACTIVE"]).optional(),verified:z.boolean().optional(),reason:z.string()})
 ,"POST /admin/roles":z.object({name:z.string(),permissions:z.array(z.string())})
 ,"PUT /admin/roles/:id":z.object({name:z.string(),permissions:z.array(z.string())})
 ,"POST /admin/staff":contact.extend({password:credential,roleId:id,totpSecret:z.string()})
 ,"PATCH /admin/staff/:id":z.object({status:z.enum(["ACTIVE","BLOCKED","INACTIVE"]),roleId:id.optional()})
 ,"PATCH /admin/media/:id":z.object({public:z.boolean()})
 ,"POST /feedback":z.object({orderId:id,rating:z.number().int().min(1).max(5),comment:z.string(),displayName:z.string()})
 ,"PATCH /admin/feedback/:id":z.object({status:z.enum(["PUBLISHED","REJECTED","ARCHIVED"]),featured:z.boolean().default(false),displayOrder:z.number().int().default(0),reason:z.string()})
 ,"POST /admin/invoices/:id/corrections":z.object({type:z.enum(["CREDIT_NOTE","DEBIT_NOTE"]),reason:z.string(),subtotal:money,cgst:money,sgst:money,igst:money})
 ,"PUT /admin/categories/:id":z.object({name:z.string(),slug:z.string(),parentId:id.nullable().default(null)})
 ,"PUT /admin/attributes/:id":z.object({name:z.string(),values:z.array(z.string())})
 ,"POST /admin/payments/:id/manual-refund":z.object({amount:money,reference:z.string(),reason:z.string()})
 ,"POST /admin/orders/:id/reconcile":z.object({action:z.enum(["RESUME","CANCEL_REFUNDED"]),reason:z.string()})
 ,"PATCH /admin/bookings/:id":z.object({status:z.enum(["CANCELLED","COMPLETED","NO_SHOW"]),reason:z.string()})
 ,"POST /enquiries":contact.extend({business:z.string().optional(),phone:z.string().optional(),notes:z.string().optional()})
 ,"POST /admin/leads":contact.extend({business:z.string().optional(),phone:z.string().optional(),notes:z.string().optional()})
 ,"POST /admin/leads/:id/activities":z.object({type:z.enum(["CALL","EMAIL","MESSAGE","NOTE","MEETING"]),notes:z.string()})
 ,"POST /payments/webhook":z.object({event:z.string(),payload:z.record(z.string(),z.unknown())})
};
const publicRoutes=new Set(["GET /products","GET /products/:slug","GET /products/:id/matrix","GET /categories","GET /settings/public","GET /bookings/slots","POST /bookings","POST /bookings/:id/cancel","POST /bookings/:id/reschedule","GET /customisations","GET /content/:kind","GET /content/:kind/:slug","POST /auth/login","POST /auth/register","POST /auth/refresh","POST /auth/verify-email","POST /auth/reset-password","POST /auth/forgot-password","POST /auth/resend-verification","POST /payments/webhook","GET /feedback","GET /guest-cart","POST /guest-cart","PUT /guest-cart"]);
const modelResponses:Record<string,string>={"GET /products":"Product[]","GET /products/:slug":"Product","GET /categories":"Category[]","GET /admin/products":"Product[]","POST /admin/products":"Product","PUT /admin/products/:id":"Product","POST /admin/products/:id/variants":"Variant","PUT /admin/variants/:id":"Variant","GET /admin/products/:id/promotions":"Promotion[]","POST /admin/products/:id/promotions":"Promotion","PUT /admin/promotions/:id":"Promotion","GET /businesses/me":"Business","PUT /businesses/me":"Business","GET /businesses/addresses":"Address[]","POST /businesses/addresses":"Address","PUT /businesses/addresses/:id":"Address","GET /cart":"CartItem[]","POST /checkout":"Order","POST /admin/orders":"Order","GET /orders":"Order[]","GET /orders/:id":"Order","GET /admin/orders":"Order[]","POST /admin/orders/:id/cancellations":"Cancellation","POST /admin/orders/:id/shipments":"Shipment","PATCH /admin/shipments/:id":"Shipment","GET /admin/payments":"Payment[]","POST /admin/payments/:id/refunds":"Refund","GET /customisations":"Customisation[]","POST /admin/customisations":"Customisation","PUT /admin/customisations/:id":"Customisation","GET /admin/bookings":"Booking[]","GET /admin/leads":"Lead[]","GET /quotations":"Quotation[]","GET /quotations/:id":"Quotation","GET /admin/quotations":"Quotation[]","POST /quotations/:id/convert":"Order","GET /content/:kind":"Content[]","GET /content/:kind/:slug":"Content","GET /admin/content":"Content[]","GET /admin/audit":"Audit[]","GET /admin/invoices":"Invoice[]","GET /admin/feedback":"Feedback[]","GET /feedback":"Feedback[]","GET /admin/notifications":"DeliveryLog[]"};
Object.assign(modelResponses,{"GET /admin/attributes":"Attribute[]","POST /admin/attributes":"Attribute","PUT /admin/attributes/:id":"Attribute","POST /admin/categories":"Category","PUT /admin/categories/:id":"Category","GET /admin/inventory/:id/movements":"Movement[]","POST /admin/inventory/:id/adjust":"Variant","GET /admin/customers":"User[]","GET /admin/customers/:id":"User","POST /admin/customers":"User","POST /admin/customers/:id/addresses":"Address","GET /admin/staff":"User[]","POST /admin/staff":"User","POST /admin/roles":"Role","GET /auth/sessions":"Session[]","GET /admin/jobs":"Job[]","GET /admin/media":"Media[]","PATCH /admin/media/:id":"Media","POST /media":"Media","GET /admin/orders/:id":"Order","POST /admin/orders/:id/cancel":"Order","POST /admin/orders/:id/reconcile":"Order","POST /admin/orders/:id/production":"ProductionJob","POST /admin/payments/manual":"Payment","POST /admin/payments/:id/manual-refund":"Refund","POST /admin/invoices/:id/corrections":"Invoice","POST /customisations/:id/artwork":"ArtworkRevision","POST /admin/artwork/:id/review":"OrderCustomisation","POST /customisations/artwork/:id/respond":"OrderCustomisation","POST /admin/leads":"Lead","PATCH /admin/leads/:id":"Lead","GET /admin/leads/:id/activities":"LeadActivity[]","POST /admin/leads/:id/activities":"LeadActivity","POST /quotations":"Quotation","PUT /admin/quotations/:id":"Quotation","POST /admin/content":"Content","PUT /admin/content/:id":"Content","POST /feedback":"Feedback","PATCH /admin/feedback/:id":"Feedback","PUT /admin/products/:id/customer-prices":"CustomerPrice"});
function modelSchema(modelName:string):Record<string,unknown>{
 if(modelName.endsWith("[]"))return {type:"array",items:modelSchema(modelName.slice(0,-2))};
 const model=Prisma.dmmf.datamodel.models.find(m=>m.name===modelName);
 if(!model)return {};
 const types:Record<string,object>={String:{type:"string"},Int:{type:"integer"},Boolean:{type:"boolean"},DateTime:{type:"string",format:"date-time"},BigInt:{type:"string"},Float:{type:"number"},Json:{}};
 const hidden=new Set(["passwordHash","totpSecret","lastTotpStep","tokenHash","hash","path","lockOwner","payload"]);
 return {type:"object",properties:Object.fromEntries(model.fields.filter(f=>f.kind==="scalar"&&!hidden.has(f.name)).map(f=>[f.name,{...types[f.type],...(!f.isRequired?{nullable:true}:{})}])),additionalProperties:true};
}
const scalarString={type:"string"},scalarInt={type:"integer"},scalarBool={type:"boolean"},dateTime={type:"string",format:"date-time"};
const object=(properties:Record<string,unknown>)=>({type:"object",properties});
const array=(items:unknown)=>({type:"array",items});
const nil={type:"object",nullable:true,enum:[null]};
const emptyResponses=new Set(["POST /auth/logout","POST /auth/logout-all","DELETE /auth/sessions/:id","POST /auth/forgot-password","POST /auth/resend-verification","POST /auth/verify-email","POST /auth/reset-password","POST /auth/change-password","PUT /businesses/addresses/:id","DELETE /businesses/addresses/:id","PUT /cart","DELETE /cart/:id","DELETE /cart","POST /payments/development/capture","POST /payments/webhook","POST /admin/payments/:id/reconcile","POST /quotations/:id/respond","POST /bookings/:id/cancel","POST /enquiries","PATCH /admin/customers/:id","PATCH /admin/staff/:id","POST /admin/jobs/:id/retry"]);
function operationData(key:string){
 if(emptyResponses.has(key))return nil;
 const item=object({variantId:scalarString,quantity:scalarInt});
 const bookingData=object({id:scalarString,start:dateTime,status:scalarString,token:scalarString});
 const composite:Record<string,unknown>={
 "POST /auth/register":object({id:scalarString}),
 "POST /auth/login":object({accessToken:scalarString,refreshToken:scalarString}),
 "POST /auth/refresh":object({accessToken:scalarString,refreshToken:scalarString}),
 "POST /payments/orders":object({id:scalarString,providerOrder:scalarString,amount:scalarInt,currency:scalarString,key:scalarString}),
 "POST /payments/verify":object({status:scalarString}),
 "POST /guest-cart":object({token:scalarString,items:array(item)}),
 "GET /guest-cart":object({items:array(item),expiresAt:dateTime}),
 "PUT /guest-cart":object({items:array(item)}),
 "POST /guest-cart/merge":array(item),
 "GET /bookings/slots":object({timeZone:scalarString,slots:array(dateTime)}),
 "POST /bookings":bookingData,
 "POST /bookings/:id/reschedule":bookingData,
 "PATCH /admin/bookings/:id":object({id:scalarString,status:scalarString}),
 "POST /admin/leads/:id/convert":object({userId:scalarString}),
 "POST /admin/products/import":object({imported:scalarInt}),
 "DELETE /media/:id":object({id:scalarString}),
 "PUT /admin/roles/:id":object({id:scalarString}),
 "GET /admin/roles":object({availablePermissions:array(scalarString),roles:modelSchema("Role[]")}),
 "GET /admin/settings":jsonSchema(settingsSchema),
 "PUT /admin/settings":jsonSchema(settingsSchema),
 "GET /settings/public":object({brand:scalarString,platformName:scalarString,logoMediaId:scalarString,faviconMediaId:scalarString,companyInformation:scalarString,contactPhone:scalarString,cancellationPolicy:scalarString,returnPolicy:scalarString,currency:scalarString,supportEmail:scalarString,showPrices:scalarBool,registrationEnabled:scalarBool,testimonialsVisible:scalarBool,portfolioVisible:scalarBool,featureFlags:{type:"object",additionalProperties:scalarBool},socialLinks:{type:"object",additionalProperties:scalarString},paymentMethods:array(scalarString)}),
 "GET /products/:id/matrix":array(object({id:scalarString,sku:scalarString,attributes:{type:"object",additionalProperties:true},available:scalarInt})),
 "GET /orders/:id/production":object({productionStatus:scalarString,customisations:array(modelSchema("OrderCustomisation")),production:modelSchema("ProductionJob")}),
 "GET /admin/inventory":array(object({id:scalarString,sku:scalarString,productId:scalarString,stock:scalarInt,reserved:scalarInt,damaged:scalarInt,incoming:scalarInt,inProduction:scalarInt,lowThreshold:scalarInt,available:scalarInt})),
 "GET /admin/dashboard":object({orders:scalarInt,counts:array(object({status:scalarString,_count:scalarInt})),revenue:object({total:scalarInt,paid:scalarInt,refunded:scalarInt}),customers:scalarInt,bookings:scalarInt,backlog:scalarInt}),
 "GET /admin/reports/sales":object({days:array(object({day:dateTime,orders:scalarString,gross:scalarString,net:scalarString,refunded:scalarString})),categories:array(object({id:scalarString,name:scalarString,units:scalarString,taxable:scalarString})),variants:array(object({id:scalarString,sku:scalarString,units:scalarString})),customers:array(object({customers:scalarString,repeatCustomers:scalarString})),leadStages:array(object({assigneeId:scalarString,stage:scalarString,_count:scalarInt})),production:array(object({status:scalarString,_count:scalarInt}))}),
 "GET /admin/system":object({database:scalarString,uptime:{type:"number"},memory:{type:"object",additionalProperties:scalarInt},jobs:array(object({status:scalarString,_count:scalarInt})),worker:object({lastCompletedAt:dateTime,healthy:scalarBool}),disk:object({freeBytes:scalarInt,totalBytes:scalarInt}),version:scalarString})
 };
 return composite[key]??(modelResponses[key]?modelSchema(modelResponses[key]):key.endsWith("/price")?object({lines:array(object({variantId:scalarString,productId:scalarString,quantity:scalarInt,unitPrice:scalarInt,subtotal:scalarInt,tax:scalarInt,madeToOrder:scalarBool,leadDays:scalarInt,snapshot:{type:"object",additionalProperties:true}})),customisations:array(object({serviceId:scalarString,variantId:scalarString,quantity:scalarInt,amount:scalarInt,tax:scalarInt,status:scalarString})),quantity:scalarInt,subtotal:scalarInt,shipping:scalarInt,shippingRule:scalarString,tax:scalarInt,total:scalarInt,currency:scalarString,leadDays:scalarInt}):{});
}
const errors={type:"object",properties:{success:{type:"boolean",enum:[false]},error:{type:"object",properties:{code:{type:"string"},message:{type:"string"},details:{type:"array",items:{}}}},requestId:{type:"string"}}};
function jsonSchema(value:z.ZodType){return z.toJSONSchema(value,{target:"openapi-3.0",io:"input",unrepresentable:"any"});}
export const documentRoute:SwaggerTransform=({schema,url,route})=>{
 if(!url.startsWith("/api/v1"))return {schema,url};
 const path=url.slice(7),method=String(route.method).toUpperCase(),key=method+" "+path;
 const body=bodies[key];
 const data=operationData(key);
 const properties=Object.fromEntries([...path.matchAll(/:([A-Za-z]+)/g)].map(m=>[m[1],{type:"string",...(m[1]==="id"?{format:"uuid"}:{})}]));
 const params=Object.keys(properties).length?{type:"object",properties,required:Object.keys(properties)}:undefined;
 const idempotent=["POST /checkout","POST /admin/orders","POST /admin/payments/:id/refunds","POST /admin/orders/:id/cancellations","POST /quotations/:id/convert","POST /admin/invoices/:id/corrections"].includes(key);
 const guest=path.startsWith("/guest-cart")&&key!=="POST /guest-cart";
 const envelope={description:"Success",type:"object",properties:{success:{type:"boolean",enum:[true]},message:{type:"string"},data,meta:{type:"object",additionalProperties:true}}};
 const query=key==="GET /products"?{type:"object",properties:{page:{type:"integer"},limit:{type:"integer"},q:{type:"string"},categoryId:{type:"string"},attribute:{type:"string"},value:{type:"string"},available:{type:"string"},featured:{type:"string"},minPrice:{type:"integer"},maxPrice:{type:"integer"},sort:{type:"string"}}}:key==="GET /bookings/slots"?{type:"object",properties:{date:{type:"string",format:"date"}},required:["date"]}:method==="GET"&&!path.match(/:|download/)?{type:"object",properties:{page:{type:"integer"},limit:{type:"integer"},from:{type:"string",format:"date-time"},to:{type:"string",format:"date-time"}}}:undefined;
 const binary=path.endsWith("/download")||path==="/media/:id"&&method==="GET";
 const csv=path.endsWith(".csv")||path.endsWith("/export");
 return {url,schema:{...schema,tags:[path.split("/")[1]??"api"],description:key+(path.startsWith("/admin/")?" (administrator permission required).":""),
 security:publicRoutes.has(key)||key==="POST /enquiries"?[]:[{bearerAuth:[]}],
 ...(body?{body:jsonSchema(body)}:key==="POST /media"?{consumes:["multipart/form-data"],body:object({file:{type:"string",format:"binary"}})}:{}),...(params?{params}:{}),...(query?{querystring:query}:{}),
 ...(idempotent?{headers:{type:"object",properties:{"idempotency-key":{type:"string"}},required:["idempotency-key"]}}:guest?{headers:{type:"object",properties:{"x-guest-cart":{type:"string"}},required:["x-guest-cart"]}}:key==="POST /payments/webhook"?{headers:object({"x-razorpay-signature":scalarString,"x-razorpay-event-id":scalarString})}:{}),
 ...(binary||csv?{produces:[csv?"text/csv":"application/octet-stream"]}:{}),
 response:{200:binary||csv?{description:"File content",type:"string",format:binary?"binary":"text"}:envelope,201:envelope,400:errors,401:errors,403:errors,404:errors,409:errors,429:errors,500:errors,...(schema?.response as Record<string,unknown>|undefined)}}};
};

