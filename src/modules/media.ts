import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { createHash,randomUUID } from "node:crypto";
import { mkdir,writeFile,unlink } from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { db } from "../core/db.js";
import { env } from "../core/config.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { z } from "zod";
export function safePath(relative:string){
 const root=path.resolve(env.STORAGE_PATH),full=path.resolve(root,relative);
 invariant(full.startsWith(root+path.sep),"INVALID_PATH","File unavailable",404);return full;
}
export async function mediaRoutes(app:FastifyInstance){
 app.post("/media",{config:{rateLimit:{max:10,timeWindow:"1 minute"}}},async req=>{
 const u=await identity(req),file=await req.file();
 invariant(file,"MISSING_FILE","Image required");
 const data=await file.toBuffer();
 invariant(!file.file.truncated,"UPLOAD_LIMIT","File too large",413);
 let image=sharp(data,{limitInputPixels:25000000,failOn:"error"});
 const metadata=await image.metadata().catch(()=>null);
 invariant(metadata&&["jpeg","png","webp"].includes(metadata.format??""),"INVALID_FILE","Only JPEG, PNG and WebP images are accepted");
 image=image.rotate().resize({width:2000,height:2000,fit:"inside",withoutEnlargement:true});
 const output=await image.webp({quality:85}).toBuffer(),fileId=randomUUID(),relative="private/"+fileId+".webp";
 const full=safePath(relative);await mkdir(path.dirname(full),{recursive:true});await writeFile(full,output,{flag:"wx",mode:0o600});
 try {const row=await db.media.create({data:{id:fileId,ownerId:u.id,path:relative,mime:"image/webp",bytes:output.length,sha256:createHash("sha256").update(output).digest("hex")}});return ok({id:row.id,mime:row.mime,bytes:row.bytes});}catch(e){await unlink(full).catch(()=>{});throw e;}
 });
 app.get("/media/:id",async(req,reply)=>{
 const mid=id.parse((req.params as {id:string}).id),row=await db.media.findUnique({where:{id:mid}});
 invariant(row,"NOT_FOUND","File not found",404);
 if(!row.public){const u=await identity(req);invariant(row.ownerId===u.id||u.permissions.includes("media.manage")||u.permissions.includes("*"),"NOT_FOUND","File not found",404);}
 return reply.header("Cache-Control",row.public?"public, max-age=3600":"private, no-store").type(row.mime).send(createReadStream(safePath(row.path)));
 });
 app.get("/admin/media",async req=>{
 await identity(req,"media.manage");return ok(await db.media.findMany({...pageArgs(page.parse(req.query)),select:{id:true,mime:true,bytes:true,public:true,createdAt:true},orderBy:{createdAt:"desc"}}));
 });
 app.patch("/admin/media/:id",async req=>{
 const u=await identity(req,"media.manage"),mid=id.parse((req.params as {id:string}).id),b=z.object({public:z.boolean()}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const row=await tx.media.findUniqueOrThrow({where:{id:mid}});
 invariant(row.ownerId===u.id||!b.public,"FORBIDDEN","Only media uploaded by this staff account can be publicly published",403);
 const updated=await tx.media.update({where:{id:mid},data:{public:b.public},select:{id:true,public:true,mime:true,bytes:true}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"VISIBILITY",entity:"Media",entityId:mid,after:{public:b.public}}});return updated;
 }));
 });
 app.get("/invoices/:id/download",async(req,reply)=>{
 const u=await identity(req),row=await db.invoice.findUnique({where:{id:id.parse((req.params as {id:string}).id)},include:{order:{select:{userId:true}}}});
 invariant(row?.path&&(row.order.userId===u.id||u.permissions.includes("invoices.view")||u.permissions.includes("*")),"NOT_FOUND","Invoice unavailable",404);
 return reply.header("Cache-Control","private, no-store").header("Content-Disposition",'attachment; filename="'+row.number+'.pdf"').type("application/pdf").send(createReadStream(safePath(row.path)));
 });
}

