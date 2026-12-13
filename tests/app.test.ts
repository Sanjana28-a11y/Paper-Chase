import { beforeAll,afterAll,describe,it,expect } from "vitest";
import fs from "fs";
import path from "path";
import bcrypt from "bcrypt";

process.env.DB_PATH="./data/test-app.db";
process.env.UPLOAD_DIR="./data/test-upload-files";
const dbModule=await import("../src/db.js");
const helpers=await import("../src/helpers.js");
const activityModule=await import("../src/activity.js");
const schedulerModule=await import("../src/scheduler.js");
const requestsModule=await import("../src/requests.js");

beforeAll(()=>{dbModule.initDb();});
afterAll(()=>{dbModule.db.close();for(const p of ["./data/test-app.db","./data/test-app.db-shm","./data/test-app.db-wal"])if(fs.existsSync(p))fs.unlinkSync(p);if(fs.existsSync(process.env.UPLOAD_DIR!))fs.rmSync(process.env.UPLOAD_DIR!,{recursive:true,force:true});});

describe("scheduler and MCP",()=>{
  it("honors clock offset for time travel",()=>{
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','7')").run();
    const real=helpers.now(dbModule.db);
    expect(real.getUTCDate()).toBe(new Date().getUTCDate()+7>=32?new Date().getUTCDate()+7-31:new Date().getUTCDate()+7);
  });

  describe("activity pagination",()=>{
    it("groups consecutive events before paging and clamps to the last page",()=>{
      const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
        .run("Activity test firm","activity-pagination-token","2026-01-01").lastInsertRowid);
      const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
        .run(firmId,"Activity request","2026-12-31","active","2026-01-01").lastInsertRowid);
      const insert=dbModule.db.prepare("INSERT INTO events(firm_id,request_id,type,detail_json,created_at) VALUES (?,?,?,?,?)");
      insert.run(firmId,requestId,"document_added","{}","2026-03-01T10:00:00.000Z");
      insert.run(firmId,requestId,"client_added","{}","2026-03-02T10:00:00.000Z");
      insert.run(firmId,requestId,"request_updated","{}","2026-03-03T10:00:00.000Z");
      insert.run(firmId,requestId,"client_added","{}","2026-03-04T10:00:00.000Z");
      for(let i=0;i<3;i++)insert.run(firmId,requestId,"reminder_sent","{}",`2026-03-05T10:0${i}:00.000Z`);

      const first=activityModule.getActivity({firmId,requestId,page:1,pageSize:2});
      expect(first.total).toBe(5);
      expect(first.totalPages).toBe(3);
      expect(first.items.map(item=>item.type)).toEqual(["reminder_sent","client_added"]);
      expect(first.items[0].event_count).toBe(3);

      const filtered=activityModule.getActivity({firmId,requestId,type:"client_added",page:1,pageSize:2});
      expect(filtered.total).toBe(2);
      expect(filtered.items).toHaveLength(2);

      const clamped=activityModule.getActivity({firmId,requestId,page:999,pageSize:2});
      expect(clamped.page).toBe(3);
      expect(clamped.items.map(item=>item.type)).toEqual(["document_added"]);
    });

    it("counts grouped reminders and distinct clients separately",()=>{
      const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
        .run("Reminder summary firm","reminder-summary-token","2026-01-01").lastInsertRowid);
      const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
        .run(firmId,"Reminder summary request","2026-12-31","active","2026-01-01").lastInsertRowid);
      const addClient=dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)");
      const addRequestClient=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)");
      const requestClientIds:number[]=[];
      for(let index=1;index<=12;index++){
        const clientId=Number(addClient.run(firmId,`Reminder client ${index}`,`reminder-${index}@example.com`).lastInsertRowid);
        requestClientIds.push(Number(addRequestClient.run(requestId,clientId,`reminder-token-${index}`,"pending").lastInsertRowid));
      }
      const addEvent=dbModule.db.prepare("INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at) VALUES (?,?,?,?,?,?)");
      for(let index=0;index<27;index++){
        addEvent.run(firmId,requestId,requestClientIds[index%requestClientIds.length],"reminder_sent","{}",
          `2026-03-05T10:${String(index).padStart(2,"0")}:00.000Z`);
      }
      const page=activityModule.getActivity({firmId,requestId,page:1,pageSize:6});
      expect(page.items[0].event_count).toBe(27);
      expect(page.items[0].distinct_client_count).toBe(12);
      expect(activityModule.activityLabel(page.items[0])).toBe("27 reminders sent to 12 clients");
    });

    it("reports uploaded documents separately from the clients who uploaded them",()=>{
      const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
        .run("Upload summary firm","upload-summary-token","2026-01-01").lastInsertRowid);
      const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
        .run(firmId,"Upload summary request","2026-12-31","active","2026-01-01").lastInsertRowid);
      const clientId=Number(dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)")
        .run(firmId,"Upload client","upload@example.com").lastInsertRowid);
      const requestClientId=Number(dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)")
        .run(requestId,clientId,"upload-summary-client-token","pending").lastInsertRowid);
      const insert=dbModule.db.prepare("INSERT INTO events(firm_id,request_id,request_client_id,type,detail_json,created_at) VALUES (?,?,?,?,?,?)");
      insert.run(firmId,requestId,requestClientId,"files_uploaded",JSON.stringify({count:1}),"2026-03-01T10:00:00.000Z");
      insert.run(firmId,requestId,requestClientId,"files_uploaded",JSON.stringify({count:1}),"2026-03-01T09:00:00.000Z");

      const page=activityModule.getActivity({firmId,requestId,page:1,pageSize:6});
      expect(activityModule.activityLabel(page.items[0])).toBe("2 documents uploaded by 1 client");
    });
  });
  it("enforces step-run idempotency",()=>{
    dbModule.db.exec("DELETE FROM firms");
    const firm=dbModule.db.prepare("INSERT INTO firms(name,mcp_token,reply_to_email,created_at) VALUES ('Test','test-token','test@example.com','2026-01-01')").run();
    const fid=Number(firm.lastInsertRowid);
    const req=dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)").run(fid,"Test","2026-01-20","draft","2026-01-01");
    const rid=Number(req.lastInsertRowid);
    const client=dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)").run(fid,"A","a@example.com");
    const rc=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)").run(rid,Number(client.lastInsertRowid),"token","pending");
    const step=dbModule.db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled) VALUES (?,?,?,?,?,?,1)").run(rid,1,"reminder",-7,"Hi","Body");
    const ins=dbModule.db.prepare("INSERT INTO step_runs(schedule_step_id,request_client_id,run_at,result) VALUES (?,?,?,?)");
    ins.run(Number(step.lastInsertRowid),Number(rc.lastInsertRowid),"2026-01-01","queued");
    expect(()=>ins.run(Number(step.lastInsertRowid),Number(rc.lastInsertRowid),"2026-01-01","queued")).toThrow();
  });
  it("creates a collection request through the MCP function",async()=>{
    const mcp=await import("../src/mcp.js");
    const firm=dbModule.db.prepare("SELECT id FROM firms LIMIT 1").get() as any;
    const result=mcp.createCollectionRequest(firm.id,{
      title:"MCP test",due_date:"2026-02-20",
      documents:[{name:"Bank statement",required:true}],
      clients:[{name:"Client One",email:"one@example.com"}],
      schedule:[{kind:"reminder",offset_days_from_due:-7,subject:"Reminder",body:"Upload {{missing_list}}"}],
      activate:false
    });
    expect(result.requestId).toBeGreaterThan(0);
    expect(result.documentCount).toBe(1);expect(result.clientCount).toBe(1);expect(result.status).toBe("draft");
  });

  it("resets simulated escalation state and recomputes client status",()=>{
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
    const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
      .run("Clock reset firm","clock-reset-token","2026-01-01").lastInsertRowid);
    const dueDate=helpers.addDays(helpers.todayString(dbModule.db),1);
    const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
      .run(firmId,"Clock reset request",dueDate,"active","2026-01-01").lastInsertRowid);
    const documentId=Number(dbModule.db.prepare("INSERT INTO request_documents(request_id,name,required,position) VALUES (?,?,1,0)")
      .run(requestId,"Tax record").lastInsertRowid);
    const scheduleStepId=Number(dbModule.db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body) VALUES (?,?,?,?,?,?)")
      .run(requestId,1,"reminder",-7,"Reminder","Body").lastInsertRowid);
    const addClient=dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)");
    const addRequestClient=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status,last_reminded_at,escalated_at) VALUES (?,?,?,?,?,?)");
    const pendingClientId=Number(addClient.run(firmId,"Pending reset client","pending-reset@example.com").lastInsertRowid);
    const completeClientId=Number(addClient.run(firmId,"Complete reset client","complete-reset@example.com").lastInsertRowid);
    const pendingId=Number(addRequestClient.run(requestId,pendingClientId,"pending-reset-token","overdue",null,"simulated-escalation").lastInsertRowid);
    const completeId=Number(addRequestClient.run(requestId,completeClientId,"complete-reset-token","overdue",null,"simulated-escalation").lastInsertRowid);
    dbModule.db.prepare("INSERT INTO submissions(request_client_id,request_document_id,filename,stored_path,size,uploaded_at,review_status) VALUES (?,?,?,?,?,?,?)")
      .run(completeId,documentId,"tax.pdf","unused",10,"2026-01-01","accepted");
    const insertRun=dbModule.db.prepare("INSERT INTO step_runs(schedule_step_id,request_client_id,run_at,result) VALUES (?,?,?,?)");
    insertRun.run(scheduleStepId,pendingId,"simulated","queued");
    insertRun.run(scheduleStepId,completeId,"simulated","queued");
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','14')").run();

    schedulerModule.resetDemoClock(firmId);

    expect(dbModule.db.prepare("SELECT value FROM settings WHERE key='clock_offset_days'").get()).toEqual({value:"0"});
    expect(dbModule.db.prepare("SELECT status,escalated_at FROM request_clients WHERE id=?").get(pendingId)).toEqual({status:"pending",escalated_at:null});
    expect(dbModule.db.prepare("SELECT status,escalated_at FROM request_clients WHERE id=?").get(completeId)).toEqual({status:"complete",escalated_at:null});
    expect(dbModule.db.prepare("SELECT COUNT(*) AS count FROM step_runs").get()).toEqual({count:0});
    expect(dbModule.db.prepare("SELECT COUNT(*) AS count FROM events WHERE firm_id=? AND type='demo_clock_reset'").get(firmId)).toEqual({count:1});
  });
});

