import cron from "node-cron";
import pino from "pino";
import { db } from "./core/db.js";
import { env } from "./core/config.js";
import { enqueue,work } from "./core/jobs.js";
import { expireOrders } from "./modules/orders.js";
import { refundJob } from "./modules/payments.js";
import { email,invoice } from "./job-handlers.js";
const logger=pino({level:env.LOG_LEVEL});
const controller=new AbortController();
const task=cron.schedule("* * * * *",()=>{
 void enqueue(db,"expire","expire:"+Math.floor(Date.now()/60000),{}).catch(e=>logger.error({err:e},"Schedule failed"));
});
for(const signal of ["SIGINT","SIGTERM"] as const)process.once(signal,()=>{task.stop();controller.abort();});
await db.$connect();
await work({email,invoice,expire:expireOrders,refund:refundJob},controller.signal);
await db.$disconnect();

