import { invariant } from "./http.js";
export function csvCell(value:unknown){
 const raw=typeof value==="string"?value:JSON.stringify(value)??"";
 // Guard spreadsheet formula execution in regular text cells.
 const text=/^[=+@\-\t\r]/.test(raw)?"'"+raw:raw;
 return '"'+text.replaceAll('"','""')+'"';
}
export function readCsv(text:string,maxRows=1000){
 const rows:string[][]=[];let row:string[]=[],field="",quoted=false,closed=false;
 for(let i=0;i<text.length;i++){
 const c=text[i]!;
 if(quoted){if(c==='"'){if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
 if(c==='"'){invariant(!field&&!closed,"INVALID_CSV","Unexpected quote");quoted=true;continue;}
 if(c===","||c==="\n"||c==="\r"){
 row.push(field);field="";closed=false;
 if(c!==","){if(c==="\r"&&text[i+1]==="\n")i++;rows.push(row);row=[];invariant(rows.length<=maxRows+1,"CSV_LIMIT","Too many CSV rows");}
 continue;
 }
 invariant(!closed,"INVALID_CSV","Unexpected text after quote");field+=c;
 }
 invariant(!quoted,"INVALID_CSV","Unclosed quoted field");
 if(field||row.length||closed){row.push(field);rows.push(row);}
 invariant(rows.length<=maxRows+1,"CSV_LIMIT","Too many CSV rows");
 return rows;
}
