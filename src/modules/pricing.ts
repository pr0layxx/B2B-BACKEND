import { z } from "zod";
import { invariant } from "../core/http.js";
export const money=z.number().int().min(0).max(1000000000);
export const quantity=z.number().int().min(1).max(100000);
export const selection=z.array(z.object({variantId:z.string().uuid(),quantity})).min(1).max(250).superRefine((items,c)=>{
 if(new Set(items.map(i=>i.variantId)).size!==items.length)c.addIssue({code:"custom",message:"Duplicate variant"});
});
export const slabSchema=z.array(z.object({minimum:quantity,maximum:quantity.nullable(),unitPrice:money})).min(1).max(100);
export type Slab=z.infer<typeof slabSchema>[number];
export function validateSlabs(slabs:Slab[],moq:number) {
 const sorted=[...slabs].sort((a,b)=>a.minimum-b.minimum);
 invariant(sorted[0]?.minimum===moq,"INVALID_SLABS","First slab must start at MOQ");
 sorted.forEach((s,i)=>{
 invariant(s.maximum===null||s.maximum>=s.minimum,"INVALID_SLABS","Invalid range");
 const next=sorted[i+1];
 invariant(next? s.maximum!==null && next.minimum===s.maximum+1 : s.maximum===null,"INVALID_SLABS","Slabs must be contiguous and end without a maximum");
 });
 return sorted;
}
export function priceFor(slabs:Slab[],qty:number) {
 const slab=slabs.find(s=>qty>=s.minimum&&(s.maximum===null||qty<=s.maximum));
 invariant(slab,"MOQ","Quantity falls outside price slabs");return slab;
}
export function exact(value:number) {invariant(Number.isSafeInteger(value)&&value>=0&&value<=2147483647,"MONEY_LIMIT","Amount exceeds supported range");return value;}
export function roundRatio(value:number,numerator:number,denominator:number) {return Number((BigInt(value)*BigInt(numerator)+BigInt(Math.floor(denominator/2)))/BigInt(denominator));}
export function tax(netOrGross:number,bps:number,inclusive:boolean,inState:boolean) {
 const amount=roundRatio(netOrGross,bps,inclusive?10000+bps:10000);
 const net=inclusive?netOrGross-amount:netOrGross;
 const cgst=inState?Math.floor(amount/2):0;
 return {net,tax:amount,cgst,sgst:inState?amount-cgst:0,igst:inState?0:amount,total:exact(net+amount)};
}
export function validateQuantity(qty:number,moq:number,max:number|null,step:number) {
 invariant(qty>=moq&&(!max||qty<=max)&&(qty-moq)%step===0,"MOQ","Quantity violates minimum, maximum or increment");
}

