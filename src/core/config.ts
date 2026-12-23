import "dotenv/config";
import { z } from "zod";
const secret = z.string().min(32);
export const env = z.object({
  NODE_ENV: z.enum(["development","test","production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100000).default(120),
  DATABASE_URL: z.string().startsWith("mysql://"),
  JWT_ACCESS_SECRET: secret, JWT_REFRESH_SECRET: secret,
  TOTP_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/),
  ALLOWED_ORIGINS: z.string().transform(s => s.split(",").map(x => new URL(x.trim()).origin)),
  PUBLIC_URL: z.string().url(), STORAGE_PATH: z.string().default("./storage"),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  NGINX_ACCEL: z.enum(["true","false"]).default("false").transform(v=>v==="true"),
  LOG_LEVEL: z.enum(["debug","info","warn","error"]).default("info"),
  PAYMENT_MODE: z.enum(["development","razorpay"]).default("development"),
  RAZORPAY_KEY_ID: z.string().optional(), RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  SMTP_HOST: z.string().optional(), SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(), SMTP_PASSWORD: z.string().optional(), SMTP_FROM: z.string()
}).superRefine((v,c) => {
  if (v.JWT_ACCESS_SECRET === v.JWT_REFRESH_SECRET) c.addIssue({code:"custom",message:"JWT secrets must differ"});
  if (v.NODE_ENV === "production" && (v.PAYMENT_MODE !== "razorpay" || !v.SMTP_HOST || !v.PUBLIC_URL.startsWith("https://"))) c.addIssue({code:"custom",message:"Production requires real payments, SMTP and HTTPS"});
  if (v.NODE_ENV === "production" && (!v.RAZORPAY_KEY_ID?.startsWith("rzp_live_") || v.ALLOWED_ORIGINS.some(origin=>!origin.startsWith("https://")) || [v.JWT_ACCESS_SECRET,v.JWT_REFRESH_SECRET].some(s=>/replace-with|local-test|change-me/i.test(s)))) c.addIssue({code:"custom",message:"Production requires live Razorpay, HTTPS origins and non-example signing secrets"});
  if (v.PAYMENT_MODE === "razorpay" && (!v.RAZORPAY_KEY_ID || !v.RAZORPAY_KEY_SECRET || !v.RAZORPAY_WEBHOOK_SECRET)) c.addIssue({code:"custom",message:"Razorpay credentials required"});
}).parse(process.env);

