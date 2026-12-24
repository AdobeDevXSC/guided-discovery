/* The live questions of the AEM Sites page: shows the question bank's published wording, order and new questions.
 * The assessment-page action (and the download) fill LIVE when they serve the page. Without it, e.g. on
 * landing.adobe.com or the static file, nothing below runs and the page keeps its built-in questions.
 *
 * - Questions and options are matched by KEY. BASELINE is what the page was built with: only what differs
 *   from it is changed, so an unedited bank gives exactly today's page.
 * - The page keeps answers, sliders and signals by its own option texts. Those stay; only the text shown changes.
 *   A new option's value is its key. A new question has the id live_<section>_<question>.
 * - Questions keep their numbers (2.1 belongs to section 2), so a section keeps its number when it moves. New
 *   sections are numbered 10, 11, ... Section 0 is the Discovery step and always comes first.
 * - Each change is made on its own (attempt): one that fails is logged and the others still happen.
 * - LIVE.preview shows a draft: a banner, and no API call is ever made. */
{
const LIVE=/*live-questions-data*/null/*end-live-questions-data*/;
const BASELINE=/*live-questions-baseline*/null/*end-live-questions-baseline*/;

/*live-questions-shared*/

function applyLiveQuestions(){
 const ID=/^[a-z0-9][a-z0-9-]{0,63}$/;
 const path=(section,question)=>section+'.'+question;
 const BUILT_IN=SECTIONS.length;
 const baseSections=new Map(BASELINE.sections.map(s=>[s.section,s]));
 const liveSections=new Map(LIVE.sections.filter(s=>ID.test(s.section)).map(s=>[s.section,{...s,questions:s.questions.filter(q=>ID.test(q.question))}]));
 const indexed=sections=>{const m=new Map();for(const s of sections.values())for(const q of s.questions)m.set(path(s.section,q.question),q);return m;};
 const baseQ=indexed(baseSections),liveQ=indexed(liveSections);
 // an answer to a question the bank doesn't have can't be saved, so it isn't asked either
 const retired=new Set(LIVE.retired||[]);
 for(const at of baseQ.keys())if(!liveQ.has(at))retired.add(at);
 const isMulti=display=>/-multi$/.test(display);

 const labels=new Map();     // question id -> Map(value the page stores -> text shown), only where they differ
 const looks=new Map();      // question id -> what questionHTML adds: {help, required, noFlag, text}
 const valueKeys=new Map();  // question key -> Map(norm(page option text) -> option key)
 const stops=new Map();      // slider id -> how many of its original stops are left
 const shownLabel=(qid,value)=>labels.has(qid)&&labels.get(qid).has(value)?labels.get(qid).get(value):value;

 /* ---- questions the page has ---- */
 const canFlag=(n,key)=>{const q=liveQ.get(path(API_SECTIONS[n],'flags-'+n));return Boolean(q&&q.options.some(o=>o.key===key));};
 function options(q,at,live,base){
  const pageText=new Map(q.options.map(text=>[(base.options.find(o=>norm(o.label)===norm(text))||{}).key,text]));
  valueKeys.set(apiQuestion(q),new Map([...pageText].map(([key,text])=>[norm(text),key])));
  const liveKeys=live.options.map(o=>o.key);
  const kept=(q.type==='slider'?[...pageText.keys()]:liveKeys).filter(key=>pageText.has(key)&&liveKeys.includes(key));
  const added=liveKeys.filter(key=>!pageText.has(key));
  const shown=new Map();
  for(const o of live.options){
   const before=base.options.find(b=>b.key===o.key);
   if(!pageText.has(o.key))shown.set(o.key,o.label);
   else if(before.label!==o.label)shown.set(pageText.get(o.key),o.label);
  }
  if(shown.size)labels.set(q.qid,shown);
  // a slider's points have a fixed order; an added answer is a button under it, like "Not sure yet"
  q.options=q.type==='slider'?[...kept,...added].map(key=>pageText.get(key)||key):liveKeys.map(key=>pageText.get(key)||key);
  if(q.type==='slider'){if(kept.length>1)stops.set(q.qid,kept.length);else q.type='single';}
  if(q.type==='yesno'&&!(q.options.includes('Yes')&&q.options.includes('No')))q.type='single';
  if(isMulti(live.display)!==isMulti(base.display))q.type=isMulti(live.display)?'multi':'single';
 }
 function existing(q,n){
  const key=apiQuestion(q),at=path(API_SECTIONS[n],key),live=liveQ.get(at),base=baseQ.get(at);
  if(!live||!base)return;
  if(live.text!==base.text)q.q=live.text;
  const look={required:live.required,noFlag:!canFlag(n,key)};
  const newHelp=(live.help||'')!==(base.help||'');
  if(q.type==='text'){if(newHelp)q.optText={label:live.help||'Your answer',placeholder:''};}
  else{
   if(newHelp)look.help=live.help;
   options(q,at,live,base);
   const name=at+'-name';
   if(q.optText&&retired.has(name))delete q.optText;
   else if(q.optText&&liveQ.has(name)){
    const a=liveQ.get(name),b=baseQ.get(name);
    q.optText={label:a.text!==b.text?a.text:q.optText.label,placeholder:(a.help||'')!==(b.help||'')?a.help:q.optText.placeholder};
   }
  }
  looks.set(q.qid,look);
 }
 SECTIONS.forEach((s,n)=>{
  s.qs=s.qs.filter(q=>!retired.has(path(API_SECTIONS[n],apiQuestion(q))));
  for(const q of s.qs)attempt('question '+q.id,()=>existing(q,n));
 });

 /* ---- questions the page doesn't have ---- */
 function added(section,live,n){
  const qid='live_'+section+'_'+live.question;
  const text=live.display==='text';
  if(!text&&!live.options.length)return null;
  looks.set(qid,{required:live.required,noFlag:n>=BUILT_IN||!canFlag(n,live.question),help:live.help,text});
  labels.set(qid,new Map(live.options.map(o=>[o.key,o.label])));
  return {qid,id:'',tag:'All',type:text?'text':isMulti(live.display)?'multi':'single',q:live.text,
   options:live.options.map(o=>o.key),live:{section,question:live.question},...(text?{optText:{label:'Your answer',placeholder:''}}:{})};
 }
 const newQuestions=(section,n)=>(liveSections.get(section)||{questions:[]}).questions
  .filter(q=>!baseQ.has(path(section,q.question)))
  .map(q=>attempt('question '+path(section,q.question),()=>added(section,q,n))).filter(Boolean);
 const keyOf=q=>q.live?q.live.question:apiQuestion(q);
 SECTIONS.forEach((s,n)=>attempt('section '+n,()=>{
  const section=API_SECTIONS[n],live=liveSections.get(section);
  if(!live)return;
  s.qs.push(...newQuestions(section,n));
  const order=live.questions.map(q=>q.question);
  s.qs.sort((a,b)=>order.indexOf(keyOf(a))-order.indexOf(keyOf(b)));
  const base=baseSections.get(section);
  if(base&&live.title&&base.title!==live.title)s.title=live.title;
 }));

 /* ---- new sections: a page like the others, after the last one the page has ---- */
 for(const live of liveSections.values()){
  if(API_SECTIONS.includes(live.section))continue;
  attempt('section '+live.section,()=>{
   const n=SECTIONS.length,qs=newQuestions(live.section,n);
   if(!qs.length)return;
   const page=el('div','page'),inner=el('div','page-inner');
   page.id='page-s'+n;inner.id='s'+n+'-inner';page.append(inner);
   document.getElementById('page-s'+(n-1)).after(page);
   SECTIONS.push({n,title:live.title||live.section,why:'',qs});
   API_SECTIONS[n]=live.section;PAGE_SECTIONS.push('s'+n);
   TALKING['s'+n]={talk:['No facilitator notes for this section yet.'],deep:qs.map(q=>q.q)};
  });
 }

 /* ---- the order of the sections; one with nothing left to ask is left out, the Discovery step too ---- */
 const pageOrder=HUB.join();
 const hub=[...liveSections.keys()].map(section=>API_SECTIONS.indexOf(section)).filter(n=>n>0&&SECTIONS[n].qs.some(q=>!q.version));
 HUB.splice(0,HUB.length,...hub);
 const custom=HUB.join()!==pageOrder||!sectionQuestions(0).length;
 const isAdded=id=>/^s\d\d+$/.test(id||'');
 const goTo=id=>window.showPage(id);
 // the session focus question is asked in the Discovery step too, and depends on the version chosen
 wrap('hasDiscovery',base=>base()&&discoveryQuestions().length>0);
 wrap('workflowPages',base=>base().filter(id=>id!=='discovery'||window.hasDiscovery()));
 const steps=()=>window.workflowPages();
 if(custom){
  // a section keeps its number; its place is added where that differs
  COPY.sectionEyebrow=n=>{const place=n===0?0:HUB.indexOf(n)+1;return 'Section '+n+(place===n?' of '+HUB.length:' ('+place+' of '+HUB.length+')');};
  const count=(sectionQuestions(0).length?1:0)+HUB.length;
  if(count!==BUILT_IN){
   const counted=v=>typeof v==='string'?v.replace(/\b(ten|10)(?= (short )?sections\b)/gi,count):Array.isArray(v)?v.map(counted):v;
   COPY.gate.lede=counted(COPY.gate.lede);
   document.getElementById('gate-lede').textContent=COPY.gate.lede;
   COPY.welcome.lede=counted(COPY.welcome.lede);
   COPY.welcome.stats=COPY.welcome.stats.map(([n,text])=>[/^short sections\b/.test(text)?String(count):n,text]);
   COPY.overview.cards=counted(COPY.overview.cards);
   for(const notes of Object.values(TALKING))for(const key of Object.keys(notes))notes[key]=counted(notes[key]);
  }
 }

 /* ---- what is shown for a question ---- */
 function dressed(html,q){
  const look=looks.get(q.qid)||{};
  if(!look.help&&!look.required&&!look.noFlag&&!look.text&&!labels.has(q.qid))return html;
  const holder=document.createElement('template');
  holder.innerHTML=html;
  const root=holder.content;
  for(const button of root.querySelectorAll('button[data-val]')){
   const value=button.dataset.val,text=shownLabel(q.qid,value);
   if(text!==value)button.lastChild.textContent=text;
  }
  if(q.type==='slider'){
   const texts=q.options.map(value=>shownLabel(q.qid,value));
   root.querySelectorAll('.cslider-labels-inner > span').forEach((span,i)=>{span.textContent=texts[i];});
   const caption=root.querySelector('.cslider-caption');
   if(caption&&caption.textContent)caption.textContent=shownLabel(q.qid,caption.textContent);
  }
  const prompt=root.querySelector('.prompt-q');
  if(look.required){const mark=el('span','live-required',' (required)');mark.style.fontWeight='400';prompt.append(mark);}
  if(look.help){const help=el('div','live-help',look.help);help.style.cssText=HELP_STYLE;prompt.after(help);}
  if(look.noFlag)root.querySelector('.q-flag').remove();
  if(look.text){
   const input=root.querySelector('.q-text .input'),area=el('textarea','input',TEXT[q.qid]||'');
   area.setAttribute('maxlength','500');area.setAttribute('rows','3');
   area.setAttribute('oninput',input.getAttribute('oninput'));
   input.replaceWith(area);
  }
  return holder.innerHTML;
 }
 wrap('questionHTML',(base,q,...rest)=>{const html=base(q,...rest);return attempt('question '+q.qid,()=>dressed(html,q))||html;});
 wrap('discPromptById',(base,qid)=>{
  const p=base(qid);
  if(p&&stops.has(qid)){p.sliderStops=stops.get(qid);p.sliderCaptions=p.options.slice(0,p.sliderStops).map(value=>shownLabel(qid,value));}
  return p;
 });
 // summaries, copies and downloads show the texts people saw
 const withShown=(qids,fn)=>{
  const kept=new Map();
  for(const qid of qids)if(ANS[qid]&&labels.has(qid)){kept.set(qid,ANS[qid]);ANS[qid]=asShown(ANS[qid],[...ANS[qid]].map(value=>shownLabel(qid,value)));}
  try{return fn();}finally{for(const [qid,answers] of kept)ANS[qid]=answers;}
 };
 wrap('answerText',(base,q)=>withShown([q.qid],()=>base(q)));
 const hasNew=SECTIONS.some(s=>s.qs.some(q=>q.live));
 wrap('answersPayload',base=>{
  const out=withShown(Object.keys(ANS),()=>base());
  if(custom)out.sections=[0,...HUB].map(n=>out.sections[n]).filter(s=>s.answers.length);
  if(hasNew)for(const s of out.sections)s.answers=s.answers.map(({id,...answer})=>id?{id,...answer}:answer);
  return out;
 });
 wrap('answersAsText',base=>{
  if(!custom&&!hasNew)return base();
  const vq=versionQuestion(),lines=(q,id)=>(id?id+' ':'')+q.q+'\n  '+(answerText(q)||COPY.summary.noAnswer);
  return [...(vq?['Discovery\n'+lines(vq)]:[]),...[0,...HUB].filter(n=>sectionQuestions(n).length)
   .map(n=>n+'. '+SECTIONS[n].title+'\n'+sectionQuestions(n).map(q=>lines(q,q.id)+(FLAGS.has(q.qid)?' ['+COPY.flag+']':'')).join('\n'))].join('\n\n');
 });
 wrap('detectSignals',base=>base().map(s=>({...s,matched:s.matched.map(ref=>{
  const at=ref.indexOf(' '),qid=ref.slice(0,at),text=ref.slice(at+1).toLowerCase();
  const value=[...(labels.get(qid)||new Map()).keys()].find(v=>v.toLowerCase()===text);
  return value===undefined?ref:qid+' '+shownLabel(qid,value);
 })})));
 wrap('openSwipeMode',(base,title,items,opts)=>{
  if(opts&&opts.flowKey==='yesno')opts={...opts,getStatusLabel:it=>ANS[it.id]?esc([...ANS[it.id]].map(value=>shownLabel(it.id,value)).join(', ')):''};
  return base(title,items,opts);
 });

 /* ---- sections with two digits, and moving between sections in the bank's order ---- */
 wrap('showPage',(base,id)=>{
  if((id==='discovery'||id==='s0')&&!window.hasDiscovery())id='hub';
  if(isAdded(id))renderSection(+id.slice(1));
  return base(id);
 });
 wrap('answersChanged',base=>{base();if(isAdded(window.CURRENT_PAGE_ID))renderSection(+window.CURRENT_PAGE_ID.slice(1));});
 wrap('maybeAutoOpenModal',(base,id)=>{if(isAdded(id)){if(!GUIDED_MODAL)openGuidedSection(id);}else base(id);});
 wrap('notesKeyForPage',(base,id)=>isAdded(id)?id:base(id));
 wrap('renderGlobalStepper',(base,id)=>{
  if(!isAdded(id))return base(id);
  base('s1');
  const meta=document.getElementById('global-stepper-meta');
  if(meta)meta.textContent=COPY.sectionEyebrow(+id.slice(1));
 });
 wrap('renderSection',(base,n)=>{
  base(n);
  if(!custom)return;
  attempt('the buttons of section '+n,()=>{
   const host=document.getElementById(n===0?'discovery-inner':'s'+n+'-inner'),bar=host.querySelector('.section-complete');
   const order=steps(),i=order.indexOf(n===0?'discovery':'s'+n),next=order[i+1];
   const back=bar.querySelector('button[onclick^="showPage(\'s"]');
   if(back&&i>0)back.setAttribute('onclick',"showPage('"+order[i-1]+"')");
   bar.querySelector('button[onclick*="\'next\'"]').textContent=next?COPY.navNext(+next.slice(1)):COPY.navSummary;
   if(!SECTIONS[n].why)host.querySelector('.gd-lede').remove();
  });
 });
 function finish(pageId,mode){
  COMPLETED.add(pageId);
  if(pageId==='discovery')COMPLETED.add('s0');
  const order=steps(),next=order[order.indexOf(pageId)+1];
  if(mode==='next'){if(next)goTo(next);else beginFinalization();return;}
  const n=+pageId.slice(1);
  if(pageId!=='discovery')showToast(n+'. '+SECTIONS[n].title+' connected - '+hubDoneCount()+' of '+HUB.length);
  goTo('hub');
 }
 wrap('markComplete',(base,pageId,mode)=>{
  const asked=(pageId==='discovery'?discoveryQuestions():sectionQuestions(+pageId.slice(1))).filter(audienceMatch);
  const open=asked.find(q=>(looks.get(q.qid)||{}).required&&!isAnswered(q));
  if(open){
   showToast('Please answer before continuing: "'+open.q+'"');
   const card=document.querySelector('.page.active #q-'+open.qid.replace('.','-'));
   if(card)card.scrollIntoView({block:'center'});
   return;
  }
  if(!custom)return base(pageId,mode);
  if(!state.responseId)return finish(pageId,mode);
  whileSaving('Saving your answers…',async()=>{
   const was=COMPLETED.has(pageId);
   if(PAGE_SECTIONS.includes(pageId))COMPLETED.add(pageId);
   try{await save();}catch(err){if(!was)COMPLETED.delete(pageId);throw err;}
   finish(pageId,mode);
  });
 });
 wrap('renderSummary',base=>{
  base();
  attempt('the summary',()=>{
   const summary=document.getElementById('print-summary');
   const blocks=[...summary.children].filter(node=>node.classList.contains('sum-block')).slice(-SECTIONS.length);
   if(custom)for(const n of [0,...HUB])summary.append(blocks[n]);
   for(const block of blocks)if(!block.querySelector('.sum-row'))block.remove();
   // the answer to a new text question can be long
   if(SECTIONS.some(s=>s.qs.some(q=>q.live&&q.type==='text')))for(const value of summary.querySelectorAll('.sum-row-value'))value.style.overflowWrap='anywhere';
  });
 });

 /* ---- saving: the page's own answers go through its own code, by the option texts it was built with ---- */
 const pageKeyFor=keyFor;
 keyFor=(q,value)=>{
  const known=valueKeys.get(q.question),has=key=>(q.options||[]).some(o=>o.key===key);
  if(!known)return pageKeyFor(q,value);
  if(has(value))return value;
  // the page's own "Not sure yet" button is no option, whatever the options are called now
  const key=known.get(norm(value));
  return key&&has(key)?key:null;
 };
 const pageCollect=collect;
 collect=()=>{
  const all=SECTIONS.map(s=>s.qs),extra=SECTIONS.splice(BUILT_IN);
  let result;
  SECTIONS.forEach(s=>{s.qs=s.qs.filter(q=>!q.live);});
  try{result=pageCollect();}
  finally{SECTIONS.push(...extra);SECTIONS.forEach((s,n)=>{s.qs=all[n];});}
  const answers=result.answers.filter(a=>!retired.has(path(a.section,a.question)));
  const problems=result.problems.filter(p=>!retired.has(p.split(':')[0]));
  SECTIONS.forEach((s,n)=>{
   for(const q of s.qs.filter(x=>x.live)){
    const {section,question}=q.live,at=path(section,question),known=questionOf(section,question);
    if(!known){problems.push(at+': not in the published questions');continue;}
    const value=[];
    if(q.type==='text'){const text=String(TEXT[q.qid]||'').trim().slice(0,500);if(text)value.push(text);}
    else for(const v of ANS[q.qid]||[]){
     if((known.options||[]).some(o=>o.key===v))value.push(v);
     else problems.push(at+': no option for "'+v+'"');
    }
    answers.push({section,question,value});
    if(FLAGS.has(q.qid)){const flags=answers.find(a=>a.section===section&&a.question==='flags-'+n);if(flags)flags.value.push(question);}
   }
  });
  return {answers,problems};
 };
 keepSaving();

 breakLongWords(BASELINE.sections,LIVE.sections);
 attempt('the start page',()=>{renderOverview();window.answersChanged();});
}

if(LIVE&&LIVE.preview)draftPreview();
if(LIVE&&BASELINE){
 try{applyLiveQuestions();}
 catch(err){console.error('The live questions could not be shown',err);}
}
}
