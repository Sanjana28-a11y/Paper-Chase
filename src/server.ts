import "dotenv/config";
import express from "express";
import session from "express-session";
import bcrypt from "bcrypt";
import multer from "multer";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { db, initDb } from "./db.js";
import { activityIcon, activityLabel, activityPageNumbers, getActivity, listActivityRequests, listActivityTypes } from "./activity.js";
import { addDays, ensureDir, escapeHtml, formatDate, formatDateTime, getDashboardStats, now, relativeTime, todayString, daysLeft } from "./helpers.js";
import { getRequests } from "./requests.js";
import { startScheduler, runScheduler, refreshStatuses, missingRequired, resetDemoClock } from "./scheduler.js";
import { handleMcp } from "./mcp.js";
import { queueEmail } from "./email.js";
import { seedDefaultTemplates } from "./templates.js";
import workflowRoutes from "./workflow-routes.js";
import { calculateFireDate, isoDateSchema } from "./schedule.js";

initDb();
for (const firmRow of db.prepare("SELECT id FROM firms").all() as Array<{ id: number }>) {
  seedDefaultTemplates(db, firmRow.id);
}
ensureDir(process.env.UPLOAD_DIR || "./data/uploads");
const app=express();
app.set("view engine","ejs");
app.set("views",path.join(process.cwd(),"src/views"));
app.locals.activityIcon=activityIcon;
app.locals.activityLabel=activityLabel;
app.locals.formatDate=formatDate;
app.locals.formatDateTime=formatDateTime;
app.locals.relativeTime=(value:string)=>relativeTime(db,value);
app.locals.calculateFireDate=calculateFireDate;
app.use(express.urlencoded({extended:true}));
app.use(express.json());
app.use(express.static(path.join(process.cwd(),"public")));
app.use(session({
  secret:process.env.SESSION_SECRET||"paperchase-dev-secret",
  resave:false,
  saveUninitialized:false,
  cookie:{httpOnly:true,sameSite:"lax",secure:false,maxAge:86400000*7}
}));
app.use((req:any,res:any,next:any)=>{if(!req.session.csrf)req.session.csrf=crypto.randomBytes(24).toString("hex");const offsetRow=db.prepare("SELECT value FROM settings WHERE key='clock_offset_days'").get() as {value:string}|undefined;const simDate=todayString(db);res.locals={csrf:req.session.csrf,baseUrl:process.env.APP_BASE_URL||"http://localhost:3000",user:req.session.user||null,path:req.path,clockOffset:Number(offsetRow?.value||0),simDate,simDateLabel:formatDate(simDate)};next();});
function csrf(req:any,res:any,next:any){
  if(req.method==="GET"||/^\/u\/[^/]+(?:\/|$)/.test(req.path)||/^\/mcp\/[^/]+$/.test(req.path))return next();
  if(req.body?.csrf!==req.session.csrf)return res.status(403).send("Invalid CSRF token");
  next();
}
app.use(csrf);

function auth(req:any,res:any,next:any){if(!req.session.user)return res.redirect("/login");next();}
function firm(req:any){return db.prepare("SELECT * FROM firms WHERE id=?").get(req.session.user.firmId) as any;}
function event(req:any,type:string,detail:any,requestId:any=null,requestClientId:any=null){
  db.prepare("INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at) VALUES (?,?,?,?,?,?)")
    .run(req.session.user.firmId,requestId,requestClientId,type,JSON.stringify(detail),now(db).toISOString());
}
function parsePage(value:unknown){
  const parsed=z.coerce.number().int().min(1).safeParse(value);
  return parsed.success?parsed.data:1;
}
function activityPageUrl(base:string,filters:Record<string,string|number|undefined>={},pageKey="page"){
  return (page:number)=>{
    const params=new URLSearchParams();
    for(const [key,value] of Object.entries({...filters,[pageKey]:page}))if(value!==undefined&&value!=="")params.set(key,String(value));
    return `${base}?${params.toString()}`;
  };
}

