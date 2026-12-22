import { buildApp } from "./app.js";
import { env } from "./core/config.js";
import { db } from "./core/db.js";
const app=await buildApp();
try {await db.$connect();await app.listen({port:env.PORT,host:"127.0.0.1"});}
catch(error){app.log.error({err:error},"Startup failed");await app.close();process.exitCode=1;}
for(const signal of ["SIGINT","SIGTERM"] as const) process.once(signal,()=>{void app.close();});

