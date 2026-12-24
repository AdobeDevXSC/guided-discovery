/* The live questions on the facilitator page with attendees. scripts/build-pages.js puts these parts into the code of
 * live-questions.snippet.js ("before" a line, or "instead" of a text), so both kinds of page share the rest.
 * This page rebuilds its questions and options for each business type, industry and stage: what the question bank
 * changes is applied again after every rebuild, and what it doesn't change keeps the page's own variants. */
//@@ before:  const banner=el('div','','Draft: these questions
 /* >>> facilitator only: no saving in a draft (not on the self-guided page) */
 saveAttendees=()=>Promise.resolve();
 /* <<< facilitator only */
//@@ before:  const ITEMS={'discovery.focus':DISCOVERY_BUCKETS
 // the page tailors everything to the business type, so it stays required; the team is asked on the contact form, before the sections
 const SEGMENT='discovery.business-segment';
 for(const m of [baseQ,liveQ]){const q=m.get(SEGMENT),t=m.get('discovery.participant-team');if(q)q.required=true;if(t)t.required=false;}
 const FEEDBACK=[...START_PROMPTS.filter(p=>p!==CJA_ESTATE_PROMPT).map(p=>['discovery',p.id,p]),['discovery','cja-estate',CJA_ESTATE_PROMPT],['discovery','metrics-suggested',METRICS_PROMPT],
  ...ECOSYSTEM_PROMPTS.filter(p=>p!==CJA_SOURCE_PROMPT).map(p=>['identity',p.id,p]),['identity','cja-source-count',CJA_SOURCE_PROMPT],...BUDGET_PROMPTS.map(p=>['roles',p.id,p])];
 const STAGE_KEYS=new Set(CJA_STAGE_ANSWERS.map(a=>path(a.section,a.id))); // asked by the page itself: never new questions
 const retiredPrompts=new Set(FEEDBACK.filter(([s,q])=>isRetired(s,q)).map(x=>x[2]));
 if(isRetired('governance','gov-regulation-notes'))retiredPrompts.add(REGULATION_PROMPT);
 const pageFocus=[...DISCOVERY_BUCKETS];
 // `ids` with the new ones after the option they follow in the bank; the bank's order only where it was changed
 const placed=(ids,fresh,liveKeys,reordered,at)=>{
  const all=[...ids,...fresh];
  if(reordered)return mergeOrder(all,liveKeys.map(at).filter(v=>v!==undefined&&all.includes(v)));
  const out=[...ids];
  for(const id of fresh){let p=-1;for(let i=liveKeys.findIndex(k=>at(k)===id)-1;i>=0&&p<0;i--)p=out.indexOf(at(liveKeys[i]));out.splice(p<0?out.length:p+1,0,id);}
  return out;
 };
//@@ before:  const hasStage=
 const itemChanges=[];let nextItem=1000;
 for(const [k,list] of Object.entries(ITEMS))if(list!==CJA_CAPABILITIES)attempt(k,()=>{
  const live=liveQ.get(k),base=baseQ.get(k);if(!live||!base)return;
  const known=new Map(base.options.map(o=>[o.key,o.label])),liveKeys=live.options.map(o=>o.key);
  const c={k,list,liveKeys,relabel:new Map(live.options.filter(o=>known.has(o.key)&&known.get(o.key)!==o.label).map(o=>[o.key,esc(o.label)])),
   gone:new Set([...known.keys()].filter(x=>!liveKeys.includes(x))),fresh:liveKeys.filter(x=>ID.test(x)&&!known.has(x)),reordered:!sameOrder([...known.keys()],liveKeys)};
  for(const it of list)if(c.fresh.includes(it.id)&&it._i===undefined)Object.assign(it,{_i:nextItem++,_name:it.name,_desc:'',_example:''});
  itemChanges.push(c);
 });
 const addedFocus=DISCOVERY_BUCKETS.filter(b=>!pageFocus.includes(b));
 for(const s of IDENTITY_STAGES)if(!btIdentityBase.some(x=>x.id===s.id))btIdentityBase.push({...s});
 const reapplyItems=()=>{
  const named=new Set();
  for(const {k,list,liveKeys,relabel,gone,fresh,reordered} of itemChanges)attempt(k,()=>{
   for(const it of list)if(relabel.has(it.id)&&!named.has(it)){it.name=relabel.get(it.id);if(list===IDENTITY_STAGES)named.add(it);}
   if(list===IDENTITY_STAGES||(!gone.size&&!fresh.length&&!reordered))return;
   const byId=new Map(list.filter(it=>!gone.has(it.id)).map(it=>[it.id,it])),ids=[...byId.keys()].filter(id=>!fresh.includes(id));
   replaceAll(list,placed(ids,fresh.filter(id=>byId.has(id)),liveKeys,reordered,x=>x).map(id=>byId.get(id)));
   if(list===DISCOVERY_NEEDS)list.forEach((n,i)=>{n._ci=i;});
   if(list===ROLES)list.forEach(r=>{if(fresh.includes(r.id))r._overCap=false;});
  });
 };
