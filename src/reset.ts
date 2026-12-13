import fs from "fs";
import path from "path";
import { db } from "./db.js";
db.close();
const dbPath=process.env.DB_PATH||"./data/app.db";
for(const suffix of ["","-shm","-wal"]){const p=dbPath+suffix;if(fs.existsSync(p))fs.unlinkSync(p);}
const uploadDir=process.env.UPLOAD_DIR||"./data/uploads";
if(fs.existsSync(uploadDir)){fs.rmSync(uploadDir,{recursive:true,force:true});}
console.log("Reset complete. Run npm run seed.");
