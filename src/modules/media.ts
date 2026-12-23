import type { FastifyInstance,FastifyReply } from "fastify";
import sharp from "sharp";
import { createHash,randomUUID } from "node:crypto";
import { mkdir,writeFile,unlink,readFile,stat,opendir } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { db } from "../core/db.js";
import { env } from "../core/config.js";
import { identity,id,invariant,ok,page,pageArgs } from "../core/http.js";
import { z } from "zod";
import { enqueue } from "../core/jobs.js";
const run=promisify(execFile);
async function processVideo(data:Buffer,fileId:string){
 const mp4=data.length>12&&data.subarray(4,8).toString()==="ftyp",webm=data.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));
 invariant(mp4||webm,"INVALID_FILE","Unsupported video format");
 const folder=safePath("temporary"),input=path.join(folder,fileId+(mp4?".mp4":".webm")),output=path.join(folder,fileId+".processed.mp4");
 await mkdir(folder,{recursive:true});await writeFile(input,data,{flag:"wx",mode:0o600});
 try{
 await run(env.FFMPEG_PATH,["-nostdin","-hide_banner","-loglevel","error","-protocol_whitelist","file,pipe","-threads","1","-i",input,"-t","120","-map","0:v:0","-map","0:a:0?","-vf","scale='min(1280,iw)':-2","-c:v","libx264","-threads","1","-preset","fast","-crf","25","-c:a","aac","-movflags","+faststart","-fs","25000000","-y",output],{timeout:120000,maxBuffer:1024*1024,windowsHide:true});
 const info=await stat(output);invariant(info.size>0&&info.size<25000000,"INVALID_FILE","Video output exceeds limits");
 return await readFile(output);
 }finally{await unlink(input).catch(()=>{});await unlink(output).catch(()=>{});}
}
export function safePath(relative:string){
 const root=path.resolve(env.STORAGE_PATH),full=path.resolve(root,relative);
 invariant(full.startsWith(root+path.sep),"INVALID_PATH","File unavailable",404);return full;
}
export function streamStored(reply:FastifyReply,relative:string,mime:string){
 const full=safePath(relative);
 if(env.NGINX_ACCEL)return reply.type(mime).header("X-Accel-Redirect","/_cozzon_media/"+relative.split("/").map(encodeURIComponent).join("/")).send();
 return reply.type(mime).send(createReadStream(full));
}
export const storedFileMode=env.NGINX_ACCEL?0o640:0o600;
export async function mediaRoutes(app:FastifyInstance){
 app.post("/media",{config:{rateLimit:{max:10,timeWindow:"1 minute"}}},async req=>{
 const u=await identity(req),file=await req.file();
 invariant(file,"MISSING_FILE","Media required");
 const data=await file.toBuffer();
 invariant(!file.file.truncated,"UPLOAD_LIMIT","File too large",413);
 const fileId=randomUUID();let output:Buffer,mime:string,extension:string;
 if(["video/mp4","video/webm"].includes(file.mimetype)){
 await identity(req,"media.manage");
 try{output=await processVideo(data,fileId);}catch{invariant(false,"INVALID_VIDEO","Video could not be safely processed",422);}
 mime="video/mp4";extension="mp4";
 }else{
 invariant(data.length<=8*1024*1024,"UPLOAD_LIMIT","Image exceeds 8 MB",413);
 let image=sharp(data,{limitInputPixels:25000000,failOn:"error"});
 const metadata=await image.metadata().catch(()=>null);
 invariant(metadata&&["jpeg","png","webp"].includes(metadata.format??""),"INVALID_FILE","Only JPEG, PNG and WebP images are accepted");
 image=image.rotate().resize({width:2000,height:2000,fit:"inside",withoutEnlargement:true});
 output=await image.webp({quality:85}).toBuffer();mime="image/webp";extension="webp";
 }
 const relative="private/"+fileId+"."+extension;
 const full=safePath(relative);await mkdir(path.dirname(full),{recursive:true,mode:env.NGINX_ACCEL?0o2750:0o700});await writeFile(full,output,{flag:"wx",mode:storedFileMode});
 try {const row=await db.media.create({data:{id:fileId,ownerId:u.id,path:relative,mime,bytes:output.length,sha256:createHash("sha256").update(output).digest("hex")}});return ok({id:row.id,mime:row.mime,bytes:row.bytes});}catch(e){await unlink(full).catch(()=>{});throw e;}
 });
 app.get("/media/:id",async(req,reply)=>{
 const mid=id.parse((req.params as {id:string}).id),row=await db.media.findUnique({where:{id:mid}});
 invariant(row&&!row.deletedAt,"NOT_FOUND","File not found",404);
 if(!row.public){const u=await identity(req);const proof=await db.artworkRevision.findFirst({where:{OR:[{proofMediaId:mid,customisation:{order:{userId:u.id}}},...(u.permissions.includes("customisations.manage")?[{mediaId:mid},{proofMediaId:mid}]:[])]},select:{id:true}});invariant(row.ownerId===u.id||u.permissions.includes("media.manage")||u.permissions.includes("*")||proof,"NOT_FOUND","File not found",404);}
 return streamStored(reply.header("Cache-Control",row.public?"public, max-age=3600":"private, no-store"),row.path,row.mime);
 });
 app.get("/admin/media",async req=>{
 await identity(req,"media.manage");return ok(await db.media.findMany({where:{deletedAt:null},...pageArgs(page.parse(req.query)),select:{id:true,mime:true,bytes:true,public:true,createdAt:true},orderBy:{createdAt:"desc"}}));
 });
 app.patch("/admin/media/:id",async req=>{
 const u=await identity(req,"media.manage"),mid=id.parse((req.params as {id:string}).id),b=z.object({public:z.boolean()}).strict().parse(req.body);
 return ok(await db.$transaction(async tx=>{
 const row=await tx.media.findUniqueOrThrow({where:{id:mid}});
 invariant(!row.deletedAt&&(row.ownerId===u.id||!b.public),"FORBIDDEN","Only available media uploaded by this staff account can be publicly published",403);
 const updated=await tx.media.update({where:{id:mid},data:{public:b.public},select:{id:true,public:true,mime:true,bytes:true}});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"VISIBILITY",entity:"Media",entityId:mid,after:{public:b.public}}});return updated;
 }));
 });
 app.delete("/media/:id",async req=>{
 const u=await identity(req),mid=id.parse((req.params as {id:string}).id);
 return ok(await db.$transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM Media WHERE id=${mid} FOR UPDATE`;
 const row=await tx.media.findUniqueOrThrow({where:{id:mid}});
 invariant(row.ownerId===u.id||u.permissions.includes("media.manage")||u.permissions.includes("*"),"NOT_FOUND","Media unavailable",404);
 invariant(!row.public,"MEDIA_REFERENCED","Unpublish media first",409);
 const artwork=await tx.artworkRevision.count({where:{OR:[{mediaId:mid},{proofMediaId:mid}]}});
 const products=await tx.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) n FROM Product WHERE JSON_CONTAINS(media,CAST(${JSON.stringify(mid)} AS JSON))`;
 const content=await tx.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) n FROM Content WHERE JSON_SEARCH(body,'one',${mid}) IS NOT NULL`;
 const business=await tx.$queryRaw<{n:bigint}[]>`SELECT COUNT(*) n FROM Setting WHERE JSON_SEARCH(value,'one',${mid}) IS NOT NULL`;
 invariant(!artwork&&!Number(products[0]?.n)&&!Number(content[0]?.n)&&!Number(business[0]?.n),"MEDIA_REFERENCED","Media is referenced by business records",409);
 await tx.media.update({where:{id:mid},data:{deletedAt:new Date()}});
 await enqueue(tx,"mediaCleanup","media-delete:"+mid,{mediaId:mid});
 await tx.audit.create({data:{actorId:u.id,requestId:req.id,action:"DELETE",entity:"Media",entityId:mid}});
 return {id:mid};
 }));
 });
 app.get("/invoices/:id/download",async(req,reply)=>{
 const u=await identity(req),row=await db.invoice.findUnique({where:{id:id.parse((req.params as {id:string}).id)},include:{order:{select:{userId:true}}}});
 invariant(row?.path&&(row.order.userId===u.id||u.permissions.includes("invoices.view")||u.permissions.includes("*")),"NOT_FOUND","Invoice unavailable",404);
 return streamStored(reply.header("Cache-Control","private, no-store").header("Content-Disposition",'attachment; filename="'+row.number.replace(/[^A-Za-z0-9-]/g,"_")+'.pdf"'),row.path,"application/pdf");
 });
}
export async function mediaCleanup(payload:unknown){
 const {mediaId}=z.object({mediaId:id}).parse(payload),row=await db.media.findUnique({where:{id:mediaId}});
 if(!row?.deletedAt)return;
 await unlink(safePath(row.path)).catch((error:NodeJS.ErrnoException)=>{if(error.code!=="ENOENT")throw error;});
}
export async function cleanupOrphanMedia(){
 const cutoff=Date.now()-86400000;
 for(const folder of ["private","temporary"]){
 const directory=await opendir(safePath(folder)).catch((error:NodeJS.ErrnoException)=>{if(error.code==="ENOENT")return null;throw error;});
 if(!directory)continue;
 for await(const entry of directory){
 if(!entry.isFile()||! /^[a-f0-9-]{36}(?:\.processed)?\.(?:webp|mp4|webm)$/.test(entry.name))continue;
 const relative=folder+"/"+entry.name,full=safePath(relative),info=await stat(full).catch(()=>null);
 if(!info||info.mtimeMs>cutoff)continue;
 if(folder==="private"&&await db.media.findUnique({where:{path:relative},select:{id:true}}))continue;
 await unlink(full).catch((error:NodeJS.ErrnoException)=>{if(error.code!=="ENOENT")throw error;});
 }
 }
}