//@@ before:  for(const [section,question,p] of pagePrompts)attempt(path(section,question),()=>{
 const changes=new Map(); // prompt -> what the bank changes
 const adjust=(c,opts)=>{
  if(!c.gone.size&&!c.fresh.size&&!c.reordered)return opts;
  const kept=opts.filter(v=>!c.fresh.has(v)&&!c.gone.has(c.keyOf(v))),same=key=>kept.find(v=>norm(v)===norm(c.fresh.get(key)));
  const fresh=[...c.fresh.keys()].filter(key=>same(key)===undefined); // a variant of the page may have it already
  if(c.p.slider)return [...kept,...fresh];
  return placed(kept,fresh,c.liveKeys,c.reordered,key=>c.fresh.has(key)?(fresh.includes(key)?key:same(key)):kept.find(v=>c.keyOf(v)===key));
 };
 const shownValue=(c,v)=>{if(c.fresh.has(v))return c.fresh.get(v);const key=c.keyOf(v);return key!==null&&c.relabel.has(key)?c.relabel.get(key):null;};
 for(const [section,question,p] of [...pagePrompts,...FEEDBACK])attempt(path(section,question),()=>{
  const k=path(section,question),live=liveQ.get(k),base=baseQ.get(k);if(!live||!base)return;
  const known=new Map(base.options.map(o=>[o.key,o.label])),liveKeys=live.options.map(o=>o.key),names=ITEMS[k]&&originalName.get(ITEMS[k]);
  const keyOf=v=>{if(names)for(const [id,n] of names)if(n===v)return id;const o=base.options.find(x=>x.key===v||norm(x.key)===norm(v)||norm(x.label)===norm(v));return o?o.key:null;};
  const gone=new Set([...known.keys()].filter(x=>!liveKeys.includes(x))),own=Object.getOwnPropertyDescriptor(p,'options')||{},stops=p.slider?p.sliderStops:0;
  if(p.slider&&!p._baseOptions)p._baseOptions=[...p.options];
  const c={p,k,text:newText(k),help:newHelp(k),keyOf,gone,getter:!!own.get,stops,liveKeys,
   fresh:new Map(live.options.filter(o=>ID.test(o.key)&&!known.has(o.key)).map(o=>[o.key,o.label])),
   relabel:new Map(live.options.filter(o=>known.has(o.key)&&known.get(o.key)!==o.label).map(o=>[o.key,o.label])),
   reordered:!p.slider&&!sameOrder([...known.keys()],liveKeys),
   goneStops:stops?p.options.slice(0,stops).map((v,i)=>gone.has(keyOf(v))?i:-1).filter(i=>i>=0):[]};
  changes.set(p,c);
  if(own.get)Object.defineProperty(p,'options',{configurable:true,enumerable:true,get(){return adjust(c,own.get.call(p));}});
 });
 const setQ=(p,value)=>Object.defineProperty(p,'q',{configurable:true,enumerable:true,writable:true,value});
 const feedbackOrder=[['discovery',START_PROMPTS],['identity',ECOSYSTEM_PROMPTS],['roles',BUDGET_PROMPTS]].map(([s,list])=>{
  const order=(liveSections.get(s)||{questions:[]}).questions.map(q=>q.question),base=(baseSections.get(s)||{questions:[]}).questions.map(q=>q.question);
  return {list,order,changed:ids=>!sameOrder(base.filter(id=>ids.includes(id)),order.filter(id=>ids.includes(id)))};
 });
 const reapply=()=>{
  for(const c of changes.values())attempt(c.k,()=>{
   const p=c.p;
   if(c.text!==null){setQ(p,esc(c.text));if(p._base)p._base.q=esc(c.text);}
   if(c.help!==null)p.help=c.help;
   if(!c.getter)p.options=adjust(c,p.options);
   if(c.goneStops.length){p.sliderStops=c.stops-c.goneStops.length;if(p.sliderCaptions&&p.sliderCaptions.length>=c.stops)p.sliderCaptions=p.sliderCaptions.filter((x,i)=>!c.goneStops.includes(i));}
  });
  reapplyItems();
  for(const s of IDENTITY_STAGES)if(addedStages.has(s.id))s.enables='';
  for(const {list,order,changed} of feedbackOrder){
   if(list.some(p=>retiredPrompts.has(p)))replaceAll(list,list.filter(p=>!retiredPrompts.has(p)));
   const ids=list.map(p=>p.id);
   if(changed(ids)){const byId=new Map(list.map(p=>[p.id,p]));replaceAll(list,mergeOrder(ids,order.filter(id=>byId.has(id))).map(id=>byId.get(id)));}
  }
 };
 // the page restores its focus cards by position and its sliders from their first list: give it those back first
 let rebuilding=false; // it also looks up retired questions, and stops halfway without them
 wrap('discPromptById',(base,id)=>base(id)||(rebuilding&&[...retiredPrompts,...pagePrompts.map(x=>x[2])].find(p=>p.id===id))||null);
 wrap('applySegmentCopy',base=>{
  changes.forEach(c=>{if(c.goneStops.length)c.p.sliderStops=c.stops;});
  replaceAll(DISCOVERY_BUCKETS,[...pageFocus,...addedFocus]);
  rebuilding=true;try{base();}finally{rebuilding=false;}
  reapply();
 });
