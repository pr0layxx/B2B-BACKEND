import "dotenv/config";
import { readFile } from "node:fs/promises";
import { db } from "../dist/core/db.js";
import { settingsSchema,updateSettings } from "../dist/core/settings.js";
const file=process.env.BUSINESS_SETTINGS_FILE,email=process.env.ADMIN_EMAIL;
if(!file||!email)throw new Error("Set BUSINESS_SETTINGS_FILE and ADMIN_EMAIL");
try{
 const admin=await db.user.findFirst({where:{email:email.toLowerCase(),status:"ACTIVE",roles:{some:{role:{permissions:{some:{permissionKey:"*"}}}}}},select:{id:true}});
 if(!admin)throw new Error("Bootstrap Super Admin first");
 if(await db.setting.findUnique({where:{key:"business"}}))throw new Error("Business settings already exist; use the administrator settings API");
 const settings=settingsSchema.parse(JSON.parse(await readFile(file,"utf8")));
 await updateSettings(settings,admin.id,"initial-business-settings");
 console.log("Initial business settings persisted.");
}finally{await db.$disconnect();}
