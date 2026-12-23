import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
if (!process.env.DATABASE_URL?.endsWith("/cozzon_test")) throw new Error("Use the dedicated cozzon_test schema only");
const db=new PrismaClient(),count=Number(process.env.BENCHMARK_PRODUCTS??1000);
if(!Number.isInteger(count)||count<100||count>10000)throw new Error("BENCHMARK_PRODUCTS must be 100–10000");
try{
const category=await db.category.upsert({where:{slug:"benchmark"},create:{slug:"benchmark",name:"Benchmark garments"},update:{}});
const current=await db.product.count({where:{categoryId:category.id}});
for(let start=current;start<count;start+=100){
 const rows=Array.from({length:Math.min(100,count-start)},(_,offset)=>{const n=start+offset;return {id:randomUUID(),categoryId:category.id,sku:"BENCH-"+n,slug:"bench-"+n,name:"Cotton shirt "+n,description:"Bulk garment fixture",attributes:{fabric:"Cotton",gsm:180+n%60},media:[],status:"ACTIVE",moq:10,hsn:"6109",taxBps:500};});
 await db.$transaction(async tx=>{
 await tx.product.createMany({data:rows});
 await tx.priceSlab.createMany({data:rows.flatMap(p=>[{productId:p.id,minimum:10,maximum:49,unitPrice:20000},{productId:p.id,minimum:50,maximum:null,unitPrice:18000}])});
 await tx.variant.createMany({data:rows.flatMap(p=>["S","M","L","XL"].map(size=>({productId:p.id,sku:p.sku+"-"+size,attributes:{size},colour:"Black",stock:200,weightGrams:200})))});
 });
}
console.log(JSON.stringify({products:await db.product.count({where:{categoryId:category.id}}),variants:await db.variant.count({where:{product:{categoryId:category.id}}})}));
}finally{await db.$disconnect();}