describe("requests list query",()=>{
  it("filters by status and title, sorts by progress, and clamps to the last page",()=>{
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
    const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
      .run("Request list firm","requests-list-token","2026-01-01").lastInsertRowid);
    const statuses=["draft","active","completed","cancelled","active"];
    const insertRequest=dbModule.db.prepare("INSERT INTO requests(firm_id,title,description,due_date,status,created_at) VALUES (?,?,?,?,?,?)");
    const insertClient=dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)");
    const insertRequestClient=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)");
    for(let index=1;index<=15;index++){
      const requestId=Number(insertRequest.run(firmId,`Needle collection ${String(index).padStart(2,"0")}`,"List query fixture",
        helpers.addDays(helpers.todayString(dbModule.db),index-8),statuses[(index-1)%statuses.length],
        `2026-01-${String(index).padStart(2,"0")}T00:00:00.000Z`).lastInsertRowid);
      if(statuses[(index-1)%statuses.length]!=="active")continue;
      const completeCount=Math.min(2,Math.floor(index/3));
      for(let clientIndex=1;clientIndex<=2;clientIndex++){
        const clientId=Number(insertClient.run(firmId,`Client ${index}-${clientIndex}`,`client-${index}-${clientIndex}@example.com`).lastInsertRowid);
        insertRequestClient.run(requestId,clientId,`request-client-${index}-${clientIndex}`,
          clientIndex<=completeCount?"complete":"pending");
      }
    }
    const firstActive=Number(dbModule.db.prepare("SELECT id FROM requests WHERE firm_id=? AND title=?")
      .get(firmId,"Needle collection 02")?.id);
    const removedClientId=Number(insertClient.run(firmId,"Removed client","removed-client@example.com").lastInsertRowid);
    const removedMembership=Number(insertRequestClient.run(firstActive,removedClientId,"removed-membership-token","pending").lastInsertRowid);
    dbModule.db.prepare("UPDATE request_clients SET removed_at=? WHERE id=?").run("2026-01-03T00:00:00.000Z",removedMembership);

    const active=requestsModule.getRequests({firmId,status:"active",search:"needle",sort:"due_date",page:1,pageSize:10});
    expect(active.total).toBe(6);
    expect(active.counts).toMatchObject({all:15,draft:3,active:6,completed:3,cancelled:3});

    const progress=requestsModule.getRequests({firmId,status:"active",search:"needle",sort:"progress",page:1,pageSize:10});
    expect(progress.items[0].percent_complete).toBe(100);
    expect(active.items.find((item)=>item.id===firstActive)?.total_clients).toBe(2);

    const lastPage=requestsModule.getRequests({firmId,status:"all",search:"needle",sort:"due_date",page:999,pageSize:10});
    expect(lastPage.page).toBe(2);
    expect(lastPage.items).toHaveLength(5);

    const noMatches=requestsModule.getRequests({firmId,status:"draft",search:"does not exist",sort:"recently_created",page:1,pageSize:10});
    expect(noMatches.total).toBe(0);
    expect(noMatches.page).toBe(1);
  });
});

