const fs=require("fs");
const path=require("path");
const forbidden=["openai","anthropic","gemini","OPENAI_API_KEY","ANTHROPIC_API_KEY"];
let found=[];
function walk(dir){
  for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
    const p=path.join(dir,ent.name);
    if(p.endsWith("scripts\\check-no-ai.cjs")||p.endsWith("scripts/check-no-ai.cjs"))continue;
    if(["node_modules","dist","data",".git"].includes(ent.name))continue;
    if(ent.isDirectory())walk(p);
    else if(!ent.name.endsWith(".md")){
      const text=fs.readFileSync(p,"utf8");
      for(const term of forbidden)if(text.toLowerCase().includes(term.toLowerCase())&&!p.includes("@modelcontextprotocol\\sdk")&&!p.includes("@modelcontextprotocol/sdk"))found.push(`${p}: ${term}`);
    }
  }
}
walk(process.cwd());
if(found.length){console.error("No-AI check failed:\n"+[...new Set(found)].join("\n"));process.exit(1);}
console.log("No-AI check passed");