//@@ instead:   if(baseQ.has(path(s.section,q.question)))return;
   if(baseQ.has(path(s.section,q.question))||STAGE_KEYS.has(path(s.section,q.question)))return;
//@@ before:  wrap('renderPromptList',(base,hostId,prompts,fn)=>{
 // here a page prompt can have a text field under its answers, and the page prints help itself (not for sliders)
 const sharedDecorate=decoratePrompt;
 decoratePrompt=(box,p)=>{
  const mine=extraById.has(p.id),c=changes.get(p);
  if(mine&&p.text)return sharedDecorate(box,p);
  sharedDecorate(box,Object.create(p,{text:{value:null},help:{value:!mine&&p.slider&&c&&c.help?p.help:''}}));
 };
 const textHelp=new Map();
 wrap('promptTextFieldHTML',(base,p)=>{
  if(extraById.has(p.id))return '';
  const html=base(p),help=p.text&&textHelp.get(p.text.id);
  return help?html.replace('</label>',()=>'</label><div class="prompt-help">'+esc(help)+'</div>'):html;
 });
 wrap('optLabel',(base,p,o)=>{const c=p&&changes.get(p),t=!p?null:extraById.has(p.id)?shownLabel(p.id,o):c?shownValue(c,o):null;return t===null?base(p,o):t;});
//@@ before:  wrap('cSliderApply',(base,qid,idx,len,box,ratio)=>
 wrap('renderPromptList',(base,hostId,prompts,fn)=>base(hostId,prompts.filter(p=>!retiredPrompts.has(p)),fn));
//@@ before:  function addHelp(sel)
 PLACES['discovery.needs'][0]=()=>$$('#disc-needs-heading');
 PLACES['data-foundations.tracked'][0]=()=>$$('#df-step1-heading-text');
 // the page writes these two headings again on every change
 wrap('cjaApplyDiscoveryHeading',base=>{base();if(newText('discovery.needs')!==null)setText($$('#disc-needs-heading'),newText('discovery.needs'));});
 wrap('cjaApplyDfHeading',base=>{base();if(newText('data-foundations.tracked')!==null)setText($$('#df-step1-heading-text'),newText('data-foundations.tracked'));});
