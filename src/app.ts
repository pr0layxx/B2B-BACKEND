import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import multipart from "@fastify/multipart";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import { randomUUID } from "node:crypto";
import { env } from "./core/config.js";
import { db } from "./core/db.js";
import { errors,ok } from "./core/http.js";
import { authRoutes } from "./modules/auth.js";
import { catalogRoutes } from "./modules/catalog.js";
import { commerceRoutes } from "./modules/orders.js";
import { paymentRoutes } from "./modules/payments.js";
import { salesRoutes } from "./modules/sales.js";
import { adminRoutes } from "./modules/admin.js";
import { mediaRoutes } from "./modules/media.js";
import { customRoutes } from "./modules/customisations.js";
import { documentRoute } from "./core/openapi.js";
import { guestCartRoutes } from "./modules/guest-cart.js";
import { invoiceRoutes } from "./modules/invoices.js";
import { feedbackRoutes,reportRoutes } from "./modules/reports.js";
import { quotationDocumentRoutes } from "./modules/quotation-documents.js";
export async function buildApp(){
 const app=Fastify({logger:{level:env.LOG_LEVEL,redact:["req.headers.authorization","req.headers.cookie","res.headers.set-cookie","password","passwordHash","token","refreshToken","totpSecret"]},genReqId:()=>randomUUID(),bodyLimit:1024*1024,requestTimeout:30000,trustProxy:"127.0.0.1"});
 errors(app);
 app.addHook("onResponse",async(req,reply)=>{
 const route=req.routeOptions.url;
 if(req.auditActorId&&route?.startsWith("/api/v1/admin/")&&["POST","PUT","PATCH","DELETE"].includes(req.method)&&reply.statusCode<400){
 try{if(!await db.audit.findFirst({where:{requestId:req.id}}))await db.audit.create({data:{actorId:req.auditActorId,requestId:req.id,action:req.method,entity:"AdminOperation",entityId:route,after:{statusCode:reply.statusCode}}});}catch(error){req.log.error({err:error},"Administrative audit persistence failed");}
 }
 });
 await app.register(cors,{origin:env.ALLOWED_ORIGINS,credentials:false,methods:["GET","POST","PUT","PATCH","DELETE","OPTIONS"],allowedHeaders:["Authorization","Content-Type","Idempotency-Key","X-Guest-Cart"]});
 await app.register(helmet);
 await app.register(jwt,{secret:env.JWT_ACCESS_SECRET,sign:{algorithm:"HS256"},verify:{algorithms:["HS256"],requiredClaims:["exp","iat","sub","sid"]}});
 await app.register(rateLimit,{max:env.RATE_LIMIT_PER_MINUTE,timeWindow:"1 minute"});
 await app.register(multipart,{limits:{fileSize:25*1024*1024,files:1,fields:2}});
 await app.register(swagger,{transform:documentRoute,openapi:{info:{title:"CozzoN B2B API",version:"0.2.0"},components:{securitySchemes:{bearerAuth:{type:"http",scheme:"bearer",bearerFormat:"JWT"}}}}});
 if(env.NODE_ENV!=="production")await app.register(swaggerUI,{routePrefix:"/docs"});
 app.get("/health/live",async()=>ok({status:"live",version:"0.2.0"}));
 app.get("/health/ready",async(_req,reply)=>{try{await db.$queryRaw`SELECT 1`;return ok({status:"ready"});}catch{return reply.code(503).send({success:false,error:{code:"NOT_READY",message:"Database unavailable"}});}});
 await app.register(authRoutes,{prefix:"/api/v1/auth"});
 for(const routes of [catalogRoutes,commerceRoutes,paymentRoutes,salesRoutes,adminRoutes,mediaRoutes,customRoutes,guestCartRoutes,invoiceRoutes,feedbackRoutes,reportRoutes,quotationDocumentRoutes])await app.register(routes,{prefix:"/api/v1"});
 app.addHook("onClose",async()=>{await db.$disconnect();});
 return app;
}

