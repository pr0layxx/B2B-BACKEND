import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import argon2 from "argon2";
import { z } from "zod";
import { Secret } from "otpauth";
import { encryptSecret } from "../src/core/encryption.js";
const db=new PrismaClient();
try {
 const input=z.object({ADMIN_EMAIL:z.string().email(),ADMIN_PASSWORD:z.string().min(16),ADMIN_TOTP_SECRET:z.string().min(16)}).parse(process.env);
 Secret.fromBase32(input.ADMIN_TOTP_SECRET);
 const hash=await argon2.hash(input.ADMIN_PASSWORD,{type:argon2.argon2id});
 await db.$transaction(async tx=>{
 const permission=await tx.permission.upsert({where:{key:"*"},create:{key:"*"},update:{}});
 const role=await tx.role.upsert({where:{name:"Super Admin"},create:{name:"Super Admin",permissions:{create:{permissionKey:permission.key}}},update:{}});
 const existing=await tx.user.findUnique({where:{email:input.ADMIN_EMAIL.toLowerCase()}});
 if(existing)throw new Error("Admin email already exists; use account recovery rather than overwriting");
 await tx.user.create({data:{email:input.ADMIN_EMAIL.toLowerCase(),name:"Administrator",passwordHash:hash,totpSecret:encryptSecret(input.ADMIN_TOTP_SECRET),verifiedAt:new Date(),roles:{create:{roleId:role.id}}}});
 });
}finally{await db.$disconnect();}

