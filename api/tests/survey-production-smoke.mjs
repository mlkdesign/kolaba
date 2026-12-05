// Explicitly opt-in: creates one synthetic response, verifies persistence/deduplication, removes only its UUID.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
if(process.env.SURVEY_PRODUCTION_SMOKE!=='1')throw Error('Set SURVEY_PRODUCTION_SMOKE=1 to run the production storage check');
const source=readFileSync('../shared/survey.ts','utf8');const qs=JSON.parse(source.slice(source.indexOf('= [')+2).replace(/;\s*$/,''));
const id=randomUUID();
const answers=Object.fromEntries(qs.filter(q=>q.required).map(q=>[q.id,{value:q.kind==='text'?'QA synthetic test location':q.kind==='multi'?['o1']:'o1'}]));
const payload={id,version:1,language:'en',answers,email:null,website:''};
const db=sql=>JSON.parse(execFileSync('node_modules/.bin/wrangler',['d1','execute','kolaba-db','--remote','--command',sql,'--json'],{encoding:'utf8'}));
try{
 for(let i=0;i<2;i++){
  const res=await fetch('https://api.kolaba.app/v1/survey',{method:'POST',headers:{Origin:'https://kolaba.app','Content-Type':'application/json'},body:JSON.stringify(payload)});
  assert.equal(res.status,201);assert.equal((await res.json()).status,'saved');
 }
 const result=db(`SELECT COUNT(*) AS n FROM ugc_survey_responses WHERE id='${id}' AND email IS NULL AND language='en'`);
 assert.equal(result[0].results[0].n,1);
 console.log('PASS production: confirmed saved response; retry counted once.');
}finally{
 db(`DELETE FROM ugc_survey_responses WHERE id='${id}'`);
 const result=db(`SELECT COUNT(*) AS n FROM ugc_survey_responses WHERE id='${id}'`);assert.equal(result[0].results[0].n,0);
 console.log('Synthetic production response removed; no respondent data was changed.');
}