app.get("/health",(_req,res)=>res.json({ok:true}));
app.get("/login",(req:any,res)=>res.render("login",{error:req.query.error}));
app.post("/login",async(req,res)=>{
  const parsed=z.object({email:z.string().email(),password:z.string().min(1)}).safeParse(req.body);
  if(!parsed.success)return res.redirect("/login?error=1");
  const user=db.prepare("SELECT * FROM users WHERE email=?").get(parsed.data.email) as any;
  if(!user||!await bcrypt.compare(parsed.data.password,user.password_hash))return res.redirect("/login?error=1");
  (req.session as any).user={id:user.id,firmId:user.firm_id,email:user.email};
  res.redirect("/");
});
app.get("/logout",(req,res)=>{req.session.destroy(()=>res.redirect("/login"));});

app.get("/",auth,(req:any,res)=>{
  const f=firm(req);
  const today=todayString(db);
  const activeRequests=getRequests({firmId:f.id,status:"active",search:"",sort:"due_date",page:1,pageSize:3});
  const attentionClients=db.prepare(`SELECT rc.id,rc.request_id,c.name,c.email,r.title AS request_title,r.due_date,rc.escalated_at
    FROM request_clients rc JOIN clients c ON c.id=rc.client_id JOIN requests r ON r.id=rc.request_id
    WHERE r.firm_id=? AND r.status='active' AND rc.removed_at IS NULL AND c.deleted_at IS NULL AND rc.status<>'complete'
      AND (r.due_date<=? OR rc.escalated_at IS NOT NULL)
    ORDER BY CASE WHEN r.due_date<? THEN 0 ELSE 1 END,r.due_date,rc.escalated_at DESC,c.name`)
    .all(f.id,addDays(today,3),today) as any[];
  for(const client of attentionClients)client.dueDays=daysLeft(db,client.due_date);
  const stats=getDashboardStats(db,f.id);
  const activityPage=getActivity({firmId:f.id,page:parsePage(req.query.page),pageSize:6});
  res.render("dashboard",{firm:f,requests:activeRequests.items,stats,attentionClients,activityPage,activityUrl:activityPageUrl("/",{}),pageNumbers:activityPageNumbers(activityPage.page,activityPage.totalPages)});
});

app.get("/activity/partial",auth,(req:any,res)=>{
  const f=firm(req);
  const page=getActivity({firmId:f.id,page:parsePage(req.query.page),pageSize:6});
  res.render("partials/activity-content",{activityPage:page,pagerMode:"compact",activityUrl:activityPageUrl("/",{}),pageNumbers:activityPageNumbers(page.page,page.totalPages),viewAllUrl:"/activity",pagerPartialUrl:"/activity/partial"},(error,html)=>{
    if(error)return res.status(500).send("Could not load activity.");
    res.type("html").send(html);
  });
});
app.get("/activity",auth,(req:any,res)=>{
  const f=firm(req);
  const types=listActivityTypes(f.id);
  const requests=listActivityRequests(f.id);
  const typeValue=z.string().safeParse(req.query.type);
  const requestValue=z.coerce.number().int().positive().safeParse(req.query.request);
  const type=typeValue.success&&types.some(item=>item.type===typeValue.data)?typeValue.data:undefined;
  const requestId=requestValue.success&&requests.some(item=>item.id===requestValue.data)?requestValue.data:undefined;
  const filters={type,request:requestId};
  const activityPage=getActivity({firmId:f.id,type,requestId,page:parsePage(req.query.page),pageSize:20});
  res.render("activity",{firm:f,activityPage,types,requests,filters,activityUrl:activityPageUrl("/activity",filters),pageNumbers:activityPageNumbers(activityPage.page,activityPage.totalPages)});
});