describe("dashboard and simulated time helpers",()=>{
  it("counts clients in mutually exclusive dashboard groups",()=>{
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
    const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,created_at) VALUES (?,?,?)")
      .run("Dashboard test firm","dashboard-stats-token","2026-01-01").lastInsertRowid);
    const today=helpers.todayString(dbModule.db);
    const yesterday=helpers.addDays(today,-1);
    const activeRequest=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
      .run(firmId,"Current request",today,"active","2026-01-01").lastInsertRowid);
    const overdueRequest=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
      .run(firmId,"Past-due request",yesterday,"active","2026-01-01").lastInsertRowid);
    const insertClient=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)");
    const insertStatus=(requestId:number,token:string,status:string)=>{
      const clientId=Number(dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)")
        .run(firmId,token,`${token}@example.com`).lastInsertRowid);
      insertClient.run(requestId,clientId,token,status);
    };
    insertStatus(activeRequest,"dashboard-complete","complete");
    insertStatus(activeRequest,"dashboard-pending","pending");
    insertStatus(activeRequest,"dashboard-partial","partial");
    insertStatus(overdueRequest,"dashboard-overdue","pending");

    const stats=helpers.getDashboardStats(dbModule.db,firmId);
    expect(stats).toMatchObject({activeRequests:2,totalClients:4,completeClients:1,awaitingDocuments:2,overdueClients:1});
    expect(stats.completeClients+stats.awaitingDocuments+stats.overdueClients).toBe(stats.totalClients);
  });

  it("formats relative times against simulated now and avoids future labels",()=>{
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','14')").run();
    const simulatedNow=helpers.now(dbModule.db);
    const recent=new Date(simulatedNow.getTime()-302000).toISOString();
    const ahead=new Date(simulatedNow.getTime()+60000).toISOString();
    const yesterday=new Date(simulatedNow.getTime()-86402000).toISOString();
    const threeDaysAgo=new Date(Date.UTC(simulatedNow.getUTCFullYear(),simulatedNow.getUTCMonth(),simulatedNow.getUTCDate()-3,23,59,59)).toISOString();

    expect(helpers.relativeTime(dbModule.db,recent)).toBe("5 min ago");
    expect(helpers.relativeTime(dbModule.db,ahead)).toBe("just now");
    expect(helpers.relativeTime(dbModule.db,yesterday)).toBe("Yesterday");
    expect(helpers.relativeTime(dbModule.db,threeDaysAgo)).toBe("3 days ago");
    expect(helpers.formatDate("2026-12-25")).toBe("25 Dec 2026");
    dbModule.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('clock_offset_days','0')").run();
  });

  it("logs one escalation event for a run with multiple missing clients",()=>{
    const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,reply_to_email,created_at) VALUES (?,?,?,?)")
      .run("Escalation test firm","escalation-test-token","firm@example.com","2026-01-01").lastInsertRowid);
    const dueDate=helpers.todayString(dbModule.db);
    const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
      .run(firmId,"Escalation request",dueDate,"active","2026-01-01").lastInsertRowid);
    dbModule.db.prepare("INSERT INTO request_documents(request_id,name,required,position) VALUES (?,?,1,0)")
      .run(requestId,"Tax record");
    const insertClient=dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)");
    for(let index=1;index<=3;index++){
      const clientId=Number(dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)")
        .run(firmId,`Escalation client ${index}`,`escalation-${index}@example.com`).lastInsertRowid);
      insertClient.run(requestId,clientId,`escalation-token-${index}`,"pending");
    }
    dbModule.db.prepare("INSERT INTO schedule_steps(request_id,step_order,kind,offset_days_from_due,subject,body,enabled) VALUES (?,?,?,?,?,?,1)")
      .run(requestId,1,"escalate_to_firm",0,"Escalation","{{missing_list}}");

    const resendKey=process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      schedulerModule.runScheduler();
      schedulerModule.runScheduler();
    } finally {
      if(resendKey!==undefined)process.env.RESEND_API_KEY=resendKey;
    }

    expect(dbModule.db.prepare("SELECT COUNT(*) AS count FROM step_runs WHERE schedule_step_id=(SELECT id FROM schedule_steps WHERE request_id=?)").get(requestId)).toEqual({count:3});
    expect(dbModule.db.prepare("SELECT COUNT(*) AS count FROM events WHERE request_id=? AND type='escalated'").get(requestId)).toEqual({count:1});
    expect(dbModule.db.prepare("SELECT request_client_id FROM events WHERE request_id=? AND type='escalated'").get(requestId)).toEqual({request_client_id:null});
    expect(dbModule.db.prepare("SELECT COUNT(*) AS count FROM request_clients WHERE request_id=? AND escalated_at IS NOT NULL").get(requestId)).toEqual({count:3});
    const activity=activityModule.getActivity({firmId,requestId,page:1,pageSize:6});
    expect(activityModule.activityLabel(activity.items[0])).toBe("Escalation sent to you: 3 clients still missing documents");
  });
});

