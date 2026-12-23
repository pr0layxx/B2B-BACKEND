import cron from "node-cron";
import pino from "pino";
import { db } from "./core/db.js";
import { env } from "./core/config.js";
import { enqueue,work } from "./core/jobs.js";
import { expireOrders } from "./modules/orders.js";
import { refundJob,reconcilePayments,reconcilePayment,reconcileRefund,replayWebhook } from "./modules/payments.js";
import { z } from "zod";
import { email,invoice } from "./job-handlers.js";
import { correctionJob } from "./modules/invoices.js";
import { mediaCleanup,cleanupOrphanMedia } from "./modules/media.js";
import { quotationPdf } from "./modules/quotation-documents.js";
import { followUpReminders } from "./modules/sales.js";
const logger=pino({level:env.LOG_LEVEL});
const controller=new AbortController();
const task=cron.schedule("* * * * *",()=>{
 void enqueue(db,"expire","expire:"+Math.floor(Date.now()/60000),{}).catch(e=>logger.error({err:e},"Schedule failed"));
 void enqueue(db,"reconcile","reconcile:"+Math.floor(Date.now()/60000),{}).catch(e=>logger.error({err:e},"Reconciliation schedule failed"));
 void enqueue(db,"orphanCleanup","orphan-cleanup:"+Math.floor(Date.now()/3600000),{}).catch(e=>logger.error({err:e},"Orphan cleanup schedule failed"));
 void enqueue(db,"followups","followups:"+Math.floor(Date.now()/300000),{}).catch(e=>logger.error({err:e},"Follow-up schedule failed"));
});
for(const signal of ["SIGINT","SIGTERM"] as const)process.once(signal,()=>{task.stop();controller.abort();});
await db.$connect();
await work({email,invoice,correction:correctionJob,mediaCleanup,orphanCleanup:cleanupOrphanMedia,quotationPdf,followups:followUpReminders,expire:expireOrders,refund:refundJob,reconcile:reconcilePayments,reconcilePayment:async p=>reconcilePayment(z.object({paymentId:z.string().uuid()}).parse(p).paymentId),reconcileRefund,replayWebhook},controller.signal);
await db.$disconnect();

