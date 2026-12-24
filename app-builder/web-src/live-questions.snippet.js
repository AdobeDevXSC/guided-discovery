/* The live questions: shows the question bank's published wording, order and new questions on this page.
 * The assessment-page action (and the download) fill LIVE when they serve the page. Without it, e.g. on
 * landing.adobe.com or the static file, nothing below runs and the page keeps its built-in questions.
 *
 * - Questions and options are matched by KEY. BASELINE is the wording the page was built with: only what differs
 *   from it is changed, so an unedited bank gives exactly today's page.
 * - The page's own values (ids, option texts used in its rules) stay as they are; only the text shown changes.
 *   A new option's value is its key. A new question's answers are kept in DISC.answers under live_section_question.
 * - The page puts names into innerHTML, so stored text goes into its data through esc(), or into the DOM as text.
 * - A new section's page is live_<section>, so no section key can meet an id of the page (keys have no underscore).
 *   Each change is made on its own (attempt): one that fails is logged and the others still happen.
 * - LIVE.preview shows a draft: a banner, and no API call is ever made. */
{
const LIVE=/*live-questions-data*/null/*end-live-questions-data*/;
const BASELINE=/*live-questions-baseline*/null/*end-live-questions-baseline*/;

const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
// Replace a page function; every call in the page (onclick too) goes through window, so all of them see it.
const wrap=(name,fn)=>{const base=window[name];if(typeof base!=='function')throw Error('no page function '+name);window[name]=function(...args){return fn(base,...args);};};
const css=rule=>{const s=el('style','',rule);document.head.append(s);};
// a very long word in edited text breaks instead of running off the page
const LONG_WORD=/\S{30,}/;
const breakLongWords=(baseline,live)=>{
 const texts=sections=>sections.flatMap(s=>[s.title,...s.questions.flatMap(q=>[q.text,q.help,...q.options.map(o=>o.label)])]),known=new Set(texts(baseline));
 if(texts(live).some(t=>LONG_WORD.test(t||'')&&!known.has(t)))css('body,.answer-tile{overflow-wrap:anywhere}.answer-tile{min-width:0}');
};
const attempt=(what,fn)=>{try{return fn();}catch(err){console.error('Live questions: could not show '+what,err);}};
// what a summary reads instead of a question's Set of answers; two chosen options can have the same text, and both are shown
const asShown=(values,texts)=>({size:texts.length,has:v=>values.has(v)||texts.includes(v),[Symbol.iterator]:()=>texts[Symbol.iterator]()});
const HELP_STYLE='font-size:15px;color:var(--c-text-soft);margin:6px 0 0;line-height:1.5';

/* A question or an answer can be retired while someone has the page open. The API then refuses it as a new answer,
 * but keeps one it has already saved. So when it refuses something, the published questions are read again: what is
 * gone is left out, unless it was saved before, and the rest is saved. */
const keepSaving=()=>{
 const pageCollect=collect,pageSave=save;
 const isSaved=(a,v)=>JSON.parse(state.sent.get(sig(a))||'[]').includes(v);
 const isOffered=(a,v)=>{
  const q=questionOf(a.section,a.question);if(!q||q.gone)return false;
  const from=q.itemsFrom?questionOf(a.section,q.itemsFrom):q,options=(from&&from.options)||[];
  if(q.type==='text'||!options.length)return true;
  const option=options.find(o=>o.key===v.split(/[:=]/)[0]);return !!option&&!option.gone;
 };
 // what the new catalog lacks stays in it, marked, so that saved answers are still found
 const markGone=(before,now)=>{
  let found=false;const mark=x=>{if(!x.gone)found=true;return {...x,gone:true};};
  for(const s of before.sections){
   let to=now.sections.find(x=>x.section===s.section);if(!to){to={...s,questions:[]};now.sections.push(to);}
   for(const q of s.questions||[]){
    const same=to.questions.find(x=>x.question===q.question);
    if(!same)to.questions.push(mark(q));
    else same.options=[...(same.options||[]),...(q.options||[]).filter(o=>!(same.options||[]).some(x=>x.key===o.key)).map(mark)];
   }
  }
  return found;
 };
 collect=()=>{
  const {answers,problems}=pageCollect();
  return {problems,answers:answers.filter(a=>{const q=questionOf(a.section,a.question);return q&&!q.gone;}).map(a=>({...a,value:a.value.filter(v=>isOffered(a,v)||isSaved(a,v))}))};
 };
 save=async opts=>{
  try{return await pageSave(opts);}catch(err){
   if(err.status||err instanceof TypeError)throw err; // the connection or the server: nothing about an answer
   const before=state.catalog;
   try{await fetchCatalog();}catch(e){throw err;}
   if(!before||!markGone(before,state.catalog))throw err;
   const saved=await pageSave(opts);
   showToast('An answer you picked is no longer offered, so it was not saved. Everything else is saved.');
   return saved;
  }
 };
 return isOffered;
};

function draftPreview(){
 const refuse=()=>Promise.reject(Error('Draft preview: nothing is saved'));
 api=refuse;save=refuse;saveProgress=()=>Promise.resolve();backgroundSave=()=>{};complete=()=>Promise.resolve();
 state.responseId=null;CONFIG.submitEndpoint='';
 initProfile=async()=>{status('Draft preview: nothing is saved.');originalGate();};
 const banner=el('div','','Draft: these questions are not published. Nothing you enter is saved.');
 banner.id='live-draft-banner';banner.setAttribute('role','status');
 banner.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:1400;padding:10px 16px;text-align:center;font-weight:600;background:#ffd666;color:#3a2a00;box-shadow:0 -2px 8px rgb(0 0 0 / 18%)';
 document.body.append(banner);
}

function applyLiveQuestions(){
 const ID=/^[a-z0-9][a-z0-9-]{0,63}$/;
 const path=(section,question)=>section+'.'+question;
 const baseSections=new Map(BASELINE.sections.map(s=>[s.section,s]));
 const liveSections=new Map(LIVE.sections.filter(s=>ID.test(s.section)).map(s=>[s.section,{...s,questions:s.questions.filter(q=>ID.test(q.question))}]));
 const indexed=sections=>{const m=new Map();for(const s of sections.values())for(const q of s.questions)m.set(path(s.section,q.question),q);return m;};
 const baseQ=indexed(baseSections),liveQ=indexed(liveSections);
 const retired=new Set(LIVE.retired||[]);
 // an answer to a question the bank doesn't have can't be saved, so it isn't asked either
 for(const k of baseQ.keys())if(!liveQ.has(k))retired.add(k);
 // quantity asks about the tracked items: without that question it can't be answered
 if(retired.has('data-foundations.tracked')){retired.add('data-foundations.quantity');liveQ.delete('data-foundations.quantity');const s=liveSections.get('data-foundations');if(s)s.questions=s.questions.filter(q=>q.question!=='quantity');}
 const isRetired=(s,q)=>retired.has(path(s,q));
 const newText=(k)=>{const a=liveQ.get(k),b=baseQ.get(k);return a&&b&&a.text!==b.text?a.text:null;};
 const newHelp=(k)=>{const a=liveQ.get(k),b=baseQ.get(k);return a&&b&&(a.help||'')!==(b.help||'')?(a.help||''):null;};
 const newTitle=(s)=>{const a=liveSections.get(s),b=baseSections.get(s);return a&&b&&a.title!==b.title?a.title:null;};
 // `live` ids in their order, with the ids only `base` has kept after the one they followed
 const mergeOrder=(base,live)=>{const out=live.slice();base.forEach((id,i)=>{if(out.includes(id))return;let at=0;for(let j=i-1;j>=0;j--){const p=out.indexOf(base[j]);if(p>=0){at=p+1;break;}}out.splice(at,0,id);});return out;};
 const sameOrder=(base,live)=>{const a=base.filter(x=>live.includes(x)),b=live.filter(x=>base.includes(x));return a.every((x,i)=>x===b[i]);};
 const replaceAll=(list,items)=>list.splice(0,list.length,...items);

 /* ---- options: page lists by question; `.name` is what is shown ---- */
 const ITEMS={'discovery.focus':DISCOVERY_BUCKETS,'discovery.needs':DISCOVERY_NEEDS,'data-foundations.tracked':DF_ITEMS,
  'segmentation.prioritized':SEGMENT_PATTERNS,'identity.identity-current':IDENTITY_STAGES,'identity.identity-target':IDENTITY_STAGES,'governance.status':GOVERNANCE_BUCKETS,
  'roles.owners':ROLES,'strategy-adoption.ai-picks':CJA_CAPABILITIES};
 // what a new option gets: no advice of its own, so it never filters out or scores
 const NEUTRAL={
  'discovery.focus':()=>({color:'var(--c-select-600)',bg:'var(--c-select-100)',desc:''}),
  'discovery.needs':()=>({bucket:'both',desc:''}),
  'data-foundations.tracked':()=>({type:'Added item',category:'Engagement',bucket:'both',tier:'foundation',complexity:'low',cja:{approach:'To be mapped with your team',field:'',rationale:'',prereqs:[]}}),
  'segmentation.prioritized':()=>({icon:'target',desc:'',aaLogic:'',cjaLogic:'',bucket:'both',complexity:'low'}),
  'identity.identity-current':()=>({short:'',enables:'',prereqs:[],blockers:[]}),
  'governance.status':()=>({severity:'soft',desc:'',example:'',mechanism:''}),
  'roles.owners':()=>({color:'var(--c-select-600)',initials:'',bucket:'both',isNew:false,from:'',to:'',newSkill:'',quickWin:''}),
  'strategy-adoption.ai-picks':()=>({desc:''})
 };
 NEUTRAL['identity.identity-target']=NEUTRAL['identity.identity-current'];
 const originalName=new Map([...new Set(Object.values(ITEMS))].map(list=>[list,new Map(list.map(it=>[it.id,it.name]))]));
 // answers are looked up by option key in these: a key such as "constructor" must not find anything
 for(const answers of [ROLE_OWNERS,GOV_STATUS,DF_QUANTITY,NEED_TO_CAPABILITY])Object.setPrototypeOf(answers,null);
 const addedStages=new Set();
 for(const [k,list] of Object.entries(ITEMS))attempt(k,()=>{
  const live=liveQ.get(k),base=baseQ.get(k);if(!live||!base)return;
  const known=new Map(base.options.map(o=>[o.key,o.label]));
  for(const o of live.options){
   if(!ID.test(o.key))continue;
   const item=list.find(it=>it.id===o.key);
   if(item){
    // the two identity questions share one list of stages: today's wording wins, then the target's
    if(known.get(o.key)!==o.label&&item.name===originalName.get(list).get(o.key))item.name=esc(o.label);
   }else if(!known.has(o.key)){
    const added={id:o.key,name:esc(o.label),...NEUTRAL[k]()};
    if(list===ROLES)added.initials=esc(o.label.split(/\s+/).map(w=>w[0]||'').join('').slice(0,2).toUpperCase());
    list.push(added);originalName.get(list).set(o.key,o.key);
    if(list===IDENTITY_STAGES)addedStages.add(o.key);
    if(list===CJA_CAPABILITIES)AI_CAPS_FOR_PROMPT.push(added);
   }
  }
  const liveKeys=live.options.map(o=>o.key),baseKeys=base.options.map(o=>o.key);
  if(list!==IDENTITY_STAGES&&(!sameOrder(baseKeys,liveKeys)||liveKeys.some(x=>!known.has(x)))){
   const sort=items=>{const order=mergeOrder(items.map(it=>it.id),liveKeys);const at=new Map(order.map((id,i)=>[id,i]));replaceAll(items,items.slice().sort((a,b)=>at.get(a.id)-at.get(b.id)));};
   if(list===CJA_CAPABILITIES)sort(AI_CAPS_FOR_PROMPT);else sort(list);
  }
  // an option the bank doesn't have can't be saved. The stages are shared by two questions: see hasStage
  if(list!==IDENTITY_STAGES&&baseKeys.some(x=>!liveKeys.includes(x))){const offered=list===CJA_CAPABILITIES?AI_CAPS_FOR_PROMPT:list;replaceAll(offered,offered.filter(it=>liveKeys.includes(it.id)));}
 });
 const hasStage=(zone,id)=>{const q=liveQ.get('identity.identity-'+zone);return !q||q.options.some(o=>o.key===id);};
 wrap('idAssign',(base,zone,id)=>{if(hasStage(zone,id))base(zone,id);else showToast("That stage isn't an answer to this question.");});
 wrap('renderIdentity',base=>{
  base();
  for(const it of IDENTITY_STAGES)for(const zone of ['current','target'])if(!hasStage(zone,it.id))document.querySelectorAll('#id-dnd-bank [onclick="idAssign(\''+zone+'\',\''+it.id+'\')"]').forEach(b=>{const chip=b.closest('.dnd-chip');b.remove();if(!chip.querySelector('button'))chip.remove();});
 });
 // The page compares some answers by name: run that code with the names it was written for.
 const withOriginalNames=(list,fn)=>{const names=originalName.get(list),shown=list.map(it=>it.name);list.forEach(it=>{it.name=names.get(it.id);});try{return fn();}finally{list.forEach((it,i)=>{it.name=shown[i];});}};
 for(const name of ['identityStageIdFromAnswer','syncIdentityAnswer','openIdentityFocusMode'])wrap(name,(base,...a)=>withOriginalNames(IDENTITY_STAGES,()=>base(...a)));
 wrap('selectedIdentityStageForPrompt',(base,...a)=>withOriginalNames(IDENTITY_STAGES,()=>base(...a)));
 for(const name of ['syncAiCapabilityPicks','toggleAiPriority','openStrategyFocusMode'])wrap(name,(base,...a)=>withOriginalNames(CJA_CAPABILITIES,()=>base(...a)));
 wrap('toggleAiPriority',(base,...a)=>{base(...a);renderStrategyAdoption();});
 for(const name of ['openIdentityFocusMode','openStrategyFocusMode'])wrap(name,(base,...a)=>{base(...a);if(GUIDED_MODAL)renderGuidedModal(false);});

 /* ---- the prompt questions: `options` keep the page's values, labels[id] has the text to show ---- */
 const labels=new Map();
 const pagePrompts=[...[...DISCOVERY_PROMPTS_OPEN,...DISCOVERY_PROMPTS_POKE].map(p=>['discovery',p.id,p]),
  ...STRATEGY_PROMPTS.map(p=>['strategy-adoption',p.id,p]),...IDENTITY_PROMPTS.map(p=>['identity',p.id,p]),['strategy-adoption','ai-picks',AI_CAPABILITY_PROMPT]];
 const builtInKey=new Map(); // question -> page value (normalized) -> option key, whatever the option is called now
 for(const q of baseQ.values())builtInKey.set(q.question,new Map(q.options.map(o=>[norm(o.label),o.key])));
 for(const [section,question,p] of pagePrompts)attempt(path(section,question),()=>{
  const k=path(section,question),live=liveQ.get(k),base=baseQ.get(k);if(!live||!base)return;
  if(newText(k)!==null)p.q=esc(live.text);
  if(newHelp(k)!==null)p.help=live.help||'';
  const names=ITEMS[k]&&originalName.get(ITEMS[k]);
  const valueOf=key=>names?names.get(key):p.options.find(v=>builtInKey.get(question).get(norm(v))===key);
  const known=new Map(base.options.map(o=>[o.key,o.label])),shown=new Map();
  for(const o of live.options){
   if(!known.has(o.key)){if(!p.options.includes(o.key))p.options.push(o.key);shown.set(o.key,o.label);}
   else if(known.get(o.key)!==o.label&&valueOf(o.key))shown.set(valueOf(o.key),o.label);
  }
  if(shown.size)labels.set(p.id,shown);
  for(const o of base.options){
   const at=live.options.some(x=>x.key===o.key)?-1:p.options.indexOf(valueOf(o.key));if(at<0)continue;
   p.options.splice(at,1);
   if(p.slider&&at<p.sliderStops){p.sliderStops--;if(p.sliderCaptions)p.sliderCaptions=p.sliderCaptions.filter((c,i)=>i!==at);}
  }
  // a slider's stops keep their order: it is the scale
  if(!p.slider){const want=live.options.map(o=>known.has(o.key)?valueOf(o.key):o.key).filter(v=>p.options.includes(v));if(want.some((v,i)=>p.options[i]!==v))replaceAll(p.options,mergeOrder(p.options,want));}
 });
 const shownLabel=(id,value)=>{const m=labels.get(id);return m&&m.has(value)?m.get(value):null;};

 /* ---- questions the page doesn't have ---- */
 const extras=new Map(),extraById=new Map();
 const liveId=(section,question)=>'live_'+section+'_'+question;
 for(const s of liveSections.values()){
  const list=[];
  for(const q of s.questions)attempt(path(s.section,q.question),()=>{
   if(baseQ.has(path(s.section,q.question)))return;
   if(!['chips-single','chips-multi','text'].includes(q.display))return;
   const text=q.display==='text',options=q.options.filter(o=>ID.test(o.key));
   if(!text&&!options.length)return;
   const p={id:liveId(s.section,q.question),q:esc(q.text),help:q.help||'',single:q.display!=='chips-multi',text,required:q.required,bucket:'both',options:text?[]:options.map(o=>o.key),section:s.section,question:q.question};
   if(!text)labels.set(p.id,new Map(options.map(o=>[o.key,o.label])));
   list.push(p);extraById.set(p.id,p);
  });
  if(list.length)extras.set(s.section,list);
 }
 const extrasOf=section=>extras.get(section)||[];
 const IN_PROMPTS=['discovery','strategy-adoption']; // their extras join the page's own lists of prompts
 const hostedExtras=section=>IN_PROMPTS.includes(section)?[]:extrasOf(section);
 wrap('discPromptById',(base,id)=>extraById.get(id)||base(id));

 function placePrompts(section,groups){
  const known=groups.flat().filter(p=>!isRetired(section,p.id)),byId=new Map([...known,...extrasOf(section)].map(p=>[p.id,p]));
  const own=p=>groups.findIndex(g=>g.includes(p));
  const live=(liveSections.get(section)||{questions:[]}).questions.map(q=>byId.has(q.question)?q.question:liveId(section,q.question)).filter(id=>byId.has(id));
  const ids=known.map(p=>p.id),same=sameOrder(ids,live),first=known.filter(p=>own(p)===0).length;
  const out=groups.map(()=>[]);let at=0,seen=0;
  for(const id of mergeOrder(ids,live)){
   const p=byId.get(id);
   if(!extraById.has(id)){at=same?own(p):(seen<first?0:groups.length-1);seen++;}
   out[at].push(p);
  }
  groups.forEach((g,i)=>replaceAll(g,out[i]));
 }
 attempt('the order of discovery',()=>placePrompts('discovery',[DISCOVERY_PROMPTS_OPEN,DISCOVERY_PROMPTS_POKE]));
 attempt('the order of strategy-adoption',()=>placePrompts('strategy-adoption',[STRATEGY_PROMPTS]));
 replaceAll(IDENTITY_PROMPTS,IDENTITY_PROMPTS.filter(p=>!isRetired('identity',p.id)));
 wrap('getOrderedOpenPrompts',base=>base().filter(Boolean));

 /* ---- drawing prompts ---- */
 window.liveTextInput=area=>{
  const id=area.dataset.qid,text=area.value.slice(0,500);
  if(text.trim())DISC.answers[id]=new Set([text]);else delete DISC.answers[id];
  document.querySelectorAll('textarea[data-qid="'+id+'"]').forEach(a=>{if(a!==area)a.value=text;});
 };
 function decoratePrompt(box,p){
  const title=box.querySelector('.prompt-q'),mine=extraById.has(p.id);
  if(title&&mine&&p.required)title.append(el('span','live-required',' (required)'));
  if(title&&p.help){const h=el('div','live-help',p.help);h.style.cssText=HELP_STYLE;title.after(h);}
  if(p.text){
   const grid=box.querySelector('.answer-tile-grid');grid.previousElementSibling.textContent='Up to 500 characters';
   const area=el('textarea','input',[...(DISC.answers[p.id]||[])][0]||'');
   area.maxLength=500;area.rows=4;area.dataset.qid=p.id;area.setAttribute('aria-label',(liveQ.get(path(p.section,p.question))||{}).text||'');
   area.setAttribute('oninput','liveTextInput(this)');area.style.cssText='width:100%;resize:vertical;font:inherit;line-height:1.5';
   grid.replaceWith(area);return;
  }
  if(!labels.has(p.id))return;
  box.querySelectorAll('.answer-tile[data-val]').forEach(b=>{const t=shownLabel(p.id,b.dataset.val);if(t===null)return;const mark=b.querySelector('.answer-tile-check');b.textContent='';if(mark)b.append(mark);b.append(t);});
  box.querySelectorAll('.spectrum-escape-btn[data-val]').forEach(b=>{const t=shownLabel(p.id,b.dataset.val);if(t!==null)b.textContent=t;});
  if(p.slider){
   box.querySelectorAll('.cslider-labels-inner > span').forEach((s,i)=>{const t=shownLabel(p.id,p.options[i]);if(t!==null)s.textContent=t;});
   sliderCaption(box,p);
  }
 }
 function sliderCaption(box,p){
  const c=box.querySelector('.cslider-caption');if(!c||p.sliderCaptions)return;
  const value=p.options.find(v=>v===c.textContent.trim()),t=value===undefined?null:shownLabel(p.id,value);if(t!==null)c.textContent=t;
 }
 wrap('renderPromptList',(base,hostId,prompts,fn)=>{
  base(hostId,prompts,fn);
  const host=document.getElementById(hostId);prompts.forEach((p,i)=>{if(host.children[i])decoratePrompt(host.children[i],p);});
 });
 wrap('cSliderApply',(base,qid,idx,len,box,ratio)=>{base(qid,idx,len,box,ratio);const w=box||document.querySelector('.cslider-wrap[data-qid="'+qid+'"]');if(w)sliderCaption(w,discPromptById(qid));});

 /* ---- titles and help outside the prompts ---- */
 const $$=sel=>document.querySelector(sel);
 const sectionWith=id=>{const n=document.getElementById(id);return n&&n.closest('.section');};
 const inSection=(id,sel)=>{const s=sectionWith(id);return s&&s.querySelector(sel);};
 const PLACES={
  'discovery.focus':[()=>inSection('disc-bucket-grid','h2'),()=>inSection('disc-bucket-grid','p')],
  'discovery.needs':[()=>inSection('disc-needs-grid','h2'),null],
  'data-foundations.tracked':[()=>$$('#df-step-1 h2'),()=>$$('#df-step-1 p.gd-lede')],
  'data-foundations.quantity':[null,()=>$$('#df-step-2 p.gd-lede')],
  'segmentation.prioritized':[()=>inSection('seg-dnd-bank','h2'),()=>inSection('seg-dnd-bank','p')],
  'identity.identity-current':[()=>$$('#id-zone-current .dnd-zone-label'),()=>addHelp('#id-zone-current .dnd-zone-label')],
  'identity.identity-target':[()=>$$('#id-zone-target .dnd-zone-label'),()=>addHelp('#id-zone-target .dnd-zone-label')],
  'governance.status':[()=>inSection('gov-dnd-bank','h2'),()=>inSection('gov-dnd-bank','.selection-hint')],
  'roles.owners':[()=>{const h=el('h2','gd-h2');h.style.marginTop='28px';$$('#roles-grid').before(h);return h;},()=>{const n=el('p');n.style.cssText=HELP_STYLE;$$('#roles-grid').before(n);return n;}],
  'strategy-adoption.ai-picks':[()=>inSection('strategy-ai-capabilities','h2'),()=>inSection('strategy-ai-capabilities','p')]
 };
 function addHelp(sel){const n=el('div');n.style.cssText=HELP_STYLE;$$(sel).after(n);return n;}
 const setText=(node,text)=>{if(!node)return;node.textContent=text;node.style.display=text?'':'none';};
 for(const [k,[title,help]] of Object.entries(PLACES))attempt('the text of '+k,()=>{
  if(title&&newText(k)!==null)setText(title(),newText(k));
  if(help&&newHelp(k)!==null)setText(help(),newHelp(k));
 });
 // an added focus has nothing of its own in the page: everything is shown, as for "both"
 const customFocus=()=>!!DISC.bucket&&!['analysis','activation','both'].includes(DISC.bucket);
 for(const name of ['openNeedsSwipeMode','openDfSwipeMode','getOrderedStrategyPrompts'])wrap(name,(base,...a)=>{
  if(!customFocus())return base(...a);
  const focus=DISC.bucket;DISC.bucket='both';try{return base(...a);}finally{DISC.bucket=focus;}
 });
 wrap('discRoute',(base,page)=>{base(page);if(page==='segmentation'&&customFocus()){SEG_BUCKET_FILTER='';renderSegmentation();}});
 wrap('renderDiscovery',base=>{
  if(customFocus())DISC.showAllNeeds=true;
  base();
  const filtered=DISC.bucket&&DISC.bucket!=='both'&&!DISC.showAllNeeds; // that text names the focus: it stays
  if(newHelp('discovery.needs')!==null&&!filtered)setText($$('#disc-needs-intro'),newHelp('discovery.needs'));
 });
 const quantityText=newText('data-foundations.quantity');
 const patchQuantity=(root,button)=>root.querySelectorAll(button).forEach(b=>{
  const label=b.closest('.map-card')?b.parentElement.firstElementChild:b.parentElement.previousElementSibling;
  if(isRetired('data-foundations','quantity'))(b.closest('.map-card')?b.parentElement:b.parentElement.parentElement).style.display='none';
  else if(quantityText!==null)label.textContent=quantityText;
 });
 wrap('dfRenderMapping',base=>{base();patchQuantity($$('#df-mapping-list'),'button[onclick*="\'one\'"]');});
 wrap('renderDfMappingFocusCard',(base,it)=>{base(it);patchQuantity($$('#guided-modal-body'),'button[onclick^="dfSetQuantityModal"][onclick*="\'one\'"]');});
 wrap('dfRenderSteps',base=>{base();const t=newText('data-foundations.tracked');if(t!==null)$$('#df-steps .wstep-label').textContent=t;});
 // details an added option doesn't have: a heading without its text isn't shown
 const hideEmpty=root=>{
  root.querySelectorAll('.map-col-label').forEach(label=>{const body=label.nextElementSibling;
   if(!body||body.matches('input')||body.textContent.trim())return;
   if(label.parentElement.children.length===2)label.parentElement.style.display='none';else label.style.display=body.style.display='none';});
  root.querySelectorAll('.map-rationale').forEach(n=>{if(/:$/.test(n.textContent.trim()))n.style.display='none';});
 };
 for(const [fn,page] of [['dfRenderMapping','data-foundations'],['renderSegmentation','segmentation'],['renderIdentity','identity'],['renderGovernance','governance'],['renderRoles','roles']])
  wrap(fn,base=>{base();hideEmpty($$('#page-'+page));});

 /* ---- the summary prints answers: give it the text shown, escaped, and its rules the original values ---- */
 let realAnswers=null;
 const shownAnswer=(id,v,name)=>{const t=extraById.has(id)&&extraById.get(id).text?v:shownLabel(id,v);return t===null?v:name==='buildResponsePayload'?t:esc(t);};
 const withShownAnswers=(fn,name)=>{
  if(realAnswers)return fn();
  realAnswers=DISC.answers;const shown={};
  for(const [id,values] of Object.entries(realAnswers))shown[id]=asShown(values,[...values].map(v=>shownAnswer(id,v,name)).filter(t=>t!==null));
  DISC.answers=shown;
  try{return fn();}finally{DISC.answers=realAnswers;realAnswers=null;}
 };
 for(const name of ['renderSummary','renderOnePager','buildResponsePayload'])wrap(name,(base,...a)=>withShownAnswers(()=>base(...a),name));
 // the page keeps its questions as HTML; what it sends to the guide is plain text
 const plain=new Map();
 for(const [k,q] of liveQ){
  const base=baseQ.get(k),before=base?[base.text,...base.options.map(o=>o.label)]:[];
  for(const t of [q.text,...q.options.map(o=>o.label)])if(!before.includes(t)&&esc(t)!==t)plain.set(esc(t),t);
 }
 const plainText=t=>{for(const [html,text] of plain)t=t.replaceAll(html,()=>text);return t;}; // also inside a longer sentence
 const inPlainText=v=>typeof v==='string'?(plain.has(v)?plain.get(v):plainText(v)):Array.isArray(v)?v.map(inPlainText):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,inPlainText(x)])):v;
 wrap('buildResponsePayload',base=>inPlainText(base()));
 // The summary's block of each section, and the rows (null: all) that only show one question's answers.
 const SUMMARY_BLOCKS={"discovery":"Discovery","data-foundations":"Data Foundations","segmentation":"Segmentation Rebuild","identity":"Identity & Stitching","governance":"Governance & Access","roles":"Roles & Stakeholders","strategy-adoption":"Strategy & Adoption"};
 const SUMMARY_ROWS={"discovery.focus":["Focus"],"discovery.needs":["Needs selected"],"data-foundations.tracked":["AA items inventoried","Have multiple of","Unsure about"],"data-foundations.quantity":["Have multiple of","Unsure about"],"segmentation.prioritized":null,"identity.identity-current":["Current state"],"identity.identity-target":["Target state"],"governance.status":null,"roles.owners":null};
 const SNAPSHOT_ROWS={"discovery.focus":"Discovery focus","data-foundations.tracked":"Data foundations reviewed","governance.status":"Governance &amp; access","roles.owners":"Roles identified"};
 const summaryBlock=title=>[...document.querySelectorAll('#sum-sections .sum-block')].find(b=>b.querySelector('.sum-block-title').textContent===title);
 const summaryRow=(q,value)=>{const row=el('div','sum-row'),label=el('div','sum-row-label',q);label.style.maxWidth='60%';row.append(label,el('div','sum-row-value',value));return row;};
 wrap('renderSummary',base=>{
  base();
  const drop=(title,rows)=>{const block=summaryBlock(title);if(!block)return;if(rows)[...block.querySelectorAll('.sum-row')].forEach(r=>{const l=r.querySelector('.sum-row-label');if(l&&rows.includes(l.textContent))r.remove();});if(!rows||!block.querySelector('.sum-row'))block.remove();};
  for(const [k,rows] of Object.entries(SUMMARY_ROWS))if(retired.has(k))attempt('the summary without '+k,()=>drop(SUMMARY_BLOCKS[k.split('.')[0]],rows));
  if(!STRATEGY_PROMPTS.length)drop(SUMMARY_BLOCKS['strategy-adoption'],null);
  if(!DISCOVERY_PROMPTS_OPEN.length&&!DISCOVERY_PROMPTS_POKE.length)drop('What we heard',null);
  // answers to the new questions that aren't in the page's two prompt lists; a new section has its own block
  const host=$$('#sum-sections');
  for(const s of liveSections.keys())attempt('the summary of '+s,()=>{
   if(!hostedExtras(s).length||!PROFILE_PAGES[VIEW_PROFILE].includes(pageOf(s)))return;
   const rows=hostedExtras(s).filter(p=>DISC.answers[p.id]).map(p=>summaryRow(liveQ.get(path(s,p.question)).text,[...DISC.answers[p.id]].map(v=>p.text?v:shownLabel(p.id,v)||v).join(', ')));
   let block=baseSections.has(s)?summaryBlock(SUMMARY_BLOCKS[s]):null;
   if(!block){
    block=el('div','sum-block');block.append(el('div','sum-block-title',titleOf(s)));host.append(block);
    if(!rows.length){const row=el('div','sum-row'),value=el('div','sum-row-value');value.append(el('span','sum-empty','Not answered'));row.append(value);rows.push(row);}
   }
   block.append(...rows);
  });
  for(const s of changedTitles)if(s!=='discovery'){const block=summaryBlock(SUMMARY_BLOCKS[s]);if(block)block.querySelector('.sum-block-title').textContent=newTitle(s);}
 });
 wrap('computeRecommendation',base=>{
  // the items of a retired question don't count as "not reviewed"
  const items=isRetired('data-foundations','tracked')?DF_ITEMS.splice(0):[];
  let rec;try{rec=base();}finally{DF_ITEMS.push(...items);}
  const gone=Object.keys(SNAPSHOT_ROWS).filter(k=>retired.has(k)).map(k=>SNAPSHOT_ROWS[k]);
  if(!STRATEGY_PROMPTS.length)gone.push('Strategy &amp; adoption');
  rec.snapshot=rec.snapshot.filter(row=>!gone.includes(row[0]));
  return rec;
 });
 wrap('getMatchedCapabilities',base=>{if(!realAnswers)return base();const shown=DISC.answers;DISC.answers=realAnswers;try{return base();}finally{DISC.answers=shown;}});

 /* ---- sections: new ones, titles, order ---- */
 const PAGE='live_';
 const isNew=s=>liveSections.has(s)&&!baseSections.has(s);
 const pageOf=s=>isNew(s)?PAGE+s:s;
 // the section shown on a page, or null: the page has others, such as the roadmap
 const sectionAt=id=>id.startsWith(PAGE)?id.slice(PAGE.length):baseSections.has(id)?id:null;
 const emptySections=[...baseSections.values()].filter(s=>s.section!=='discovery'&&!extrasOf(s.section).length&&s.questions.every(q=>isRetired(s.section,q.question))).map(s=>s.section);
 const titleOf=s=>liveSections.get(s)?liveSections.get(s).title:(baseSections.get(s)||{}).title;
 const short=(t,n)=>t.length>n?t.slice(0,n-1).trimEnd()+'…':t;
 const pageButton=(cls,text,click)=>{const b=el('button',cls,text);b.type='button';b.setAttribute('onclick',click);return b;};
 // In a page with views, a new section is in every view; a new question is in the views that have its section.
 const newSections=[...liveSections.keys()].filter(s=>isNew(s)&&extrasOf(s).length&&attempt('the section '+s,()=>{
  const id=pageOf(s),page=el('div','page');page.id='page-'+id;
  const inner=el('div','page-inner'),head=el('div','section-page-header'),group=el('div','section-page-title-group'),actions=el('div','section-page-actions');
  group.append(el('h1','section-title',titleOf(s)));
  if(isHubProfile())group.append(pageButton('back-to-profile','Back to profile',"showPage('hub')"));
  actions.append(pageButton('btn btn-ghost btn-sm','Swipe mode',"openGuidedSection('"+id+"')"),pageButton('btn btn-primary btn-sm','Continue',"markComplete('"+id+"')"));
  const end=el('div','section-complete'),go=pageButton('btn btn-primary btn-lg','Continue',"markComplete('"+id+"')");go.id='sc-btn-'+id;
  end.append(el('div','section-complete-note',"Answer the questions above, then continue when you're ready."),go);
  head.append(group,actions);inner.append(head,end);page.append(inner);document.getElementById('page-summary').before(page);
  const nav=el('button','nav-link',titleOf(s));nav.dataset.page=id;nav.addEventListener('click',()=>window.showPage(id));$$('.sidebar-grp').append(nav);
  for(const pages of Object.values(PROFILE_PAGES))pages.push(id);
  WORKFLOW_ORDER.push(id);HUB_PAGES.push(id);SECTIONS.push(id);
  HUB_NODES.push({id,label:short(titleOf(s),26),desc:''});
  WORKFLOW_STEPS_ALL.push({id,short:esc(short(titleOf(s),14)),minutes:1});
  // the facilitator's notes window: nobody wrote notes for this section, so it lists the questions to ask
  FACILITATOR_NOTES[id]={title:titleOf(s),talkingPoints:['No facilitator notes for this section yet.'],deeperPrompts:extrasOf(s).map(p=>p.q)};
  PAGE_LABELS[id]=titleOf(s);CONTINUE_BTN_IDS[id]='sc-btn-'+id;
  return true;
 }));
 // the API knows a new section by its key, not by its page
 if(newSections.length){
  const baseApi=api,keys=list=>list.map(id=>sectionAt(id)||id);
  api=(url,method,body,...rest)=>baseApi(url,method,body&&body.progress?{...body,progress:{...body.progress,completed:keys(body.progress.completed)}}:body,...rest);
  wrap('buildResponsePayload',base=>{const out=base();return {...out,sectionsCompleted:keys(out.sectionsCompleted),sectionsTotal:keys(out.sectionsTotal)};});
 }
 const changedTitles=[...baseSections.keys()].filter(s=>newTitle(s)!==null);
 for(const s of changedTitles)attempt('the title of '+s,()=>{
  if(s==='discovery')return; // the page doesn't show this section's title
  setText($$('#page-'+s+' h1.section-title'),newTitle(s));
  const nav=$$('.sidebar-grp .nav-link[data-page="'+s+'"]');if(nav)nav.textContent=newTitle(s);
  PAGE_LABELS[s]=newTitle(s);if(FACILITATOR_NOTES[s])FACILITATOR_NOTES[s].title=newTitle(s);
  const node=HUB_NODES.find(n=>n.id===s),step=WORKFLOW_STEPS_ALL.find(n=>n.id===s);
  if(node)node.label=short(newTitle(s),26);if(step)step.short=esc(short(newTitle(s),14));
 });
 // two places put page labels into HTML
 const stored=[...newSections,...changedTitles.filter(s=>s!=='discovery')];
 for(const name of ['renderOverviewProgress','renderGlobalStepper'])wrap(name,(base,...a)=>{
  stored.forEach(s=>{PAGE_LABELS[pageOf(s)]=esc(titleOf(s));});
  try{return base(...a);}finally{stored.forEach(s=>{PAGE_LABELS[pageOf(s)]=titleOf(s);});const meta=$$('#global-stepper-meta');if(name==='renderGlobalStepper'&&meta&&stored.includes(sectionAt(a[0]))&&!(isHubProfile()&&HUB_PAGES.includes(a[0])))meta.textContent=titleOf(sectionAt(a[0]));}
 });
 const baseOrder=[...baseSections.keys()].filter(s=>s!=='discovery'),liveOrder=[...liveSections.keys()].filter(s=>s!=='discovery'&&(baseSections.has(s)||newSections.includes(s)));
 if(newSections.length||emptySections.length||!sameOrder(baseOrder,liveOrder)){
  const order=mergeOrder(baseOrder,liveOrder).filter(s=>!emptySections.includes(s)).map(pageOf),movable=[...baseOrder,...newSections.map(pageOf)];
  // put the sections of `list` in order where its first one is; the other entries keep their place
  const arrange=(list,idOf)=>{
   const isSection=x=>movable.includes(idOf(x)),at=list.findIndex(isSection);if(at<0)return;
   const sorted=order.map(id=>list.find(x=>idOf(x)===id)).filter(x=>x!==undefined);
   const rest=list.filter(x=>!isSection(x)),before=list.slice(0,at).filter(x=>!isSection(x)).length;
   replaceAll(list,[...rest.slice(0,before),...sorted,...rest.slice(before)]);
  };
  for(const list of [...Object.values(PROFILE_PAGES),WORKFLOW_ORDER,HUB_PAGES])arrange(list,x=>x);
  arrange(HUB_NODES,x=>x.id);arrange(WORKFLOW_STEPS_ALL,x=>x.id);
  const nav=$$('.sidebar-grp');order.forEach(s=>{const b=nav.querySelector('[data-page="'+s+'"]');if(b)nav.append(b);});
  emptySections.forEach(s=>{const b=nav.querySelector('[data-page="'+s+'"]');if(b)b.remove();});
 }
 // with another number of circles, labels of neighbours at the top and bottom would touch: they grow outwards
 if(newSections.length||emptySections.length)for(const d of document.querySelectorAll('.gloss-def'))d.textContent=d.textContent.replace('the six sections','the sections');
 if(newSections.length||emptySections.length)wrap('renderHub',base=>{
  base();
  document.querySelectorAll('#hub-nodes .hub-node-group').forEach(g=>{
   const x=Number(g.querySelector('circle').getAttribute('cx')),side=x-320;
   if(Math.abs(side)>8&&Math.abs(side)<90)g.querySelectorAll('text').forEach(t=>{if(Number(t.getAttribute('x'))===x&&/^hub-node-(label|desc)/.test(t.getAttribute('class')||'')){t.setAttribute('text-anchor',side<0?'end':'start');t.setAttribute('x',side<0?x+22:x-22);}});
  });
 });
 css('.answer-tile{overflow-wrap:break-word}');
 breakLongWords(BASELINE.sections,LIVE.sections);

 /* ---- hosts for the new questions of the other sections ---- */
 for(const section of extras.keys())attempt('the questions of '+section,()=>{
  if(IN_PROMPTS.includes(section)||!document.getElementById('page-'+pageOf(section)))return;
  const box=el('div','section'),host=el('div','prompt-list');host.id='live-extra-'+section;
  if(!newSections.includes(section)){const h=el('div','section-head');h.append(el('h2','gd-h2','A few more questions'));box.append(h);}
  box.append(host);$$('#page-'+pageOf(section)+' .section-complete').before(box);
 });
 window.renderLiveExtras=()=>{for(const section of extras.keys())if(document.getElementById('live-extra-'+section))attempt('the questions of '+section,()=>renderPromptList('live-extra-'+section,extrasOf(section),'renderLiveExtras'));focusModeSync();};

 /* ---- retired questions: hide what asked them ---- */
 const hide=node=>{if(node)node.style.display='none';};
 const HIDE={
  'discovery.focus':()=>hide(sectionWith('disc-bucket-grid')),
  'discovery.needs':()=>hide(sectionWith('disc-needs-grid')),
  'data-foundations.tracked':()=>{css('#df-step-1,#df-step-2,#df-steps,#df-next-btn,#df-back-btn{display:none!important}#df-complete-btn{display:inline-flex!important}');window.dfTopContinue=()=>window.markComplete('data-foundations');},
  'segmentation.prioritized':()=>{hide(sectionWith('seg-dnd-bank'));css('#page-segmentation [onclick*="segAssign"]{display:none!important}');},
  'identity.identity-current':()=>css('#id-zone-current,#id-dnd-bank [onclick*="\'current\'"],#id-stage-detail [onclick*="\'current\'"]{display:none!important}'),
  'identity.identity-target':()=>css('#id-zone-target,#id-dnd-bank [onclick*="\'target\'"],#id-stage-detail [onclick*="\'target\'"]{display:none!important}'),
  'governance.status':()=>{hide(sectionWith('gov-dnd-bank'));css('#page-governance [onclick*="govAssign"]{display:none!important}');},
  'roles.owners':()=>hide($$('#roles-grid')),
  'strategy-adoption.ai-picks':()=>hide(sectionWith('strategy-ai-capabilities'))
 };
 for(const k of retired)if(HIDE[k])attempt('the page without '+k,HIDE[k]);
 if(isRetired('identity','identity-current')&&isRetired('identity','identity-target'))hide(sectionWith('id-dnd-bank'));
 if(!DISCOVERY_PROMPTS_OPEN.length)hide(sectionWith('disc-prompts-open'));
 if(!DISCOVERY_PROMPTS_POKE.length)hide(sectionWith('disc-prompts-poke'));

 /* ---- required answers ---- */
 const ANSWERED={
  'discovery.focus':()=>!!DISC.bucket,'discovery.needs':()=>DISC.checked.size>0,'data-foundations.tracked':()=>DF.selected.size>0,
  'data-foundations.quantity':()=>!DF.selected.size||[...DF.selected].some(id=>DF_QUANTITY[id]),
  'segmentation.prioritized':()=>SEG_PRIORITY.size>0,'identity.identity-current':()=>!!ID_CURRENT,'identity.identity-target':()=>!!ID_TARGET,
  'governance.status':()=>Object.values(GOV_STATUS).some(Boolean),
  'roles.owners':()=>ROLE_FLAGGED.size>0||Object.values(ROLE_OWNERS).some(v=>String(v||'').trim()),
  'strategy-adoption.ai-picks':()=>AI_PRIORITY_SELECTED.size>0
 };
 const promptId=(s,q)=>baseQ.has(path(s,q))?q:liveId(s,q);
 const answered=(s,q)=>{const own=ANSWERED[path(s,q)];if(own)return own();const v=DISC.answers[promptId(s,q)];return !!v&&v.size>0;};
 const ownRules=new Set([...new Map([...baseSections,...liveSections]).values()].filter(s=>!baseSections.has(s.section)||extrasOf(s.section).length||(s.section==='identity'&&addedStages.size)||
  baseSections.get(s.section).questions.some(q=>isRetired(s.section,q.question)||(liveQ.get(path(s.section,q.question))||q).required!==q.required)).map(s=>s.section));
 const missing=s=>(liveSections.get(s)||{questions:[]}).questions.filter(q=>q.required&&!answered(s,q.question)&&(baseQ.has(path(s,q.question))||extraById.has(promptId(s,q.question))));
 // no rule about the order with an added stage, or when today's stage can't be the target
 const unordered=()=>addedStages.has(ID_CURRENT)||addedStages.has(ID_TARGET)||!hasStage('target',ID_CURRENT);
 const orderOk=()=>!ID_CURRENT||!ID_TARGET||unordered()||identityStageIndex(ID_CURRENT)<=identityStageIndex(ID_TARGET);
 const requiredIn=s=>liveSections.get(s).questions.filter(q=>q.required);
 // the page's own hints name its built-in required questions
 const drawHints=()=>{for(const s of baseSections.keys())attempt('the hints of '+s,()=>{
  const live=liveSections.get(s),page=document.getElementById('page-'+s);if(!live||!page)return;
  const gone=baseSections.get(s).questions.some(q=>isRetired(s,q.question));
  if(!gone&&!live.questions.some(q=>{const b=baseQ.get(path(s,q.question));return b?b.required!==q.required:q.required;}))return;
  const needed=requiredIn(s);
  setText(page.querySelector('.callout-skip'),needed.length?'To continue, answer '+needed.map(q=>'"'+short(q.text,90)+'"').join(', ')+'. Everything else on this page is optional.':'Every question on this page is optional.');
  if(gone)setText(page.querySelector('.section-complete-note'),"When you're done, you're ready to continue.");
 });};
 drawHints();
 wrap('pageRequirementsMet',(base,id)=>{const s=sectionAt(id);return ownRules.has(s)?!missing(s).length&&(s!=='identity'||orderOk()):base(id);});
 wrap('pageRequirementMessage',(base,id)=>{const s=sectionAt(id),m=ownRules.has(s)?missing(s):[];return m.length?'Please answer before continuing: '+m.map(q=>'"'+short(q.text,90)+'"').join(', '):base(id);});
 wrap('enforceIdentityOrder',base=>{if(ID_CURRENT&&ID_TARGET&&unordered()){IDENTITY_ORDER_NOTE='';return;}base();});

 /* ---- the guided (one question at a time) flow ---- */
 const openExtras=(s,index)=>{
  openFocusMode(titleOf(s),extrasOf(s),'renderLiveExtras',null,()=>baseFinish(pageOf(s)),{flowKey:pageOf(s)});
  if(index>0){GUIDED_MODAL.index=index;renderGuidedModal();}
 };
 const baseFinish=window.finishGuidedSection;
 window.finishGuidedSection=id=>{
  const s=sectionAt(id),more=hostedExtras(s);
  if(!more.length||missing(s).some(q=>baseQ.has(path(s,q.question)))||(s==='identity'&&!orderOk()))return baseFinish(id);
  openExtras(s,0);return true;
 };
 wrap('openGuidedSection',(base,id)=>newSections.includes(sectionAt(id))?openExtras(sectionAt(id),0):base(id));
 wrap('openGuidedRequirementCard',(base,pageId)=>{
  const s=sectionAt(pageId),first=ownRules.has(s)?missing(s)[0]:null;if(!first)return base(pageId);
  const id=promptId(s,first.question),jump=()=>{const i=GUIDED_MODAL?GUIDED_MODAL.prompts.findIndex(p=>p.id===id):-1;if(i>0){GUIDED_MODAL.index=i;renderGuidedModal();}};
  if(s==='discovery'){openDiscoveryFlowAt(first.question==='focus'||first.question==='needs'?first.question:DISCOVERY_PROMPTS_OPEN.some(p=>p.id===id)?'starting':'deeper');if(GUIDED_MODAL&&GUIDED_MODAL.mode==='focus'&&!GUIDED_MODAL.customRender)jump();}
  else if(hostedExtras(s).some(p=>p.id===id))openExtras(s,hostedExtras(s).findIndex(p=>p.id===id));
  else if(s==='data-foundations'&&first.question==='quantity')openDfMappingFocusMode();
  else{openGuidedSection(s);if(s==='identity')jump();if(s==='strategy-adoption'){if(first.question==='ai-picks'){GUIDED_MODAL.index=GUIDED_MODAL.prompts.length-1;renderGuidedModal();}else jump();}}
  guidedModalSetError(pageRequirementMessage(pageId));
 });
 // a retired question's step is skipped
 const skip=(name,s)=>{window[name]=()=>window.finishGuidedSection(s);};
 if(isRetired('data-foundations','tracked'))skip('openDfSwipeMode','data-foundations');
 if(isRetired('segmentation','prioritized'))skip('openSegSwipeMode','segmentation');
 if(!IDENTITY_PROMPTS.length)skip('openIdentityFocusMode','identity');
 if(isRetired('governance','status'))skip('openGovSwipeMode','governance');
 if(isRetired('roles','owners'))skip('openRolesFocusMode','roles');
 const discoverySteps=[['focus',()=>!isRetired('discovery','focus'),next=>openDiscoveryFocusModal(next)],['needs',()=>!isRetired('discovery','needs'),next=>openNeedsSwipeMode({flowKey:'discovery',onComplete:next})],
  ['starting',()=>getOrderedOpenPrompts().length>0,next=>openFocusMode('A few starting questions',getOrderedOpenPrompts(),'renderDiscovery',null,next,{flowKey:'discovery'})],
  ['deeper',()=>DISCOVERY_PROMPTS_POKE.length>0,next=>openFocusMode('Digging a bit deeper',DISCOVERY_PROMPTS_POKE,'renderDiscovery',null,next,{flowKey:'discovery'})]];
 if(!discoverySteps.every(s=>s[1]())){
  const run=i=>{while(i<discoverySteps.length&&!discoverySteps[i][1]())i++;if(i===discoverySteps.length)return window.finishGuidedSection('discovery');return discoverySteps[i][2](()=>run(i+1));};
  window.openDiscoveryFlowAt=step=>run(Math.max(0,discoverySteps.findIndex(s=>s[0]===step)));
 }

 /* ---- titles of the guided flow ---- */
 const modalTitles=new Map();
 for(const s of changedTitles)if(s!=='discovery')modalTitles.set(baseSections.get(s).title,newTitle(s));
 for(const [title,k] of [["Where's your focus?",'discovery.focus'],["What's really driving this",'discovery.needs'],['What you track','data-foundations.tracked'],['Priority to rebuild','segmentation.prioritized'],['Sort each control','governance.status'],['Roles & Stakeholders','roles.owners']])if(newText(k)!==null)modalTitles.set(title,newText(k));
 for(const name of ['openFocusMode','openSwipeMode'])wrap(name,(base,title,list,...rest)=>{
  if(isRetired('strategy-adoption','ai-picks'))list=list.filter(p=>p!==AI_CAPABILITY_PROMPT);
  if(name==='openFocusMode'&&!list.length)return rest[2]&&rest[2]();
  return base(modalTitles.get(title)||title,list,...rest);
 });

 /* ---- the answers sent to the API ---- */
 const baseKeyFor=keyFor;
 keyFor=(q,v)=>{
  if((q.options||[]).some(o=>o.key===v))return v;
  const known=builtInKey.get(q.question),key=known&&known.get(norm(v));
  if(key)return (q.options||[]).some(o=>o.key===key)?key:null; // never another option that now has this text
  return baseKeyFor(q,v);
 };
 const baseCollect=collect;
 collect=()=>{
  const {answers,problems}=baseCollect(),added=k=>k.includes('.live_');
  const kept=answers.filter(a=>!isRetired(a.section,a.question));
  for(const p of extraById.values()){
   const v=[...(DISC.answers[p.id]||[])];
   kept.push({section:p.section,question:p.question,value:p.text?v.map(t=>t.trim()).filter(Boolean):v});
  }
  return {answers:kept,problems:problems.filter(m=>!added(m)&&!retired.has(m.split(':')[0]))};
 };
 const isOffered=keepSaving();

 for(const draw of [renderOverview,renderDiscovery,dfRenderSteps,dfRender,renderSegmentation,renderIdentity,renderGovernance,renderRoles,renderStrategyAdoption,renderLiveExtras,renderSummary,setContinueLabels])attempt(draw.name||'a part of the page',draw);
}

if(LIVE&&LIVE.preview){draftPreview();}
if(LIVE&&BASELINE){
 try{applyLiveQuestions();}
 catch(err){console.error('The live questions could not be shown',err);}
}
}
