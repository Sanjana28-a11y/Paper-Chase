import bcrypt from "bcrypt";
import { db, initDb } from "./db.js";
import { addDays, mcpToken, uploadToken, now, todayString } from "./helpers.js";
import { seedDefaultTemplates } from "./templates.js";

function seedRequestFixtures(firmId:number){
const fixtureStatuses=["draft","active","completed","cancelled","active"];
const fixtureInsert=db.prepare("INSERT INTO requests(firm_id,title,description,due_date,status,created_at) VALUES (?,?,?,?,?,?)");
for(let index=1;index<=15;index++){
  const title=`Seeded collection ${String(index).padStart(2,"0")}`;
  if(db.prepare("SELECT 1 FROM requests WHERE firm_id=? AND title=?").get(firmId,title))continue;
  const status=fixtureStatuses[(index-1)%fixtureStatuses.length];
  const dueOffset=(index%9)-4;
  const createdAt=new Date(now(db).getTime()-index*86400000).toISOString();
  fixtureInsert.run(firmId,title,`Sample ${status} request for list filters and pagination.`,
    addDays(todayString(db),dueOffset),status,createdAt);
}
}

async function seed(){
initDb();
const exists=db.prepare("SELECT id,firm_id FROM users WHERE email=?").get("test@paperchase.dev") as {id:number;firm_id:number}|undefined;
if(exists){seedDefaultTemplates(db,exists.firm_id);seedRequestFixtures(exists.firm_id);console.log("Demo request fixtures ensured");db.close();return;}
const firmResult=db.prepare("INSERT INTO firms(name,mcp_token,reply_to_email,created_at) VALUES (?,?,?,?)")
  .run("Sharma & Co. Chartered Accountants",mcpToken(),"hello@paperchase.dev",now(db).toISOString());
const firmId=Number(firmResult.lastInsertRowid);
seedDefaultTemplates(db,firmId);
const hash=await bcrypt.hash("Test@12345",10);
db.prepare("INSERT INTO users(firm_id,email,password_hash) VALUES (?,?,?)").run(firmId,"test@paperchase.dev",hash);
const due=new Date(now(db));due.setUTCDate(due.getUTCDate()+14);
const dueDate=due.toISOString().slice(0,10);
const rr=db.prepare("INSERT INTO requests(firm_id,title,description,due_date,status,created_at,activated_at) VALUES (?,?,?,?,?,?,?)")
  .run(firmId,"GST Filing – Q3 documents","Quarterly GST filing document collection",dueDate,"active",now(db).toISOString(),now(db).toISOString());
const requestId=Number(rr.lastInsertRowid);
const docs=["Bank statement","Sales invoices","Purchase invoices","GSTR-2B","TDS certificates","Previous return acknowledgement","Signed authorization letter","PAN/GST certificate"];
docs.forEach((name,i)=>db.prepare("INSERT INTO request_documents(request_id,name,required,position) VALUES (?,?,1,?)").run(requestId,name,i));
const names=["Aarav Traders","Brightline Retail","Craft & Co.","Delta Foods","Evergreen Exports","Fortune Interiors","Greenleaf Pharma","Horizon Logistics","Indigo Studios","Jupiter Solutions","Keystone Metals","Lotus Enterprises"];
names.forEach((name,i)=>{
  const email=`${name.toLowerCase().replace(/[^a-z]/g,".")}@example.com`;
  const cr=db.prepare("INSERT INTO clients(firm_id,name,email,phone,company) VALUES (?,?,?,?,?)").run(firmId,name,email,`+91 90000 ${1000+i}`,name);
  const cid=Number(cr.lastInsertRowid);
  const rc=db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)").run(requestId,cid,uploadToken(),i<3?"complete":i<7?"partial":"pending");
  const rcid=Number(rc.lastInsertRowid);
  if(i<3){for(let d=0;d<docs.length;d++)db.prepare("INSERT INTO submissions(request_client_id,request_document_id,filename,stored_path,size,uploaded_at,review_status) VALUES (?,?,?,?,?,?,?)").run(rcid,d+1,`${docs[d].toLowerCase().replace(/ /g,"-")}.pdf`,`seed/${d+1}.pdf`,1000,now(db).toISOString(),"accepted");}
  if(i>=3&&i<7){for(let d=0;d<4;d++)db.prepare("INSERT INTO submissions(request_client_id,request_document_id,filename,stored_path,size,uploaded_at,review_status) VALUES (?,?,?,?,?,?,?)").run(rcid,d+1,`${docs[d].toLowerCase().replace(/ /g,"-")}.pdf`,`seed/${d+1}.pdf`,1000,now(db).toISOString(),"accepted");}
});
const schedule=[
  ["reminder",-7,"Friendly reminder: GST documents due {{due_date}}","Hi {{client_name}}, just a friendly reminder that we are collecting the remaining documents by {{due_date}}.\n\nStill needed:\n{{missing_list}}\n\nPlease upload here: {{upload_link}}"],
  ["reminder",-3,"Action needed: GST documents","Hi {{client_name}}, your GST document collection is due soon. Please upload the items below by {{due_date}}:\n\n{{missing_list}}"],
  ["final_notice",-1,"Final notice: GST documents due tomorrow","Hi {{client_name}}, this is a final notice. We still need:\n\n{{missing_list}}\n\nPlease upload by {{due_date}}."],
  ["escalate_to_firm",0,"Escalation: missing GST documents","The following clients have not completed their GST document collection:\n\n{{missing_list}}"]
];
schedule.forEach((s,i)=>db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled) VALUES (?,?,?,?,?,?,1)")
  .run(requestId,i+1,s[0],s[1],s[2],s[3]));
db.prepare("INSERT INTO events(firm_id,request_id,type,detail_json,created_at) VALUES (?,?,?,?,?)")
  .run(firmId,requestId,"seeded","{\"demo\":true}",now(db).toISOString());
seedRequestFixtures(firmId);
console.log("Seeded demo firm, 12 clients, and 15 sample requests");
db.close();
}
seed().catch(error=>{console.error(error);process.exit(1);});
