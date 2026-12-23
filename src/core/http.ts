import type { FastifyInstance, FastifyRequest } from "fastify";
import "@fastify/jwt";
import { ZodError, z } from "zod";
import { Prisma } from "@prisma/client";
import { db } from "./db.js";
export class ApiError extends Error {
  constructor(readonly statusCode:number, readonly code:string, message:string) { super(message); }
}
export function invariant(condition:unknown, code:string, message:string, status=400): asserts condition {
  if (!condition) throw new ApiError(status,code,message);
}
export const ok = <T>(data:T, message="Success") => ({success:true,message,data});
export const id = z.string().uuid();
export const page = z.object({page:z.coerce.number().int().min(1).default(1),limit:z.coerce.number().int().min(1).max(100).default(20)});
export const pageArgs = (q:z.infer<typeof page>) => ({skip:(q.page-1)*q.limit,take:q.limit});
export interface Principal { sub:string; sid:string }
declare module "@fastify/jwt" { interface FastifyJWT { payload:Principal; user:Principal } }
export async function identity(request:FastifyRequest, permission?:string) {
  try { await request.jwtVerify(); } catch { throw new ApiError(401,"UNAUTHENTICATED","Authentication required"); }
  const session=await db.session.findUnique({where:{id:request.user.sid},include:{user:{include:{roles:{include:{role:{include:{permissions:true}}}}}}}});
  invariant(session && session.userId===request.user.sub && !session.revokedAt && session.expiresAt>new Date() && session.user.status==="ACTIVE","UNAUTHENTICATED","Session unavailable",401);
  const permissions=session.user.roles.flatMap(r=>r.role.permissions.map(p=>p.permissionKey));
  request.auditActorId=session.userId;
  if(permission) invariant(permissions.includes(permission)||permissions.includes("*"),"FORBIDDEN","Permission required",403);
  return {id:session.userId,email:session.user.email,verified:!!session.user.verifiedAt,permissions};
}
declare module "fastify" { interface FastifyRequest { auditActorId?:string } }
export function errors(app:FastifyInstance) {
  app.setErrorHandler((error,req,reply)=>{
    if(error instanceof ZodError) return reply.code(400).send({success:false,error:{code:"VALIDATION",message:"Invalid request",details:error.issues},requestId:req.id});
    if(error instanceof ApiError) return reply.code(error.statusCode).send({success:false,error:{code:error.code,message:error.message},requestId:req.id});
    if(error instanceof Prisma.PrismaClientKnownRequestError && (["P2002","P2034"].includes(error.code)||(error.code==="P2010"&&["1213","1205"].includes(String(error.meta?.code))))) return reply.code(409).send({success:false,error:{code:"CONFLICT",message:"Concurrent or duplicate modification"},requestId:req.id});
    if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==="P2025")return reply.code(404).send({success:false,error:{code:"NOT_FOUND",message:"Record unavailable"},requestId:req.id});
    if(error instanceof Prisma.PrismaClientKnownRequestError&&error.code==="P2003")return reply.code(409).send({success:false,error:{code:"CONFLICT",message:"Related record unavailable or referenced"},requestId:req.id});
    req.log.error({err:error},"Request failed");
    const candidate=error as {statusCode?:number};
    const status=candidate.statusCode && candidate.statusCode<500 ? candidate.statusCode : 500;
    return reply.code(status).send({success:false,error:{code:status===500?"INTERNAL":"REQUEST_FAILED",message:status===500?"Internal server error":"Request rejected"},requestId:req.id});
  });
}