//@@ instead:  const shownAnswer=(id,v,name)=>{const t=extraById.has(id)&&extraById.get(id).text?v:shownLabel(id,v);return t===null?v:name==='buildResponsePayload'?t:esc(t);};
 // the page prints strategy answers as HTML and the other ones as text; in the summary its discovery answers get their text from optLabel
 const viaOptLabel=new Set(['business-segment',...[...DISCOVERY_PROMPTS_OPEN,...DISCOVERY_PROMPTS_POKE].map(p=>p.id)]),asHtml=new Set(STRATEGY_PROMPTS.map(p=>p.id));
 const shownAnswer=(id,v,name)=>{
  const payload=name==='buildResponsePayload',extra=extraById.get(id),c=changes.get(discPromptById(id));
  if(id==='business-segment'||(!payload&&viaOptLabel.has(id)))return v;
  if(name==='renderOnePager'&&id==='metrics-suggested'&&v==='Not sure yet')return null; // left out there, whatever it is called
  const t=extra?(extra.text?v:shownLabel(id,v)):c?shownValue(c,v):null;
  return t===null?v:asHtml.has(id)&&!payload?esc(t):t;
 };
 for(const name of ['cjaStage','cjaContext','personalizationContext','btSellerSignals','cjaSellerSignals','industrySellerFlags','cjaSummaryRow'])wrap(name,(base,...a)=>{
  if(!realAnswers)return base(...a);
  const shown=DISC.answers;DISC.answers=realAnswers;try{return base(...a);}finally{DISC.answers=shown;}
 });
//@@ before:  for(const k of retired)if(HIDE[k])attempt(
 HIDE['discovery.metrics-suggested']=()=>hide($$('#disc-metrics-section'));
 HIDE['discovery.participant-team']=()=>hide($$('#gate-team').closest('.gate-row'));
 HIDE['governance.gov-regulation-notes']=()=>hide($$('#gov-industry-extra'));
 if([...START_PROMPTS,CJA_ESTATE_PROMPT].every(p=>retiredPrompts.has(p)))hide($$('#disc-start-section'));
 if([...ECOSYSTEM_PROMPTS,CJA_SOURCE_PROMPT].every(p=>retiredPrompts.has(p)))hide($$('#id-ecosystem-section'));
 if(BUDGET_PROMPTS.every(p=>retiredPrompts.has(p)))hide($$('#roles-budget-section'));
 // the text fields under a question are questions of their own in the bank
 for(const p of new Set([...FEEDBACK.map(x=>x[2]),REGULATION_PROMPT]))if(p.text)attempt(p.text.id,()=>{
  const t=p.text,k=[...baseQ.keys()].find(x=>x.endsWith('.'+t.id));if(!k)return;
  if(retired.has(k)){delete p.text;return;}
  if(newText(k)!==null){
   if(baseQ.get(k).text===p.q)p.q=esc(newText(k));else t.label=newText(k);
   TEXT_FIELD_LABELS[t.id]=newText(k);
  }
  if(newHelp(k)!==null)textHelp.set(t.id,newHelp(k));
 });
 attempt('the team question',()=>{
  const k='discovery.participant-team';
  if(newText(k)!==null)$$('#gate-team').closest('.question-display').querySelector('p').textContent=newText(k)+' (optional)';
  if(newHelp(k)!==null)setText($$('#gate-team-help'),newHelp(k));
 });
 if(isRetired('governance','gov-regulation-notes'))wrap('buildResponsePayload',base=>{const {governanceRegulation,...out}=base();return out;});
 wrap('renderSummary',base=>{
  base();
  const drop=(title,label)=>{const b=summaryBlock(title);if(b)b.querySelectorAll('.sum-row').forEach(r=>{const l=r.querySelector('.sum-row-label');if(l&&l.textContent===label)r.remove();});};
  if(retired.has(SEGMENT))drop('Discovery','Business type');
  if(retired.has('discovery.metrics-suggested'))drop('Discovery','Metrics that matter');
  if(retired.has('discovery.metrics-custom'))drop('Discovery','Other metrics');
  if(!BUDGET_PROMPTS.length){const b=summaryBlock('Decision-making and funding');if(b)b.remove();}
 });
//@@ before:  const promptId=(s,q)=>baseQ.has(path(s,q))
 // questions only some people are asked, and text fields whose question is retired, never hold anyone up
 const inStage=id=>CJA_STAGE_ANSWERS.find(a=>a.id===id).stages.includes(cjaStage().stage);
 const picked=(id,v)=>!!DISC.answers[id]&&(v===undefined||DISC.answers[id].has(v));
 const text=(id,asked)=>[asked,()=>!!textAnswer(id)];
 const ASKED={ // [is it asked now, is it answered]
  'discovery.cja-estate':[()=>inStage('cja-estate'),()=>picked('cja-estate')],
  'identity.cja-source-count':[()=>inStage('cja-source-count'),()=>picked('cja-source-count')],
  'governance.gov-regulation-notes':text('gov-regulation-notes',()=>industryAsksRegulation()),
  'roles.budget-owner-name':text('budget-owner-name',()=>!isRetired('roles','budget-owner')&&picked('budget-owner','No, someone else holds the budget')),
  'discovery.metrics-custom':text('metrics-custom',()=>!isRetired('discovery','metrics-suggested')),
  'identity.tp-tools-other':text('tp-tools-other',()=>!isRetired('identity','tp-tools')),
  'identity.id-stitch-notes':text('id-stitch-notes',()=>!isRetired('identity','id-stitch-method'))
 };
 for(const [k,[asked,done]] of Object.entries(ASKED))ANSWERED[k]=()=>!asked()||done();
