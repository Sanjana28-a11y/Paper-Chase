import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Request, Response } from "express";
import { db } from "./db.js";
import { now, uploadToken } from "./helpers.js";
import { missingRequired } from "./scheduler.js";
import { isoDateSchema } from "./schedule.js";

export function createCollectionRequest(firmId:number,input:{
 title:string;description?:string;due_date:string;
 internal_note?:string;start_mode?:"activate"|"scheduled";start_date?:string;escalation_emails?:string[];
 documents:{name:string;description?:string;required?:boolean}[];
 clients:{name:string;email:string;phone?:string;company?:string}[];
 schedule:{kind:"initial_request"|"reminder"|"final_notice"|"escalate_to_firm";offset_days_from_due:number;anchor?:"due_date"|"activation";repeat_every_days?:number;subject:string;body:string}[];
 initial_email?:{subject:string;body:string};
 activate?:boolean;
}) {
  const tx=db.transaction(()=>{
    const status=input.activate?"active":"draft";
    const startMode=input.start_mode||"activate";
    const activation=input.activate?(startMode==="scheduled"?input.start_date||null:now(db).toISOString()):null;
    const r=db.prepare(`INSERT INTO requests(firm_id,title,description,due_date,status,created_at,activated_at,internal_note,start_mode,start_date,escalation_emails)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(firmId,input.title,input.description||null,input.due_date,status,now(db).toISOString(),activation,
        input.internal_note||null,startMode,input.start_date||null,(input.escalation_emails||[]).join(", "));
    const requestId=Number(r.lastInsertRowid);
    input.documents.forEach((d,i)=>db.prepare("INSERT INTO request_documents(request_id,name,description,required,position) VALUES (?,?,?,?,?)").run(requestId,d.name,d.description||null,d.required===false?0:1,i));
    for(const c of input.clients){
      let client=db.prepare("SELECT * FROM clients WHERE firm_id=? AND email=?").get(firmId,c.email) as any;
      if(client?.deleted_at)throw new Error(`Client ${c.email} is archived`);
      if(!client){const cr=db.prepare("INSERT INTO clients(firm_id,name,email,phone,company) VALUES (?,?,?,?,?)").run(firmId,c.name,c.email,c.phone||null,c.company||null);client={id:Number(cr.lastInsertRowid)};}
      db.prepare(`INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,'pending')
        ON CONFLICT(request_id,client_id) DO UPDATE SET removed_at=NULL WHERE request_clients.removed_at IS NOT NULL`)
        .run(requestId,client.id,uploadToken());
    }
    const addStep=db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor,repeat_every_days) VALUES (?,?,?,?,?,?,1,?,?)");
    input.schedule.forEach((s,i)=>addStep.run(requestId,i+1,s.kind,s.offset_days_from_due,s.subject,s.body,s.anchor||"due_date",s.repeat_every_days||null));
    if(input.initial_email){
      addStep.run(requestId,input.schedule.length+1,"initial_request",0,input.initial_email.subject,input.initial_email.body,"activation",null);
    }
    db.prepare("INSERT INTO events(firm_id,request_id,type,detail_json,created_at) VALUES (?,?,?,?,?)").run(firmId,requestId,"request_created",JSON.stringify({source:"mcp",activate:!!input.activate}),now(db).toISOString());
    return {requestId,clientCount:input.clients.length,documentCount:input.documents.length,status};
  });
  return tx();
}

export function createMcpServer(firmId: number) {
  const server = new McpServer({ name: "Paperchase", version: "1.0.0" });
  const scheduleSchema = z.object({
    kind: z.enum(["initial_request","reminder","final_notice","escalate_to_firm"]),
    offset_days_from_due: z.number().int(),
    anchor: z.enum(["due_date","activation"]).optional(),
    repeat_every_days: z.number().int().min(1).max(365).optional(),
    subject: z.string().min(1),
    body: z.string().min(1)
  });
  const initialEmailSchema=z.object({subject:z.string().min(1),body:z.string().min(1)});
  const escalationEmailsSchema=z.array(z.string().email()).max(20).optional();
  const documentSchema = z.object({ name: z.string().min(1), description: z.string().optional(), required: z.boolean().optional() });
  const clientSchema = z.object({ name: z.string().min(1), email: z.string().email(), phone: z.string().optional(), company: z.string().optional() });

  server.registerTool("create_collection_request", {
    description: "Create a collection request. Drafts are safer and should be reviewed by the firm before activation. Write the complete schedule yourself using warm professional reminder, final notice, and escalation messages. Use placeholders {{client_name}}, {{firm_name}}, {{due_date}}, {{days_left}}, {{missing_list}}, and {{upload_link}}.",
    inputSchema: z.object({
      title: z.string().min(1),
      description: z.string().optional(),
      due_date: isoDateSchema,
      documents: z.array(documentSchema).min(1),
      clients: z.array(clientSchema).min(1),
      schedule: z.array(scheduleSchema).min(1),
      initial_email: initialEmailSchema.optional(),
      internal_note: z.string().max(2000).optional(),
      start_mode: z.enum(["activate","scheduled"]).optional(),
      start_date: isoDateSchema.optional(),
      escalation_emails: escalationEmailsSchema,
      activate: z.boolean().optional().default(false)
    }).superRefine((input,ctx)=>{
      if(input.start_mode==="scheduled"&&!input.start_date)ctx.addIssue({code:"custom",message:"A start date is required for scheduled activation.",path:["start_date"]});
      if(input.activate&&input.start_mode==="scheduled"&&input.start_date&&input.start_date<=new Date().toISOString().slice(0,10))ctx.addIssue({code:"custom",message:"The scheduled start date must be in the future.",path:["start_date"]});
    })
  }, async (input) => {
    const result=createCollectionRequest(firmId,input);
    const base = process.env.APP_BASE_URL || "http://localhost:3000";
    return { content:[{ type:"text", text: JSON.stringify({
      request_id:result.requestId, review_link:`${base}/requests/${result.requestId}`,
      clients_created:result.clientCount, documents_created:result.documentCount,
      status:input.activate?"active":"draft"
    })}] };
  });

  server.registerTool("list_requests", {
    description:"List collection requests, optionally filtered by status.",
    inputSchema:z.object({ status:z.enum(["draft","active","completed","cancelled"]).optional() })
  }, async ({status}) => {
    let sql="SELECT * FROM requests WHERE firm_id=?";
    const params:any[]=[firmId];
    if(status){sql+=" AND status=?";params.push(status);}
    const requests=db.prepare(sql+" ORDER BY created_at DESC").all(...params) as any[];
    const data=requests.map(r=>{
      const counts=db.prepare(`SELECT status,COUNT(*) n FROM request_clients WHERE request_id=? AND removed_at IS NULL GROUP BY status`).all(r.id) as any[];
      return {id:r.id,title:r.title,due_date:r.due_date,status:r.status,counts:Object.fromEntries(counts.map(c=>[c.status,c.n]))};
    });
    return {content:[{type:"text",text:JSON.stringify(data)}]};
  });

  server.registerTool("get_request_status",{
    description:"Get document and submission status for every client in a request.",
    inputSchema:z.object({request_id:z.number().int()})
  },async({request_id})=>{
    const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(request_id,firmId) as any;
    if(!r) throw new Error("Request not found");
    const docs=db.prepare("SELECT * FROM request_documents WHERE request_id=? ORDER BY position").all(request_id) as any[];
    const clients=db.prepare(`SELECT rc.*,c.name,c.email FROM request_clients rc JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL`).all(request_id) as any[];
    const data=clients.map(rc=>{
      const documents=docs.map(d=>{
        const s=db.prepare("SELECT * FROM submissions WHERE request_client_id=? AND request_document_id=? ORDER BY uploaded_at DESC").get(rc.id,d.id) as any;
        return {name:d.name,status:s?.review_status||"missing",rejected_reason:s?.reject_reason||null};
      });
      return {name:rc.name,email:rc.email,last_reminded:rc.last_reminded_at,escalated:!!rc.escalated_at,documents};
    });
    return {content:[{type:"text",text:JSON.stringify(data)}]};
  });

  server.registerTool("add_clients_to_request",{
    description:"Add or upsert clients in an existing collection request.",
    inputSchema:z.object({request_id:z.number().int(),clients:z.array(clientSchema).min(1)})
  },async({request_id,clients})=>{
    const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(request_id,firmId);
    if(!r) throw new Error("Request not found");
    let added=0;
    for(const c of clients){
      let client=db.prepare("SELECT * FROM clients WHERE firm_id=? AND email=?").get(firmId,c.email) as any;
      if(client?.deleted_at)throw new Error(`Client ${c.email} is archived`);
      if(!client){const cr=db.prepare("INSERT INTO clients(firm_id,name,email,phone,company) VALUES (?,?,?,?,?)").run(firmId,c.name,c.email,c.phone||null,c.company||null);client={id:Number(cr.lastInsertRowid)};}
      const current=db.prepare("SELECT removed_at FROM request_clients WHERE request_id=? AND client_id=?").get(request_id,client.id) as {removed_at:string|null}|undefined;
      if(current?.removed_at)db.prepare("UPDATE request_clients SET removed_at=NULL WHERE request_id=? AND client_id=?").run(request_id,client.id);
      const cr=db.prepare("INSERT OR IGNORE INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)").run(request_id,client.id,uploadToken(),"pending");
      if(cr.changes||current?.removed_at) added++;
    }
    return {content:[{type:"text",text:JSON.stringify({added})}]};
  });

  server.registerTool("update_request",{
    description:"Revise a collection request, including title, description, due date, status, documents, and schedule steps.",
    inputSchema:z.object({
      request_id:z.number().int(),title:z.string().optional(),description:z.string().optional(),
      due_date:isoDateSchema.optional(),
      status:z.enum(["draft","active","completed","cancelled"]).optional(),
      documents:z.array(documentSchema).optional(), schedule:z.array(scheduleSchema).optional(),
      initial_email:initialEmailSchema.optional(),internal_note:z.string().max(2000).optional(),
      start_mode:z.enum(["activate","scheduled"]).optional(),
      start_date:isoDateSchema.optional(),
      escalation_emails:escalationEmailsSchema
    })
  },async(input)=>{
    const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(input.request_id,firmId);
    if(!r) throw new Error("Request not found");
    if(input.title) db.prepare("UPDATE requests SET title=? WHERE id=?").run(input.title,input.request_id);
    if(input.description!==undefined) db.prepare("UPDATE requests SET description=? WHERE id=?").run(input.description,input.request_id);
    if(input.due_date) db.prepare("UPDATE requests SET due_date=? WHERE id=?").run(input.due_date,input.request_id);
    if(input.internal_note!==undefined)db.prepare("UPDATE requests SET internal_note=? WHERE id=?").run(input.internal_note,input.request_id);
    if(input.start_mode!==undefined)db.prepare("UPDATE requests SET start_mode=? WHERE id=?").run(input.start_mode,input.request_id);
    if(input.start_date!==undefined)db.prepare("UPDATE requests SET start_date=? WHERE id=?").run(input.start_date||null,input.request_id);
    if(input.escalation_emails!==undefined)db.prepare("UPDATE requests SET escalation_emails=? WHERE id=?").run(input.escalation_emails.join(", "),input.request_id);
    if(input.status){db.prepare("UPDATE requests SET status=? WHERE id=?").run(input.status,input.request_id);if(input.status==="active")db.prepare("UPDATE requests SET activated_at=? WHERE id=?").run(input.start_mode==="scheduled"?input.start_date||now(db).toISOString():now(db).toISOString(),input.request_id);}
    if(input.documents){
      const current=db.prepare("SELECT id FROM request_documents WHERE request_id=? ORDER BY position,id").all(input.request_id) as Array<{id:number}>;
      const removed=current.slice(input.documents.length);
      if(removed.some((document)=>db.prepare("SELECT 1 FROM submissions WHERE request_document_id=? LIMIT 1").get(document.id))){
        throw new Error("Cannot remove a document with uploaded files; make it optional to keep its submission history.");
      }
      db.transaction(()=>{
        input.documents!.forEach((document,index)=>{
          const existing=current[index];
          if(existing)db.prepare("UPDATE request_documents SET name=?,description=?,required=?,position=? WHERE id=? AND request_id=?")
            .run(document.name,document.description||null,document.required===false?0:1,index,existing.id,input.request_id);
          else db.prepare("INSERT INTO request_documents(request_id,name,description,required,position) VALUES (?,?,?,?,?)")
            .run(input.request_id,document.name,document.description||null,document.required===false?0:1,index);
        });
        removed.forEach((document)=>db.prepare("DELETE FROM request_documents WHERE id=? AND request_id=?").run(document.id,input.request_id));
      })();
    }
    if(input.schedule){
      const current=db.prepare("SELECT id FROM schedule_steps WHERE request_id=? ORDER BY step_order,id").all(input.request_id) as Array<{id:number}>;
      db.transaction(()=>{
        input.schedule!.forEach((step,index)=>{
          const existing=current[index];
          if(existing)db.prepare(`UPDATE schedule_steps SET step_order=?,kind=?,offset_days_from_due=?,subject=?,body=?,enabled=1,anchor=?,repeat_every_days=?
            WHERE id=? AND request_id=?`).run(index+1,step.kind,step.offset_days_from_due,step.subject,step.body,step.anchor||"due_date",step.repeat_every_days||null,existing.id,input.request_id);
          else db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor,repeat_every_days) VALUES (?,?,?,?,?,?,1,?,?)")
            .run(input.request_id,index+1,step.kind,step.offset_days_from_due,step.subject,step.body,step.anchor||"due_date",step.repeat_every_days||null);
        });
        current.slice(input.schedule!.length).forEach((step)=>db.prepare("DELETE FROM schedule_steps WHERE id=? AND request_id=?").run(step.id,input.request_id));
      })();
    }
    if(input.initial_email){
      const step=db.prepare("SELECT id FROM schedule_steps WHERE request_id=? AND kind='initial_request' ORDER BY step_order LIMIT 1").get(input.request_id) as {id:number}|undefined;
      if(step)db.prepare("UPDATE schedule_steps SET subject=?,body=? WHERE id=?").run(input.initial_email.subject,input.initial_email.body,step.id);
      else {
        const order=(db.prepare("SELECT COALESCE(MAX(step_order),0)+1 AS next FROM schedule_steps WHERE request_id=?").get(input.request_id) as {next:number}).next;
        db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled,anchor) VALUES (?,?,'initial_request',0,?,?,1,'activation')")
          .run(input.request_id,order,input.initial_email.subject,input.initial_email.body);
      }
    }
    db.prepare("INSERT INTO events(firm_id,request_id,type,detail_json,created_at) VALUES (?,?,?,?,?)").run(firmId,input.request_id,"request_updated","{}",now(db).toISOString());
    return {content:[{type:"text",text:JSON.stringify({request_id:input.request_id,updated:true})}]};
  });

  server.registerTool("send_nudge_now",{
    description:"Immediately queue a reminder to selected clients or all clients with missing required documents. The request must be active.",
    inputSchema:z.object({request_id:z.number().int(),client_emails:z.array(z.string().email()).optional(),custom_message:z.string().optional()})
  },async(input)=>{
    const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(input.request_id,firmId) as any;
    if(!r) throw new Error("Request not found");
    if(r.status==="draft") throw new Error("Cannot send nudges while the request is draft");
    const firm=db.prepare("SELECT * FROM firms WHERE id=?").get(firmId) as any;
    const {queueEmail}=await import("./email.js");
    let rows=db.prepare(`SELECT rc.*,c.name,c.email FROM request_clients rc JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL AND c.deleted_at IS NULL`).all(input.request_id) as any[];
    if(input.client_emails) rows=rows.filter(rc=>input.client_emails!.includes(rc.email));
    let sent=0;
    for(const rc of rows){const missing=missingRequired(input.request_id,rc.id);if(!missing.length)continue;
      const subject="Reminder: documents requested";
      const body=(input.custom_message||"Please upload the remaining documents.")+`\n\n${missing.map(d=>"• "+d.name).join("\n")}\n\nUpload: ${process.env.APP_BASE_URL||"http://localhost:3000"}/u/${rc.upload_token}\nReply-to: ${firm.reply_to_email||""}`;
      await queueEmail(firmId,rc.email,subject,body,rc.id);sent++;
    }
    return {content:[{type:"text",text:JSON.stringify({queued:sent})}]};
  });

  server.registerTool("get_missing_documents_report",{
    description:"Return a plain-text report of every incomplete client and the required documents they still owe.",
    inputSchema:z.object({request_id:z.number().int()})
  },async({request_id})=>{
    const r=db.prepare("SELECT * FROM requests WHERE id=? AND firm_id=?").get(request_id,firmId) as any;
    if(!r) throw new Error("Request not found");
    const rows=db.prepare(`SELECT rc.*,c.name,c.email FROM request_clients rc JOIN clients c ON c.id=rc.client_id WHERE rc.request_id=? AND rc.removed_at IS NULL`).all(request_id) as any[];
    const lines=[`${r.title} — due ${r.due_date}`];
    for(const rc of rows){const missing=missingRequired(request_id,rc.id);if(missing.length)lines.push(`${rc.name} (${rc.email}): ${missing.map(d=>d.name).join(", ")}`);}
    return {content:[{type:"text",text:lines.join("\n")}]};
  });

  return server;
}

export async function handleMcp(req: Request, res: Response) {
  const token=(req.params.token||"");
  const firm=db.prepare("SELECT * FROM firms WHERE mcp_token=?").get(token) as any;
  if(!firm){res.status(404).json({error:"Unknown MCP token"});return;}
  const server=createMcpServer(firm.id);
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
  await server.connect(transport);
  await transport.handleRequest(req,res,req.body);
  res.on("close",()=>{transport.close();server.close();});
}
