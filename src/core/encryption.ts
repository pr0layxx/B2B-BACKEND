import { createCipheriv,createDecipheriv,randomBytes } from "node:crypto";
import { env } from "./config.js";
const key=Buffer.from(env.TOTP_ENCRYPTION_KEY,"hex");
export function encryptSecret(value:string) {
 const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,nonce);
 const encrypted=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]);
 return [nonce,cipher.getAuthTag(),encrypted].map(v=>v.toString("base64url")).join(".");
}
export function decryptSecret(value:string) {
 const parts=value.split(".").map(v=>Buffer.from(v,"base64url"));
 if(parts.length!==3||parts[0]?.length!==12||parts[1]?.length!==16||!parts[2])throw new Error("Invalid encrypted secret");
 const decipher=createDecipheriv("aes-256-gcm",key,parts[0]);
 decipher.setAuthTag(parts[1]);
 return Buffer.concat([decipher.update(parts[2]),decipher.final()]).toString("utf8");
}
