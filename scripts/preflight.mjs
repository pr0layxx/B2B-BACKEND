import "dotenv/config";
import { mkdir,writeFile,unlink,statfs } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { db } from "../dist/core/db.js";
import { env } from "../dist/core/config.js";
import { settings } from "../dist/core/settings.js";
const run=promisify(execFile);
try{
 await db.$queryRaw`SELECT 1`;
 const s=await settings(true);
 if(env.NODE_ENV==="production"&&(!s.gstin||!s.companyAddress))throw new Error("Configure seller GSTIN and registered office via settings before go-live");
 await mkdir(env.STORAGE_PATH,{recursive:true});
 const probe=path.resolve(env.STORAGE_PATH,".preflight-"+randomUUID());
 await writeFile(probe,"storage probe",{flag:"wx",mode:0o600});
 await unlink(probe);
 const disk=await statfs(env.STORAGE_PATH);
 if(disk.bsize*disk.bavail<500*1024*1024)throw new Error("Storage free space below 500 MB");
 await run(env.FFMPEG_PATH,["-version"],{timeout:10000,windowsHide:true,maxBuffer:1024*1024});
 console.log(JSON.stringify({database:"ready",storage:"writable",ffmpeg:"available",availableBytes:disk.bsize*disk.bavail,mode:env.NODE_ENV}));
}finally{await db.$disconnect();}
