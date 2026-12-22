import { describe,it,expect } from "vitest";
import { validateSlabs,priceFor,tax,validateQuantity,roundRatio } from "../src/modules/pricing.js";
describe("pricing",()=>{
 const slabs=[{minimum:10,maximum:19,unitPrice:30000},{minimum:20,maximum:null,unitPrice:29000}];
 it("qualifies the entire quantity at slab boundaries",()=>{expect(priceFor(slabs,19).unitPrice).toBe(30000);expect(priceFor(slabs,20).unitPrice).toBe(29000);});
 it("rejects overlaps and gaps",()=>{expect(()=>validateSlabs([{...slabs[0]!,maximum:20},slabs[1]!],10)).toThrow();expect(()=>validateSlabs([{...slabs[0]!,maximum:18},slabs[1]!],10)).toThrow();});
 it("rejects invalid MOQ and increments",()=>{expect(()=>validateQuantity(9,10,null,1)).toThrow();expect(()=>validateQuantity(11,10,null,2)).toThrow();});
 it("reconciles odd tax and inclusive tax",()=>{const result=tax(101,500,false,true);expect(result.cgst+result.sgst).toBe(result.tax);expect(result.total).toBe(106);expect(tax(11800,1800,true,false)).toMatchObject({net:10000,tax:1800,igst:1800,total:11800});});
 it("rounds exact minor units",()=>expect(roundRatio(5,5000,10000)).toBe(3));
});

