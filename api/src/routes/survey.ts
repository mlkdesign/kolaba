import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { QUESTIONS, SURVEY_VERSION } from '../../../shared/survey';
import { clientIP, rateLimit } from '../lib/auth';
import { fail, now } from '../lib/util';

export const survey = new Hono<AppEnv>();
survey.use('*', bodyLimit({ maxSize: 24 * 1024, onError: c => c.json({error:{code:'payload_too_large'}},413) }));
const Answer = z.object({ value: z.union([z.string().max(2000),z.array(z.string().max(40)).max(15)]), other: z.string().trim().max(500).optional() }).strict();
const Submission = z.object({ id: z.string().uuid(), version: z.literal(SURVEY_VERSION), language: z.enum(['en','uk','ru']),
  answers: z.record(Answer), email: z.string().trim().toLowerCase().email().max(254).nullable(), website: z.string().max(200).optional() }).strict();
survey.post('/', async c => {
  const origin=c.req.header('Origin');
  const allowed=['https://kolaba.app','https://www.kolaba.app',...(c.env.ALLOWED_ORIGINS||'').split(',')];
  if(origin && !allowed.includes(origin)) fail(403,'origin_not_allowed');
  await rateLimit(c,'RL_AUTH',`ugc-survey:${clientIP(c)}`);
  const input=Submission.parse(await c.req.json());
  if(input.website) fail(400,'invalid_request');
  if(Object.keys(input.answers).some(id=>!QUESTIONS.some(q=>q.id===id))) fail(400,'invalid_request');
  const answers:Record<string,z.infer<typeof Answer>>={};
  for(const q of QUESTIONS){
    const a=input.answers[q.id];
    if(!a || (typeof a.value==='string' ? !a.value.trim() : !a.value.length)){
      if(q.required) fail(400,'invalid_request');
      continue;
    }
    if(q.kind==='text'||q.kind==='paragraph'){
      if(typeof a.value!=='string') fail(400,'invalid_request');
      answers[q.id]={value:(a.value as string).trim()}; continue;
    }
    const values=q.kind==='multi'?a.value:[a.value];
    if(!Array.isArray(values)||values.some(v=>typeof v!=='string'||(!q.options?.some(o=>o.id===v)&&!(q.other&&v==='other')))) fail(400,'invalid_request');
    const choices=values as string[];
    if(new Set(choices).size!==choices.length || (q.exclusive&&choices.includes(q.exclusive)&&choices.length>1)) fail(400,'invalid_request');
    if(choices.includes('other')&&!a.other?.trim()) fail(400,'invalid_request');
    answers[q.id]={value:q.kind==='multi'?choices:choices[0],...(choices.includes('other')?{other:a.other!.trim()}: {})};
  }
  // Idempotent submission: retrying the same request never adds a second respondent.
  await c.env.DB.prepare('INSERT OR IGNORE INTO ugc_survey_responses (id,version,language,answers,email,created_at) VALUES (?,?,?,?,?,?)')
    .bind(input.id,SURVEY_VERSION,input.language,JSON.stringify(answers),input.email,now()).run();
  return c.json({status:'saved'},201);
});

interface Row {id:string; language:string; answers:string; email:string|null; created_at:number}
export const surveyAdmin = new Hono<AppEnv>();
// Mounted only AFTER the existing admin authentication middleware.
surveyAdmin.get('/summary',async c=>{
  const language=c.req.query('language');
  if(language&&!['en','uk','ru'].includes(language)) fail(400,'invalid_request');
  const where=language?' WHERE language = ?':'';
  const bind=(sql:string)=>language?c.env.DB.prepare(sql).bind(language):c.env.DB.prepare(sql);
  const totals=await bind(`SELECT COUNT(*) AS total, COUNT(email) AS contacts FROM ugc_survey_responses${where}`).first();
  const langs=await c.env.DB.prepare('SELECT language, COUNT(*) AS count FROM ugc_survey_responses GROUP BY language').all();
  const questions=[];
  for(const q of QUESTIONS){
    const path=`$.${q.id}.value`;
    const count=await bind(`SELECT COUNT(*) AS n FROM ugc_survey_responses${where?where+' AND':' WHERE'} json_extract(answers,'${path}') IS NOT NULL`).first<{n:number}>();
    let choices:unknown[]=[];
    if(q.options){
      const sql=q.kind==='multi'
        ? `SELECT j.value AS value,COUNT(*) AS count FROM ugc_survey_responses r, json_each(r.answers,'${path}') j${where} GROUP BY j.value`
        : `SELECT json_extract(answers,'${path}') AS value, COUNT(*) AS count FROM ugc_survey_responses${where?where+' AND':' WHERE'} json_extract(answers,'${path}') IS NOT NULL GROUP BY value`;
      choices=(await bind(sql).all()).results;
    }
    questions.push({id:q.id,answered:count?.n??0,choices});
  }
  return c.json({totals,languages:langs.results,questions});
});
surveyAdmin.get('/responses',async c=>{
  const pageNumber=Number(c.req.query('page')||1);
  const p=Number.isFinite(pageNumber)?Math.max(1,Math.min(1000000,Math.trunc(pageNumber))):1;
  const language=c.req.query('language');
  if(language&&!['en','uk','ru'].includes(language)) fail(400,'invalid_request');
  const contacts=c.req.query('contacts')==='1';
  const clauses=[...(language?['language = ?']:[]),...(contacts?['email IS NOT NULL']:[])];
  const where=clauses.length?' WHERE '+clauses.join(' AND '):'';
  const args=language?[language,50,(p-1)*50]:[50,(p-1)*50];
  const rows=await c.env.DB.prepare(`SELECT id,language,answers,email,created_at FROM ugc_survey_responses${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...args).all<Row>();
  return c.json({items:rows.results.map(r=>({...r,answers:JSON.parse(r.answers)})),page:p});
});
