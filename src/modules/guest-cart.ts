import type { FastifyInstance,FastifyRequest } from "fastify";
import { randomBytes,createHash } from "node:crypto";
import { z } from "zod";
import { db,json,type Tx } from "../core/db.js";
import { identity,invariant,ok } from "../core/http.js";
import { settings } from "../core/settings.js";
import { selection } from "./pricing.js";
const itemsSchema=selection.or(z.tuple([]));
const tokenHash=(token:string)=>createHash("sha256").update(token).digest("hex");
const token=(req:FastifyRequest)=>tokenHash(z.string().regex(/^[A-Za-z0-9_-]{43}$/).parse(req.headers["x-guest-cart"]));
async function validateItems(tx:Tx,items:z.infer<typeof itemsSchema>){
 const visible=await tx.variant.count({where:{id:{in:items.map(x=>x.variantId)},active:true,product:{status:"ACTIVE"}}});
 invariant(visible===items.length,"INVALID_VARIANT","One or more variants unavailable");
}
export async function guestCartRoutes(app:FastifyInstance){
 app.post("/guest-cart",async()=>{
 invariant((await settings()).guestCart,"GUEST_CART_DISABLED","Guest carts disabled",403);
 const secret=randomBytes(32).toString("base64url");
 await db.guestCart.create({data:{hash:tokenHash(secret),items:[],expiresAt:new Date(Date.now()+30*86400000)}});
 return ok({token:secret,items:[]});
 });
 app.get("/guest-cart",async req=>{
 const cart=await db.guestCart.findUnique({where:{hash:token(req)}});
 invariant(cart&&cart.expiresAt>new Date(),"NOT_FOUND","Cart unavailable",404);
 return ok({items:itemsSchema.parse(cart.items),expiresAt:cart.expiresAt});
 });
 app.put("/guest-cart",async req=>{
 const hash=token(req),items=itemsSchema.parse(req.body);
 invariant((await settings()).guestCart,"GUEST_CART_DISABLED","Guest carts disabled",403);
 await db.$transaction(async tx=>{
 await validateItems(tx,items);
 const count=await tx.guestCart.updateMany({where:{hash,expiresAt:{gt:new Date()}},data:{items:json(items),expiresAt:new Date(Date.now()+30*86400000)}});
 invariant(count.count,"NOT_FOUND","Cart unavailable",404);
 });return ok({items});
 });
 app.post("/guest-cart/merge",async req=>{
 const u=await identity(req),hash=token(req);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM User WHERE id=${u.id} FOR UPDATE`;
 await tx.$queryRaw`SELECT hash FROM GuestCart WHERE hash=${hash} FOR UPDATE`;
 const cart=await tx.guestCart.findUnique({where:{hash}});
 invariant(cart&&cart.expiresAt>new Date(),"NOT_FOUND","Cart unavailable",404);
 const guest=itemsSchema.parse(cart.items);
 await validateItems(tx,guest);
 const existing=await tx.cartItem.findMany({where:{userId:u.id},take:251});
 const quantities=new Map(existing.map(i=>[i.variantId,i.quantity]));
 for(const i of guest)quantities.set(i.variantId,(quantities.get(i.variantId)??0)+i.quantity);
 invariant(quantities.size<=250&&[...quantities.values()].every(q=>q<=100000),"CART_LIMIT","Merged cart exceeds limits",409);
 for(const i of guest)await tx.cartItem.upsert({where:{userId_variantId:{userId:u.id,variantId:i.variantId}},create:{...i,userId:u.id},update:{quantity:quantities.get(i.variantId)!}});
 await tx.guestCart.delete({where:{hash}});
 return [...quantities].map(([variantId,quantity])=>({variantId,quantity}));
 }));
 });
}