//@@ instead:  const requiredIn=s=>liveSections.get(s).questions.filter(q=>q.required);
 const requiredIn=s=>liveSections.get(s).questions.filter(q=>q.required&&(!ASKED[path(s,q.question)]||ASKED[path(s,q.question)][0]()));
//@@ instead: DISCOVERY_PROMPTS_OPEN.some(p=>p.id===id)?'starting':'deeper'
START_PROMPTS.some(p=>p.id===id)?'start':/^metrics-/.test(id)||DISCOVERY_PROMPTS_OPEN.some(p=>p.id===id)?'starting':'deeper'
//@@ instead:  if(!discoverySteps.every(s=>s[1]())){
 const starting=()=>[...getOrderedOpenPrompts(),METRICS_PROMPT].filter(p=>!retiredPrompts.has(p));
 discoverySteps[discoverySteps.findIndex(s=>s[0]==='starting')]=['starting',()=>starting().length>0,next=>openFocusMode('A few starting questions',starting(),'renderDiscovery',null,next,{flowKey:'discovery'})];
 discoverySteps.unshift(['start',()=>START_PROMPTS.some(p=>!retiredPrompts.has(p)),next=>openFocusMode("Where you're starting from",START_PROMPTS,'renderDiscovery',null,()=>{
  if(!retired.has(SEGMENT)&&!currentSegment())guidedModalSetError('Choose your business type to continue. It tailors the questions that follow.');else next();
 },{flowKey:'discovery'})]);
 // the page's own steps would wait for a business type that isn't asked
 if(retired.has(SEGMENT)||!discoverySteps.every(s=>s[1]())){
//@@ before:  for(const name of ['openFocusMode','openSwipeMode'])wrap(name,(base,title
 if(newText('discovery.needs')!==null)modalTitles.set('What is driving the next phase?',newText('discovery.needs'));
 wrap('openDiscoveryFlowAt',(base,step)=>base(step||(!retired.has(SEGMENT)&&!currentSegment()?'start':'focus')));
//@@ before:  for(const draw of [renderOverview,renderDiscovery
 wrap('openFocusMode',(base,title,list,...rest)=>base(title,list.filter(p=>!retiredPrompts.has(p)),...rest));
 for(const s of changedTitles)if(s!=='discovery')NAV_STEP_LABELS[s]=newTitle(s);
 for(const s of newSections){
  NAV_STEP_LABELS[pageOf(s)]=titleOf(s);
  const old=$$('.sidebar-grp .nav-link[data-page="'+pageOf(s)+'"]'),link=old.cloneNode(true);
  link.addEventListener('click',()=>navTo(pageOf(s)));old.replaceWith(link); // locked like the page's own steps
 }
 const drawRequired=()=>{for(const s of baseSections.keys())attempt('the required list of '+s,()=>{
  const live=liveSections.get(s),notes=document.querySelectorAll('.req-note[data-req-page="'+s+'"]');if(!live||!notes.length)return;
  if(!baseSections.get(s).questions.some(q=>q.required&&isRetired(s,q.question))&&!live.questions.some(q=>{const b=baseQ.get(path(s,q.question));return b?b.required!==q.required:q.required;}))return;
  const needed=requiredIn(s);
  notes.forEach(n=>{
   n.style.display=needed.length?'':'none';
   const ul=n.querySelector('ul');if(ul)ul.replaceChildren(...needed.map(q=>el('li','',short(q.text,90))));
   hide(n.querySelector('.req-note-extra'));
  });
 });};
 drawRequired();
 // answers change who is asked what
 wrap('updateRequirementNotes',base=>{base();drawHints();drawRequired();});

 // the page puts role names into this label as HTML twice: give it the text itself
 const roleNames=new Map(((liveQ.get('roles.owners')||{}).options||[]).filter(o=>!((baseQ.get('roles.owners')||{}).options||[]).some(b=>b.key===o.key&&b.label===o.label)).map(o=>[o.key,o.label]));
 for(const [name,host] of [['renderRoles','#roles-grid'],['renderRoleFocusCard','#guided-modal-body']])wrap(name,(base,...a)=>{
  base(...a);
  document.querySelectorAll(host+' input[oninput^="roleSetOwner("]').forEach(i=>{const label=roleNames.get(i.getAttribute('oninput').split("'")[1]);if(label)i.setAttribute('aria-label','Owner today for '+label);});
 });
 wrap('buildModernizationGuidePayload',base=>inPlainText(base()));

 // a session saved on this device can have answers that were retired since: the page can't show them any more
 const dropRetired=()=>{
  const lists=new Map(itemChanges.map(c=>[c.k,c]));
  const isGone=(k,id)=>{const c=lists.get(k);return !!c&&!c.liveKeys.includes(id)&&(c.gone.has(id)||!c.list.some(it=>it.id===id)&&!originalName.get(c.list).has(id));};
  const from=(set,k)=>[...set].filter(id=>isGone(k,id)).forEach(id=>set.delete(id)),keys=(o,k)=>Object.keys(o).filter(id=>isGone(k,id)).forEach(id=>delete o[id]);
  if(DISC.bucket&&isGone('discovery.focus',DISC.bucket))DISC.bucket=null;
  from(DISC.checked,'discovery.needs');from(DF.selected,'data-foundations.tracked');keys(DF_QUANTITY,'data-foundations.tracked');
  from(SEG_PRIORITY,'segmentation.prioritized');keys(GOV_STATUS,'governance.status');
  keys(ROLE_OWNERS,'roles.owners');from(ROLE_FLAGGED,'roles.owners');
  if(ID_CURRENT&&(!hasStage('current',ID_CURRENT)||!IDENTITY_STAGES.some(x=>x.id===ID_CURRENT)))ID_CURRENT=null;
  if(ID_TARGET&&(!hasStage('target',ID_TARGET)||!IDENTITY_STAGES.some(x=>x.id===ID_TARGET)))ID_TARGET=null;
  const picks=liveQ.get('strategy-adoption.ai-picks');if(picks)[...AI_PRIORITY_SELECTED].filter(id=>!picks.options.some(o=>o.key===id)).forEach(id=>AI_PRIORITY_SELECTED.delete(id));
  const answers=(id,gone)=>{const set=DISC.answers[id],out=set?[...set].filter(gone):[];out.forEach(v=>set.delete(v));return out.length;};
  // a key with nothing on the page belonged to an answer that was added and is retired again
  let segment=0;
  for(const [p,c] of changes){const n=answers(p.id,v=>{const key=c.keyOf(v);return key===null?ID.test(v)&&!c.liveKeys.includes(v)&&!p.options.includes(v):c.gone.has(key);});if(c.k===SEGMENT)segment=n;}
  for(const p of extraById.values())if(!p.text)answers(p.id,v=>!p.options.includes(v));
  if(segment)applySegmentCopy();
 };
 wrap('applyConfig',base=>{attempt('the saved answers',dropRetired);base();});
 // ... but the server still has them: it gets them back with every save, until the person answers that question again
 if(!LIVE.preview){
  const held=new Map(),heldCollect=collect,heldSave=save;let ready=null;
  collect=()=>{
   const {answers,problems}=heldCollect();
   return {problems,answers:answers.map(a=>{
    const h=held.get(sig(a));if(!h)return a;
    if(JSON.stringify(a.value)===h.page)return {...a,value:h.saved};
    held.delete(sig(a));return a;
   })};
  };
  save=opts=>ready?ready.then(()=>heldSave(opts)):heldSave(opts);
  const pageResume=window.__gdResume;
  window.__gdResume=session=>{
   ready=pageResume(session).then(async()=>{
    if(!state.responseId||!state.catalog)return;
    const {response}=await api('/guided-discovery?responseId='+encodeURIComponent(state.responseId));
    for(const a of heldCollect().answers){
     const stored=((((response||{}).sections||{})[a.section]||{}).answers||{})[a.question],saved=stored==null?[]:[].concat(stored),left=saved.filter(v=>isOffered(a,v));
     if(left.length<saved.length&&left.length===a.value.length&&left.every(v=>a.value.includes(v)))held.set(sig(a),{page:JSON.stringify(a.value),saved});
    }
   }).catch(e=>{console.error('App Builder saved answers',e);});
   return ready;
  };
 }
 applySegmentCopy();