app.get("/requests",auth,(req:any,res)=>{
  const f=firm(req);
  const statusValue=z.enum(["all","draft","active","completed","cancelled"]).safeParse(req.query.status);
  const searchValue=z.string().trim().max(120).safeParse(req.query.search);
  const sortValue=z.enum(["due_date","recently_created","progress"]).safeParse(req.query.sort);
  const status=statusValue.success?statusValue.data:"all";
  const search=searchValue.success?searchValue.data:"";
  const sort=sortValue.success?sortValue.data:"due_date";
  const requestPage=getRequests({firmId:f.id,status,search,sort,page:parsePage(req.query.page),pageSize:10});
  const requestUrl=(page:number,selectedStatus=status)=>{
    const params=new URLSearchParams({status:selectedStatus,page:String(page)});
    if(search)params.set("search",search);
    if(sort!=="due_date")params.set("sort",sort);
    return `/requests?${params.toString()}`;
  };
  res.render("requests",{firm:f,requestPage,status,search,sort,requestUrl,pageNumbers:activityPageNumbers(requestPage.page,requestPage.totalPages)});
});

app.use(workflowRoutes);

app.get("/requests/:id",auth,(req:any,res)=>{
  const f=firm(req);const id=Number(req.params.id);
  const request=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(id,f.id) as any;if(!request)return res.status(404).send("Not found");
  refreshStatuses(id);
  Object.assign(request,db.prepare("SELECT * FROM requests WHERE id=?").get(id));
  const documents=db.prepare("SELECT * FROM request_documents WHERE request_id=? ORDER BY position").all(id) as any[];
  const clients=db.prepare(`SELECT rc.*,c.name,c.email,c.phone,c.company FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL ORDER BY c.name`).all(id) as any[];
  const removedClients=db.prepare(`SELECT rc.*,c.name,c.email,c.company FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.request_id=? AND rc.removed_at IS NOT NULL ORDER BY c.name`).all(id) as any[];
  for(const client of clients as any[]){
    (client as any).documentStatuses=documents.map((d:any)=>{
      const submission=db.prepare("SELECT * FROM submissions WHERE request_client_id=? AND request_document_id=? ORDER BY uploaded_at DESC").get((client as any).id,d.id) as any;
      return {...d,submission};
    });
  }
  const schedule=db.prepare("SELECT * FROM schedule_steps WHERE request_id=? ORDER BY step_order").all(id) as any[];
  const activityPage=getActivity({firmId:f.id,requestId:id,page:parsePage(req.query.activityPage),pageSize:15});
  const base=process.env.APP_BASE_URL||"http://localhost:3000";
  for(const client of removedClients as any[])client.submissions=db.prepare(`SELECT s.*,d.name AS document_name FROM submissions s
    JOIN request_documents d ON d.id=s.request_document_id WHERE s.request_client_id=? ORDER BY s.uploaded_at DESC`).all(client.id);
  res.render("request",{firm:f,request,documents,clients,removedClients,schedule,activityPage,base,daysLeft:daysLeft(db,request.due_date),activityUrl:activityPageUrl(`/requests/${id}`,{tab:"activity"},"activityPage"),pageNumbers:activityPageNumbers(activityPage.page,activityPage.totalPages)});
});
app.get("/requests/:id/activity/partial",auth,(req:any,res)=>{
  const f=firm(req),id=Number(req.params.id);
  if(!db.prepare("SELECT 1 FROM requests WHERE id=? AND firm_id=?").get(id,f.id))return res.status(404).send("Not found");
  const activityPage=getActivity({firmId:f.id,requestId:id,page:parsePage(req.query.activityPage),pageSize:15});
  res.render("partials/activity-content",{activityPage,pagerMode:"numbered",activityUrl:activityPageUrl(`/requests/${id}`,{tab:"activity"},"activityPage"),pageNumbers:activityPageNumbers(activityPage.page,activityPage.totalPages),requestActivity:true},(error,html)=>{
    if(error)return res.status(500).send("Could not load activity.");
    res.type("html").send(html);
  });
});
app.post("/requests/:id/update",auth,(req:any,res)=>{
  const id=Number(req.params.id);const f=firm(req);const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(id,f.id);if(!r)return res.status(404).send("Not found");
  const parsed=z.object({title:z.string().trim().min(1).max(160),description:z.string().max(2000).optional(),
    internal_note:z.string().max(2000).optional(),due_date:isoDateSchema,
    start_mode:z.enum(["activate","scheduled"]).optional(),start_date:z.union([z.literal(""),isoDateSchema]).optional(),
    escalation_emails:z.string().max(2000).optional()}).safeParse(req.body);
  if(!parsed.success)return res.status(400).send("Invalid input");
  const escalation=(parsed.data.escalation_emails||"").split(/[;,\n]+/).map((value)=>value.trim()).filter(Boolean);
  if(!z.array(z.string().email()).max(20).safeParse(escalation).success)return res.status(400).send("Enter valid escalation email addresses.");
  if(parsed.data.start_mode==="scheduled"&&(!parsed.data.start_date||parsed.data.start_date<=todayString(db)))return res.status(400).send("Choose a scheduled start date in the future.");
  db.prepare(`UPDATE requests SET title=?,description=?,internal_note=?,due_date=?,start_mode=COALESCE(?,start_mode),
    start_date=CASE WHEN ?='scheduled' THEN ? WHEN ?='activate' THEN NULL ELSE start_date END,escalation_emails=? WHERE id=?`)
    .run(parsed.data.title,parsed.data.description||null,parsed.data.internal_note||null,parsed.data.due_date,
      parsed.data.start_mode||null,parsed.data.start_mode||null,parsed.data.start_date||null,parsed.data.start_mode||null,
      escalation.join(", "),id);
  refreshStatuses(id);event(req,"request_edited",{title:parsed.data.title},id);res.redirect(`/requests/${id}`);
});
app.post("/requests/:id/status",auth,(req:any,res)=>{
  const id=Number(req.params.id);const f=firm(req);const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(id,f.id) as any;if(!r)return res.status(404).send("Not found");
  const parsed=z.enum(["draft","active","cancelled","completed"]).safeParse(req.body.status);if(!parsed.success)return res.status(400).send("Choose a valid request status.");
  const status=parsed.data;
  const activatedAt=status==="active"?(r.activated_at|| (r.start_mode==="scheduled"&&r.start_date?`${r.start_date}T00:00:00.000Z`:now(db).toISOString())):r.activated_at;
  db.prepare("UPDATE requests SET status=?,activated_at=? WHERE id=?").run(status,activatedAt,id);
  event(req,status==="active"?"request_activated":"request_status_changed",{status},id);
  if(status==="active")runScheduler();
  res.redirect(`/requests/${id}`);
});
app.post("/requests/:id/documents",auth,async(req:any,res)=>{
  const id=Number(req.params.id);const f=firm(req);if(!db.prepare("SELECT 1 FROM requests WHERE id=? AND firm_id=?").get(id,f.id))return res.status(404).send("Not found");
  const parsed=z.object({name:z.string().trim().min(1).max(160),description:z.string().max(500).optional(),required:z.enum(["on","off"]),notify_complete:z.literal("yes").optional()}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Check the document details.");
  const pos=(db.prepare("SELECT COALESCE(MAX(position),-1)+1 n FROM request_documents WHERE request_id=?").get(id) as any).n;
  const doc=db.prepare("INSERT INTO request_documents(request_id,name,description,required,position) VALUES (?,?,?,?,?)").run(id,parsed.data.name,parsed.data.description||null,parsed.data.required==="on"?1:0,pos);
  if(parsed.data.notify_complete==="yes"){
    const request=db.prepare("SELECT * FROM requests WHERE id=?").get(id) as any;
    const members=db.prepare(`SELECT rc.*,c.name,c.email FROM request_clients rc JOIN clients c ON c.id=rc.client_id
      WHERE rc.request_id=? AND rc.removed_at IS NULL AND rc.status='complete' AND c.deleted_at IS NULL`).all(id) as any[];
    for(const member of members){
      db.prepare("UPDATE request_clients SET status='pending' WHERE id=?").run(member.id);
      const link=`${process.env.APP_BASE_URL||"http://localhost:3000"}/u/${member.upload_token}`;
      await queueEmail(f.id,member.email,`Additional document: ${parsed.data.name}`,
        `Hello ${member.name},\n\nWe have added ${parsed.data.name} to ${request.title}. Please upload it here:\n${link}`,member.id);
    }
  }
  refreshStatuses(id);
  event(req,"document_added",{name:parsed.data.name,document_id:Number(doc.lastInsertRowid)},id);res.redirect(`/requests/${id}?tab=documents`);
});
app.post("/requests/:id/documents/:docId/delete",auth,(req:any,res:any)=>{
  const id=Number(req.params.id),f=firm(req);
  const document=db.prepare(`SELECT d.* FROM request_documents d JOIN requests r ON r.id=d.request_id
    WHERE d.id=? AND d.request_id=? AND r.firm_id=?`).get(req.params.docId,id,f.id) as any;
  if(!document)return res.status(404).send("Document not found");
  if(db.prepare("SELECT 1 FROM submissions WHERE request_document_id=? LIMIT 1").get(document.id))
    return res.status(409).send("This document has uploaded files. Make it optional instead so the submission history stays available.");
  db.prepare("DELETE FROM request_documents WHERE id=? AND request_id=?").run(document.id,id);
  event(req,"document_removed",{name:document.name},id);res.redirect(`/requests/${id}?tab=documents`);
});
app.post("/requests/:id/clients",auth,(req:any,res)=>{
  const id=Number(req.params.id);const f=firm(req);if(!db.prepare("SELECT 1 FROM requests WHERE id=? AND firm_id=?").get(id,f.id))return res.status(404).send("Not found");
  const parsed=z.object({name:z.string().trim().min(1).max(160),email:z.string().email().max(254),phone:z.string().max(80).optional(),company:z.string().max(160).optional(),send_first_email:z.enum(["yes","no"]).optional()}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Check the client details.");
  const request=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(id,f.id) as any;
  let c=db.prepare("SELECT * FROM clients WHERE firm_id=? AND lower(email)=lower(?)").get(f.id,parsed.data.email) as any;
  if(c?.deleted_at)return res.status(409).send("This client is archived. Restore the client before adding them to a request.");
  if(!c){const cr=db.prepare("INSERT INTO clients(firm_id,name,email,phone,company) VALUES (?,?,?,?,?)").run(f.id,parsed.data.name,parsed.data.email,parsed.data.phone||null,parsed.data.company||null);c={id:Number(cr.lastInsertRowid)};}
  db.prepare(`INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,'pending')
    ON CONFLICT(request_id,client_id) DO UPDATE SET removed_at=NULL WHERE request_clients.removed_at IS NOT NULL`)
    .run(id,c.id,crypto.randomBytes(24).toString("base64url"));
  const member=db.prepare("SELECT id FROM request_clients WHERE request_id=? AND client_id=?").get(id,c.id) as {id:number};
  const firstStep=db.prepare("SELECT id FROM schedule_steps WHERE request_id=? AND kind='initial_request' ORDER BY step_order LIMIT 1").get(id) as {id:number}|undefined;
  if(request.status==="active"&&firstStep){
    if(parsed.data.send_first_email==="yes")runScheduler();
    else db.prepare(`INSERT OR IGNORE INTO schedule_run_instances(schedule_step_id,request_client_id,run_index,run_at,result)
      VALUES (?,?,0,?,'skipped')`).run(firstStep.id,member.id,now(db).toISOString());
  }
  event(req,"client_added",{email:parsed.data.email},id,member.id);res.redirect(`/requests/${id}?tab=clients`);
});
app.post("/requests/:id/clients/:rcId/remove",auth,(req:any,res:any)=>{
  const id=Number(req.params.id),f=firm(req);
  const member=db.prepare(`SELECT rc.* FROM request_clients rc JOIN requests r ON r.id=rc.request_id
    WHERE rc.id=? AND rc.request_id=? AND r.firm_id=?`).get(req.params.rcId,id,f.id) as any;
  if(!member)return res.status(404).send("Client not found in this request");
  const hasSubmissions=db.prepare("SELECT 1 FROM submissions WHERE request_client_id=? LIMIT 1").get(member.id);
  if(hasSubmissions)db.prepare("UPDATE request_clients SET removed_at=? WHERE id=?").run(now(db).toISOString(),member.id);
  else db.prepare("DELETE FROM request_clients WHERE id=?").run(member.id);
  event(req,"client_removed",{kept_history:!!hasSubmissions},id,member.id);refreshStatuses(id);
  res.redirect(`/requests/${id}?tab=clients`);
});
app.post("/requests/:id/clients/:rcId/complete",auth,(req:any,res:any)=>{
  const id=Number(req.params.id),f=firm(req);
  const result=db.prepare(`UPDATE request_clients SET status='complete' WHERE id=? AND request_id=?
    AND removed_at IS NULL AND request_id IN (SELECT id FROM requests WHERE firm_id=?)`).run(req.params.rcId,id,f.id);
  if(!result.changes)return res.status(404).send("Client not found in this request");
  event(req,"client_marked_complete",{},id,Number(req.params.rcId));refreshStatuses(id);res.redirect(`/requests/${id}?tab=clients`);
});
app.post("/requests/:id/clients/:rcId/nudge",auth,async(req:any,res)=>{
  const rc=db.prepare(`SELECT rc.*,c.name,c.email,r.title,r.due_date FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    JOIN requests r ON r.id=rc.request_id WHERE rc.id=? AND rc.request_id=? AND r.firm_id=? AND rc.removed_at IS NULL`)
    .get(req.params.rcId,req.params.id,req.session.user.firmId) as any;
  if(!rc)return res.status(404).send("Not found");
  const missing=missingRequired(Number(req.params.id),rc.id);
  if(!missing.length)return res.status(409).send("This client has no missing required documents.");
  await queueEmail(req.session.user.firmId,rc.email,`Reminder: ${rc.title} documents needed`,
    `Hello ${rc.name},\n\nPlease upload the remaining documents for ${rc.title}, due ${formatDate(rc.due_date)}:\n${missing.map((item)=>`- ${item.name}`).join("\n")}\n\nUpload: ${process.env.APP_BASE_URL||"http://localhost:3000"}/u/${rc.upload_token}`,rc.id);
  db.prepare("UPDATE request_clients SET last_reminded_at=? WHERE id=?").run(now(db).toISOString(),rc.id);event(req,"manual_nudge",{email:rc.email},Number(req.params.id),rc.id);res.redirect(`/requests/${req.params.id}`);
});
app.post("/requests/:id/schedule",auth,(req:any,res)=>{
  const id=Number(req.params.id);const f=firm(req);if(!db.prepare("SELECT 1 FROM requests WHERE id=? AND firm_id=?").get(id,f.id))return res.status(404).send("Not found");
  const parsed=z.object({step_id:z.string(),kind:z.enum(["reminder","final_notice","escalate_to_firm"]),offset:z.string().transform(v=>Number(v)),subject:z.string().min(1),body:z.string().min(1),enabled:z.enum(["on","off"])}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Invalid");
  db.prepare("UPDATE schedule_steps SET kind=?,offset_days_from_due=?,subject=?,body=?,enabled=? WHERE id=? AND request_id=?").run(parsed.data.kind,parsed.data.offset,parsed.data.subject,parsed.data.body,parsed.data.enabled==="on"?1:0,parsed.data.step_id,id);res.redirect(`/requests/${id}`);
});

app.get("/outbox",auth,(req:any,res)=>{
  const f=firm(req);const emails=db.prepare("SELECT * FROM emails WHERE firm_id=? ORDER BY created_at DESC").all(f.id) as any[];
  res.render("outbox",{firm:f,emails});
});
app.get("/mcp-info",auth,(req:any,res)=>{
  const f=firm(req);res.render("mcp-info",{firm:f});
});
app.post("/mcp-info/regenerate",auth,(req:any,res)=>{
  const f=firm(req);const token=crypto.randomBytes(24).toString("base64url");db.prepare("UPDATE firms SET mcp_token=? WHERE id=?").run(token,f.id);res.redirect("/mcp-info");
});
app.get("/settings",auth,(req:any,res)=>{const f=firm(req);res.render("settings",{firm:f});});
app.post("/settings",auth,(req:any,res)=>{
  const f=firm(req);const parsed=z.object({name:z.string().min(1),reply_to_email:z.string().email()}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Invalid");
  db.prepare("UPDATE firms SET name=?,reply_to_email=? WHERE id=?").run(parsed.data.name,parsed.data.reply_to_email,f.id);res.redirect("/settings");
});
app.post("/settings/time-travel",auth,(req:any,res)=>{
  const delta=z.enum(["1","3","7","reset"]).parse(req.body.delta);
  if(delta==="reset")resetDemoClock(req.session.user.firmId);
  else {
    const current=Number((db.prepare("SELECT value FROM settings WHERE key='clock_offset_days'").get() as any)?.value||0);
    const next=current+Number(delta);
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days',?)").run(String(next));
    runScheduler();
  }
  res.redirect(req.get("referer")||"/");
});

app.get("/download/:submissionId",auth,(req:any,res)=>{
  const sub=db.prepare(`SELECT s.* FROM submissions s JOIN request_clients rc ON rc.id=s.request_client_id
    JOIN requests r ON r.id=rc.request_id WHERE s.id=? AND r.firm_id=?`).get(req.params.submissionId,(req.session as any).user.firmId) as any;
  if(!sub)return res.status(404).send("Not found");
  if(!fs.existsSync(sub.stored_path))return res.status(404).send("File missing");
  res.download(sub.stored_path,sub.filename);
});
app.post("/submissions/:id/review",auth,(req:any,res)=>{
  const parsed=z.object({review_status:z.enum(["accepted","rejected"]),reject_reason:z.string().optional(),request_id:z.string()}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Invalid");
  const sub=db.prepare(`SELECT s.* FROM submissions s JOIN request_clients rc ON rc.id=s.request_client_id
    JOIN requests r ON r.id=rc.request_id WHERE s.id=? AND r.id=? AND r.firm_id=?`)
    .get(req.params.id,parsed.data.request_id,req.session.user.firmId) as any;if(!sub)return res.status(404).send("Not found");
  if(parsed.data.review_status==="rejected"&&!parsed.data.reject_reason?.trim())return res.status(400).send("Add a reason so the client knows what to fix.");
  db.prepare("UPDATE submissions SET review_status=?,reject_reason=? WHERE id=?").run(parsed.data.review_status,parsed.data.reject_reason||null,sub.id);
  if(parsed.data.review_status==="rejected"){
    const rc=db.prepare(`SELECT rc.*,c.email,c.name FROM request_clients rc JOIN clients c ON c.id=rc.client_id WHERE rc.id=?`).get(sub.request_client_id) as any;
    awaitReviewEmail(req,rc,parsed.data.reject_reason||"Please re-upload.");
  }
  refreshStatuses(Number(parsed.data.request_id));res.redirect(`/requests/${parsed.data.request_id}`);
});
function awaitReviewEmail(req:any,rc:any,reason:string){queueEmail(req.session.user.firmId,rc.email,"Document rejected",`Please re-upload your document. Reason: ${reason}`,rc.id);}

const uploadDir=process.env.UPLOAD_DIR||"./data/uploads";
const allowed=new Set([".pdf",".png",".jpg",".jpeg",".xlsx",".xls",".csv",".docx"]);
class UnsupportedUploadTypeError extends Error {}
const storage=multer.diskStorage({destination:(req,file,cb)=>{ensureDir(uploadDir);cb(null,uploadDir);},filename:(req,file,cb)=>{
  const safe=path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g,"_");
  cb(null,crypto.randomBytes(12).toString("hex")+"-"+safe);
}});
const upload=multer({storage,limits:{fileSize:15*1024*1024},fileFilter:(req,file,cb)=>{
  if(!allowed.has(path.extname(file.originalname).toLowerCase()))return cb(new UnsupportedUploadTypeError());
  cb(null,true);
}});
function parseClientUpload(req:any,res:any,next:any){
  upload.array("files",10)(req,res,(error:any)=>{
    if(!error)return next();
    if(error instanceof multer.MulterError){
      if(error.code==="LIMIT_FILE_SIZE")return res.status(413).send("Each file must be 15 MB or smaller.");
      if(error.code==="LIMIT_FILE_COUNT"||error.code==="LIMIT_UNEXPECTED_FILE")return res.status(400).send("Choose up to 10 files for this document.");
    }
    if(error instanceof UnsupportedUploadTypeError)return res.status(400).send("This file type isn't supported. Choose a PDF, image, spreadsheet, or Word file.");
    next(error);
  });
}
const publicLimit=rateLimit({windowMs:15*60*1000,max:30});
app.get("/u/:token",publicLimit,(req,res)=>{
  const rc=db.prepare(`SELECT rc.*,c.name,c.email,c.company FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.upload_token=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).get(req.params.token) as any;
  if(!rc)return res.status(404).send("Upload link not found");
  const request=db.prepare("SELECT * FROM requests WHERE id=?").get(rc.request_id) as any;
  const firmRow=db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
  const docs=db.prepare("SELECT * FROM request_documents WHERE request_id=? ORDER BY position").all(request.id) as any[];
  const enriched=docs.map((d:any)=>{const subs=db.prepare("SELECT * FROM submissions WHERE request_client_id=? AND request_document_id=? ORDER BY uploaded_at DESC").all(rc.id,d.id) as any[];return {...d,status:subs[0]?.review_status||"missing",latest:subs[0]||null};});
  res.render("upload",{firm:firmRow,request,client:rc,docs:enriched,daysLeft:daysLeft(db,request.due_date)});
});
app.post("/u/:token/upload",publicLimit,parseClientUpload,(req:any,res)=>{
  const rc=db.prepare(`SELECT rc.*,c.name,c.email FROM request_clients rc JOIN clients c ON c.id=rc.client_id
    WHERE rc.upload_token=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).get(req.params.token) as any;
  if(!rc)return res.status(404).send("Upload link not found");
  const parsed=z.object({document_id:z.coerce.number().int().positive()}).safeParse(req.body);if(!parsed.success)return res.status(400).send("Choose a requested document.");
  if(!req.files?.length)return res.status(400).send("No valid files uploaded");
  const document=db.prepare("SELECT id FROM request_documents WHERE id=? AND request_id=?").get(parsed.data.document_id,rc.request_id);
  if(!document){for(const file of req.files as Express.Multer.File[])fs.rmSync(file.path,{force:true});return res.status(400).send("That document is not part of this request.");}
  const oldStatus=rc.status;
  for(const file of req.files as Express.Multer.File[]){
    db.prepare("INSERT INTO submissions(request_client_id,request_document_id,filename,stored_path,size,uploaded_at,review_status) VALUES (?,?,?,?,?,?,?)")
      .run(rc.id,parsed.data.document_id,file.originalname,file.path,file.size,now(db).toISOString(),"pending");
  }
  const request=db.prepare("SELECT * FROM requests WHERE id=?").get(rc.request_id) as any;
  refreshStatuses(request.id);
  db.prepare("INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at) VALUES (?,?,?,?,?,?)")
    .run(request.firm_id,request.id,rc.id,"files_uploaded",JSON.stringify({document_id:parsed.data.document_id,count:req.files.length}),now(db).toISOString());
  const newRc=db.prepare("SELECT * FROM request_clients WHERE id=?").get(rc.id) as any;
  if(oldStatus!== "complete"&&newRc.status==="complete"){
    const firmRow=db.prepare("SELECT * FROM firms WHERE id=?").get(request.firm_id) as any;
    queueEmail(request.firm_id,firmRow.reply_to_email||"",`Complete: ${rc.name}`,`${rc.name} (${rc.email}) has submitted all required documents for ${request.title}.`,rc.id);
  }
  res.redirect(`/u/${req.params.token}`);
});

const mcpLimit=rateLimit({windowMs:60*1000,max:100});
app.all("/mcp/:token",mcpLimit,handleMcp);
app.get("/mcp-info",auth,(req:any,res)=>{const f=firm(req);res.render("mcp-info",{firm:f});});

export { app };

if(require.main===module){
  startScheduler();
  const port=Number(process.env.PORT||3000);
  app.listen(port,()=>console.log(`Paperchase listening on http://localhost:${port}`));
}
