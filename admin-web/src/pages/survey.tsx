import { useState } from 'react';
import { api, errorText } from '../api';
import { PageHeader } from '../app';
import { Button, ErrorState, KPI, Loading, fmtDateTime, fmtNum, useLoad } from '../ui';
import { QUESTIONS, type Language } from '../../../shared/survey';
import usersIcon from '../assets/icons/users.svg';
import mailIcon from '../assets/icons/mail.svg';
import './survey.css';
interface Summary {totals:{total:number;contacts:number};languages:{language:string;count:number}[];questions:{id:string;answered:number;choices:{value:string;count:number}[]}[]}
interface Row{id:string;language:Language;email:string|null;created_at:number;answers:Record<string,{value:string|string[];other?:string}>}
const other='Другое';
const display=(q:typeof QUESTIONS[number],a?:Row['answers'][string])=>!a?'—':(Array.isArray(a.value)?a.value:[a.value]).map(v=>v==='other'?`${other}: ${a.other||''}`:q.options?.find(o=>o.id===v)?.label.ru??v).join('; ');
const csvCell=(v:unknown)=>{let s=String(v??'');if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
export function SurveyPage(){
 const [language,setLanguage]=useState('');const [page,setPage]=useState(1);const [tab,setTab]=useState('summary');const [exporting,setExporting]=useState(false);const [exportError,setExportError]=useState('');
 const suffix=language?`?language=${language}`:'';
 const summary=useLoad<Summary>(signal=>api('GET',`/survey/summary${suffix}`,undefined,signal),[language]);
 const rows=useLoad<{items:Row[]}>(signal=>api('GET',`/survey/responses?page=${page}${language?`&language=${language}`:''}${tab==='contacts'?'&contacts=1':''}`,undefined,signal),[page,language,tab]);
 const reload=()=>{summary.reload();rows.reload();};
 const exportCSV=async()=>{
  setExporting(true);setExportError('');try{
   const all:Row[]=[];let p=1;
   while(true){const result=await api<{items:Row[]}>('GET',`/survey/responses?page=${p}${language?`&language=${language}`:''}`);all.push(...result.items);if(result.items.length<50)break;p++;}
   const selected=tab==='contacts'?all.filter(r=>r.email):all;
   const grid=[['ID','Дата','Язык','Email',...QUESTIONS.map(q=>q.label.ru)],...selected.map(r=>[r.id,new Date(r.created_at).toISOString(),r.language,r.email,...QUESTIONS.map(q=>display(q,r.answers[q.id]))])];
   const blob=new Blob(['\uFEFF'+grid.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
   const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=`ugc-survey-${new Date().toISOString().slice(0,10)}.csv`;a.click();URL.revokeObjectURL(url);
  }catch(e){setExportError(errorText(e));}finally{setExporting(false);}
 };
 return <><PageHeader title="Опрос" subtitle="Исследование рынка UGC · EN / УКР / РУ" actions={<><Button variant="ghost" onClick={reload}>Обновить</Button><Button onClick={exportCSV} loading={exporting} disabled={exporting}>{exporting?'Экспорт…':'Скачать CSV'}</Button></>}/>
 <div className="content survey-admin"><div className="survey-admin-controls"><div className="survey-admin-tabs" role="group" aria-label="Раздел статистики">{[['summary','Статистика'],['responses','Ответы'],['contacts','Почта']].map(([key,label])=><button key={key} aria-pressed={tab===key} onClick={()=>{setTab(key);setPage(1);}}>{label}</button>)}</div><label>Язык <select value={language} onChange={e=>{setLanguage(e.target.value);setPage(1);}}><option value="">Все языки</option><option value="en">English</option><option value="uk">Українська</option><option value="ru">Русский</option></select></label><a href="https://kolaba.app/review" target="_blank" rel="noreferrer">Открыть опрос</a></div>
 <p className="survey-admin-note">Завершённые отправки, а не посещения. Email оставлен добровольно и связан с ответами. Для вопросов с несколькими вариантами сумма процентов может превышать 100%.</p>
 {exportError&&<p role="alert" className="form-error">{exportError}</p>}
 {summary.error?<ErrorState error={summary.error} retry={summary.reload}/>:!summary.data?<Loading/>:<>
 <div className="kpis kpis--3"><KPI label="Прошли опрос" icon={usersIcon} value={fmtNum(summary.data.totals.total)} note="Успешно сохранённые анкеты"/><KPI label="Оставили email" icon={mailIcon} value={fmtNum(summary.data.totals.contacts)} note="Добровольные контакты"/><KPI label="Вопросов" icon={usersIcon} value="18" note="15 обязательных · 3 необязательных"/></div>
 <div className="survey-admin-languages">{summary.data.languages.map(l=><span key={l.language}>{l.language.toUpperCase()} <b>{fmtNum(l.count)}</b></span>)}</div>
 {tab==='summary'?<div className="survey-admin-charts">{QUESTIONS.map((q,i)=>{
 const s=summary.data!.questions.find(x=>x.id===q.id);const n=s?.answered??0;
 return <section className="panel" key={q.id}><div className="panel__head"><div><h2>{i+1}. {q.label.ru}</h2><p>{n} ответов · {summary.data!.totals.total-n} пропусков</p></div></div><div className="survey-chart-body">{q.options?[...q.options,...(q.other?[{id:'other',label:{ru:other}}]:[])].map(o=>{const amount=s?.choices.find(c=>c.value===o.id)?.count??0;const percent=n?Math.round(amount/n*1000)/10:0;return <div className="survey-chart-row" key={o.id}><div><span>{o.label.ru}</span><b>{amount} <small>{percent}%</small></b></div><div className="survey-chart-track"><span style={{width:`${percent}%`}}/></div></div>}):<p className="survey-admin-note">{n?'Текстовые ответы доступны во вкладке «Ответы» и в CSV.':'Ответов пока нет.'}</p>}</div></section>;
 })}</div>:<section className="panel"><div className="panel__head"><div><h2>{tab==='contacts'?'Добровольные контакты':'Индивидуальные ответы'}</h2><p>{tab==='contacts'?'До 50 контактов на странице. CSV выгружает все контакты.':'До 50 анкет на странице. CSV выгружает все ответы.'}</p></div></div>
 {rows.error?<ErrorState error={rows.error} retry={rows.reload}/>:!rows.data?<Loading/>:<div className="survey-response-list">{rows.data.items.filter(r=>tab!=='contacts'||r.email).map(r=><details key={r.id} className="survey-response"><summary><span>{fmtDateTime(r.created_at)} · {r.language.toUpperCase()}</span><strong>{r.email||'Без email'}</strong></summary><dl>{QUESTIONS.map(q=><div key={q.id}><dt>{q.label.ru}</dt><dd>{display(q,r.answers[q.id])}</dd></div>)}</dl></details>)}{!rows.data.items.filter(r=>tab!=='contacts'||r.email).length&&<p className="state">На этой странице записей нет.</p>}</div>}
 <div className="survey-admin-pagination"><Button variant="ghost" disabled={page===1||rows.loading} onClick={()=>setPage(p=>p-1)}>Назад</Button><span>Страница {page}</span><Button variant="ghost" disabled={rows.loading||page*50>=(tab==='contacts'?summary.data.totals.contacts:summary.data.totals.total)} onClick={()=>setPage(p=>p+1)}>Далее</Button></div></section>}
 </>}
 </div></>;
}
