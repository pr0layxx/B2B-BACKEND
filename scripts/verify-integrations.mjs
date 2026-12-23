import "dotenv/config";
import nodemailer from "nodemailer";
if(process.env.NODE_ENV==="production"||!process.env.RAZORPAY_KEY_ID?.startsWith("rzp_test_"))throw new Error("Use non-production Razorpay test credentials only");
const key=process.env.RAZORPAY_KEY_ID,secret=process.env.RAZORPAY_KEY_SECRET;
if(!secret||!process.env.SMTP_HOST)throw new Error("Razorpay test and SMTP settings required");
const r=await fetch("https://api.razorpay.com/v1/orders?count=1",{headers:{Authorization:"Basic "+Buffer.from(key+":"+secret).toString("base64")},signal:AbortSignal.timeout(15000)});
if(!r.ok)throw new Error("Razorpay test authentication failed ("+r.status+")");
const port=Number(process.env.SMTP_PORT??587),transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port,secure:port===465,requireTLS:port!==465,auth:process.env.SMTP_USER?{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD}:undefined,connectionTimeout:15000,socketTimeout:30000});
await transport.verify();
if(process.env.SMTP_TEST_RECIPIENT){
 await transport.sendMail({from:process.env.SMTP_FROM,to:process.env.SMTP_TEST_RECIPIENT,subject:"CozzoN test delivery",text:"This is an explicitly configured test message."});
 console.log("SMTP test message accepted by server.");
}
console.log("Razorpay test authentication and SMTP connection verified.");
transport.close();