describe("public client uploads",()=>{
  it("accepts token-authorized files and keeps CSRF on firm forms",async()=>{
    const firmId=Number(dbModule.db.prepare("INSERT INTO firms(name,mcp_token,reply_to_email,created_at) VALUES (?,?,?,?)")
      .run("Upload test firm","upload-test-mcp-token","firm@example.com","2026-01-01").lastInsertRowid);
    const password=await bcrypt.hash("upload-test-password",4);
    dbModule.db.prepare("INSERT INTO users(firm_id,email,password_hash) VALUES (?,?,?)").run(firmId,"upload-test@example.com",password);
    const requestId=Number(dbModule.db.prepare("INSERT INTO requests(firm_id,title,due_date,status,created_at) VALUES (?,?,?,?,?)")
      .run(firmId,"Upload route test","2099-12-31","active","2026-01-01").lastInsertRowid);
    const documentId=Number(dbModule.db.prepare("INSERT INTO request_documents(request_id,name,required,position) VALUES (?,?,1,0)")
      .run(requestId,"Tax certificate").lastInsertRowid);
    const clientId=Number(dbModule.db.prepare("INSERT INTO clients(firm_id,name,email) VALUES (?,?,?)")
      .run(firmId,"Upload Client","upload-client@example.com").lastInsertRowid);
    const requestClientId=Number(dbModule.db.prepare("INSERT INTO request_clients(request_id,client_id,upload_token,status) VALUES (?,?,?,?)")
      .run(requestId,clientId,"long-random-test-upload-token","partial").lastInsertRowid);
    const {app}=await import("../src/server.js");
    const server=app.listen(0);

    try {
      await new Promise<void>((resolve)=>server.once("listening",resolve));
      const address=server.address();
      if(!address||typeof address==="string")throw new Error("Could not read the test server address.");
      const baseUrl=`http://127.0.0.1:${address.port}`;

      const mcpResponse=await fetch(`${baseUrl}/mcp/upload-test-mcp-token`,{
        method:"POST",
        headers:{accept:"application/json, text/event-stream","content-type":"application/json"},
        body:JSON.stringify({
          jsonrpc:"2.0",
          id:1,
          method:"initialize",
          params:{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"csrf-regression-test",version:"1.0.0"}}
        })
      });
      expect(mcpResponse.status).toBe(200);

      const form=new FormData();
      form.set("document_id",String(documentId));
      form.append("files",new Blob([Buffer.from("%PDF-1.4\\nPaperchase upload test\\n")],{type:"application/pdf"}),"payment-proof.pdf");
      const uploadResponse=await fetch(`${baseUrl}/u/long-random-test-upload-token/upload`,{method:"POST",body:form,redirect:"manual"});
      expect(uploadResponse.status).toBe(302);
      expect(dbModule.db.prepare("SELECT filename FROM submissions WHERE request_client_id=?").get(requestClientId)).toEqual({filename:"payment-proof.pdf"});
      expect(dbModule.db.prepare("SELECT status FROM request_clients WHERE id=?").get(requestClientId)).toEqual({status:"pending"});

      const loginPage=await fetch(`${baseUrl}/login`);
      const loginHtml=await loginPage.text();
      const sessionCookie=loginPage.headers.get("set-cookie")?.split(";")[0];
      const csrfToken=loginHtml.match(/name="csrf" value="([^"]+)"/)?.[1];
      expect(sessionCookie).toBeTruthy();
      expect(csrfToken).toBeTruthy();

      const loginResponse=await fetch(`${baseUrl}/login`,{
        method:"POST",
        headers:{"content-type":"application/x-www-form-urlencoded","cookie":sessionCookie!},
        body:new URLSearchParams({email:"upload-test@example.com",password:"upload-test-password",csrf:csrfToken!}),
        redirect:"manual"
      });
      expect(loginResponse.status).toBe(302);
      const authCookie=loginResponse.headers.get("set-cookie")?.split(";")[0]||sessionCookie!;
      const requestPage=await fetch(`${baseUrl}/requests/${requestId}`,{headers:{cookie:authCookie}});
      const requestHtml=await requestPage.text();
      const editCsrf=requestHtml.match(/name="csrf" value="([^"]+)"/)?.[1];
      expect(requestPage.status,requestHtml).toBe(200);
      expect(requestHtml).toContain('data-file-name="payment-proof.pdf"');
      expect(requestHtml).toContain("status--pending");
      expect(editCsrf).toBeTruthy();

      const dueDateForm={title:"Upload route test",description:"",due_date:"2099-12-30"};
      const deniedEdit=await fetch(`${baseUrl}/requests/${requestId}/update`,{
        method:"POST",
        headers:{"content-type":"application/x-www-form-urlencoded","cookie":authCookie},
        body:new URLSearchParams(dueDateForm),
        redirect:"manual"
      });
      expect(deniedEdit.status).toBe(403);

      const acceptedEdit=await fetch(`${baseUrl}/requests/${requestId}/update`,{
        method:"POST",
        headers:{"content-type":"application/x-www-form-urlencoded","cookie":authCookie},
        body:new URLSearchParams({...dueDateForm,csrf:editCsrf!}),
        redirect:"manual"
      });
      expect(acceptedEdit.status).toBe(302);
      expect(dbModule.db.prepare("SELECT due_date FROM requests WHERE id=?").get(requestId)).toEqual({due_date:"2099-12-30"});

      const invalidTypeForm=new FormData();
      invalidTypeForm.set("document_id",String(documentId));
      invalidTypeForm.append("files",new Blob(["not an executable"],{type:"application/octet-stream"}),"malware.exe");
      const invalidTypeResponse=await fetch(`${baseUrl}/u/long-random-test-upload-token/upload`,{method:"POST",body:invalidTypeForm});
      expect(invalidTypeResponse.status).toBe(400);
      expect(await invalidTypeResponse.text()).toContain("This file type isn't supported");

      const oversizedForm=new FormData();
      oversizedForm.set("document_id",String(documentId));
      oversizedForm.append("files",new Blob([Buffer.alloc(15*1024*1024+1)],{type:"application/pdf"}),"large.pdf");
      const oversizedResponse=await fetch(`${baseUrl}/u/long-random-test-upload-token/upload`,{method:"POST",body:oversizedForm});
      expect(oversizedResponse.status).toBe(413);
      expect(await oversizedResponse.text()).toContain("15 MB or smaller");
    } finally {
      await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    }
  });
});
