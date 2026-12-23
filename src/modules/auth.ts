import type { FastifyInstance } from "fastify";
import { z } from "zod";
import argon2 from "argon2";
import { randomBytes,createHash } from "node:crypto";
import { createSigner,createVerifier } from "fast-jwt";
import { TOTP,Secret } from "otpauth";
import { db,type Tx } from "../core/db.js";
import { env } from "../core/config.js";
import { ApiError,identity,invariant,ok,id } from "../core/http.js";
import { enqueue } from "../core/jobs.js";
import { settings } from "../core/settings.js";
import { decryptSecret } from "../core/encryption.js";
const password=z.string().min(12).max(128);
const email=z.string().email().max(254).transform(v=>v.toLowerCase());
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const opaque=()=>randomBytes(32).toString("base64url");
const signRefresh=createSigner({key:env.JWT_REFRESH_SECRET,algorithm:"HS256",expiresIn:"30d"});
const decodeRefresh=createVerifier({key:env.JWT_REFRESH_SECRET,algorithms:["HS256"],requiredClaims:["exp","iat","sid","jti","typ"]});
const refresh=(sid:string)=>signRefresh({sid,jti:opaque(),typ:"refresh"});
function verifyRefresh(value:string) {
 try {return z.object({sid:id,typ:z.literal("refresh"),jti:z.string()}).parse(decodeRefresh(value)).sid;}
 catch {throw new ApiError(401,"INVALID_REFRESH","Invalid refresh token");}
}
async function issueToken(tx:Tx,userId:string,to:string,purpose:string) {
 const token=opaque();
 await tx.authToken.create({data:{hash:digest(token),userId,purpose,expiresAt:new Date(Date.now()+3600000)}});
 await enqueue(tx,"email",purpose+":"+digest(token),{to,template:purpose,variables:{token}});
}
async function sendToken(userId:string,to:string,purpose:string){return db.$transaction(tx=>issueToken(tx,userId,to,purpose));}
async function failedLogin(userId:string){
 await db.$executeRaw`UPDATE User SET failedLogins=IF(lockedUntil IS NOT NULL AND lockedUntil<UTC_TIMESTAMP(3),1,failedLogins+1),lockedUntil=IF(failedLogins>=5,DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 15 MINUTE),NULL) WHERE id=${userId}`;
}
let dummyHash:Promise<string>|undefined;
export async function authRoutes(app:FastifyInstance) {
 app.post("/register",async(req,reply)=>{
 const b=z.object({name:z.string().min(1).max(100),email,password,business:z.string().min(1).max(150),phone:z.string().max(30).optional(),gstin:z.string().regex(/^[0-9A-Z]{15}$/).optional()}).strict().parse(req.body);
 const s=await settings();invariant(s.registrationEnabled,"REGISTRATION_DISABLED","Registration unavailable",403);invariant(!s.requireGstin||b.gstin,"GSTIN_REQUIRED","GSTIN required");
 const hash=await argon2.hash(b.password,{type:argon2.argon2id});
 const u=await db.$transaction(async tx=>{
 await tx.role.createMany({data:[{name:"Customer"}],skipDuplicates:true});
 const role=await tx.role.findUniqueOrThrow({where:{name:"Customer"}});
 const user=await tx.user.create({data:{name:b.name,email:b.email,passwordHash:hash,business:{create:{name:b.business,phone:b.phone,gstin:b.gstin}},roles:{create:{roleId:role.id}}}});
 await tx.lead.upsert({where:{email:b.email},create:{email:b.email,name:b.name,business:b.business,phone:b.phone,source:"REGISTRATION"},update:{}});
 await issueToken(tx,user.id,user.email,"verify");
 return user;
 });return reply.code(201).send(ok({id:u.id}));
 });
 app.post("/login",{config:{rateLimit:{max:10,timeWindow:"1 minute"}}},async req=>{
 const b=z.object({email,password:z.string().max(128),totp:z.string().regex(/^\d{6}$/).optional()}).parse(req.body);
 const u=await db.user.findUnique({where:{email:b.email},include:{roles:{include:{role:{include:{permissions:true}}}}}});
 if(!u){dummyHash??=argon2.hash(opaque(),{type:argon2.argon2id});await argon2.verify(await dummyHash,b.password);throw new ApiError(401,"INVALID_LOGIN","Invalid credentials");}
 invariant(u.status==="ACTIVE"&&(!u.lockedUntil||u.lockedUntil<new Date()),"INVALID_LOGIN","Invalid credentials",401);
 const valid=await argon2.verify(u.passwordHash,b.password);
 if(!valid){await failedLogin(u.id);throw new ApiError(401,"INVALID_LOGIN","Invalid credentials");}
 const admin=u.roles.some(r=>r.role.permissions.length>0);
 let step:bigint|undefined;
 if(admin){
 const timestamp=Date.now(),delta=u.totpSecret&&b.totp?new TOTP({secret:Secret.fromBase32(decryptSecret(u.totpSecret))}).validate({token:b.totp,window:1,timestamp}):null;
 if(delta===null){await failedLogin(u.id);throw new ApiError(401,"TOTP_REQUIRED","Valid administrator TOTP required");}
 step=BigInt(Math.floor(timestamp/30000)+delta);
 }
 const sid=crypto.randomUUID(), token=refresh(sid);
 await db.$transaction(async tx=>{
 const changed=await tx.user.updateMany({where:{id:u.id,status:"ACTIVE",passwordHash:u.passwordHash,OR:[{lockedUntil:null},{lockedUntil:{lt:new Date()}}],...(step!==undefined?{AND:[{OR:[{lastTotpStep:null},{lastTotpStep:{lt:step}}]}]}:{})},data:{failedLogins:0,lockedUntil:null,firstLogin:u.firstLogin??new Date(),lastLogin:new Date(),lastTotpStep:step}});
 invariant(changed.count,"INVALID_LOGIN","Credentials changed or TOTP already used",401);
 await tx.session.create({data:{id:sid,userId:u.id,tokenHash:digest(token),expiresAt:new Date(Date.now()+30*86400000)}});
 });
 return ok({accessToken:app.jwt.sign({sub:u.id,sid},{expiresIn:"10m"}),refreshToken:token});
 });
 app.post("/refresh",async req=>{
 const {refreshToken}=z.object({refreshToken:z.string().max(1000)}).parse(req.body);
 const sid=verifyRefresh(refreshToken), token=refresh(sid);
 const result=await db.$transaction(async tx=>{
 const s=await tx.session.findUnique({where:{id:sid},include:{user:true}});
 if(!s||s.revokedAt||s.expiresAt<=new Date()||s.user.status!=="ACTIVE")return null;
 const count=await tx.session.updateMany({where:{id:sid,tokenHash:digest(refreshToken),revokedAt:null},data:{tokenHash:digest(token)}});
 if(!count.count){await tx.session.update({where:{id:sid},data:{revokedAt:new Date()}});return null;}
 return s;
 });
 invariant(result,"INVALID_REFRESH","Session unavailable",401);
 return ok({accessToken:app.jwt.sign({sub:result.userId,sid},{expiresIn:"10m"}),refreshToken:token});
 });
 app.post("/logout",async req=>{await identity(req);await db.session.update({where:{id:req.user.sid},data:{revokedAt:new Date()}});return ok(null);});
 app.post("/logout-all",async req=>{const u=await identity(req);await db.session.updateMany({where:{userId:u.id,revokedAt:null},data:{revokedAt:new Date()}});return ok(null);});
 app.get("/sessions",async req=>{const u=await identity(req);return ok(await db.session.findMany({where:{userId:u.id},select:{id:true,createdAt:true,expiresAt:true,revokedAt:true},take:100,orderBy:{createdAt:"desc"}}));});
 app.delete("/sessions/:id",async req=>{const u=await identity(req);await db.session.updateMany({where:{id:id.parse((req.params as {id:string}).id),userId:u.id},data:{revokedAt:new Date()}});return ok(null);});
 app.post("/forgot-password",{config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async req=>{const b=z.object({email}).parse(req.body);const u=await db.user.findUnique({where:{email:b.email}});if(u&&u.status==="ACTIVE")await sendToken(u.id,u.email,"reset");return ok(null);});
 app.post("/resend-verification",{config:{rateLimit:{max:5,timeWindow:"1 minute"}}},async req=>{const b=z.object({email}).parse(req.body);const u=await db.user.findUnique({where:{email:b.email}});if(u&&!u.verifiedAt&&u.status==="ACTIVE")await sendToken(u.id,u.email,"verify");return ok(null);});
 for(const purpose of ["verify","reset"] as const) app.post(purpose==="verify"?"/verify-email":"/reset-password",async req=>{
 const b=z.object({token:z.string().max(128),password:purpose==="reset"?password:password.optional()}).parse(req.body);
 const hash=digest(b.token);
 const newHash=purpose==="reset"?await argon2.hash(b.password!):undefined;
 await db.$transaction(async tx=>{
 const token=await tx.authToken.findUnique({where:{hash}});
 invariant(token&&token.purpose===purpose&&!token.usedAt&&token.expiresAt>new Date(),"INVALID_TOKEN","Token expired or invalid");
 const consumed=await tx.authToken.updateMany({where:{hash,usedAt:null},data:{usedAt:new Date()}});invariant(consumed.count,"INVALID_TOKEN","Token already used");
 await tx.user.update({where:{id:token.userId},data:purpose==="verify"?{verifiedAt:new Date()}:{passwordHash:newHash,failedLogins:0,lockedUntil:null}});
 if(purpose==="reset"){await tx.session.updateMany({where:{userId:token.userId},data:{revokedAt:new Date()}});await tx.authToken.updateMany({where:{userId:token.userId,purpose:"reset",usedAt:null},data:{usedAt:new Date()}});}
 });return ok(null);
 });
 app.post("/change-password",async req=>{
 const u=await identity(req),b=z.object({current:z.string().max(128),password}).parse(req.body);
 const row=await db.user.findUniqueOrThrow({where:{id:u.id}});invariant(await argon2.verify(row.passwordHash,b.current),"INVALID_PASSWORD","Incorrect password",401);
 const hash=await argon2.hash(b.password);
 await db.$transaction([db.user.update({where:{id:u.id},data:{passwordHash:hash}}),db.session.updateMany({where:{userId:u.id},data:{revokedAt:new Date()}})]);return ok(null);
 });
}

