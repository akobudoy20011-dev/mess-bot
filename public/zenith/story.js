(() => {
 let recipientName="baby";
 const personal=v=>typeof v==="string"?v.replace(/\bbaby\b/gi,recipientName):v;
 const safeMediaUrl=v=>typeof v==="string"&&(/^https:\/\//i.test(v)||/^\/api\/zenith\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v));
 const text=(n,v)=>{if(n&&typeof v==="string")n.textContent=personal(v);};
 const node=(tag,cls,value)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(typeof value==="string")n.textContent=personal(value);return n;};
 const heading=(n,v)=>{if(!n||typeof v!=="string")return;n.replaceChildren();v.split("\n").forEach((p,i)=>{if(i)n.append(document.createElement("br"));n.append(document.createTextNode(p));});};

 const SCENE_NODES={hero:"header.hero",intro:".intro",world:"#world",gallery:"#gallery",chapters:"#chapters",letter:"#letter",stars:"#stars",openWhen:"#openWhen",surprise:"#surprise",reasons:"#reasons",secret:"#secret",ending:".ending",footer:".footer"};
 function setupGuidedReveal(config={}){
  const body=document.body;if(!body||body.dataset.zenithRevealReady==="1")return;
  body.dataset.zenithRevealReady="1";
  const order=Array.isArray(config.sceneOrder)?config.sceneOrder:[];
  const keys=[...new Set([...order,...Object.keys(SCENE_NODES)])].filter(key=>SCENE_NODES[key]);
  const hidden=new Set(Array.isArray(config.hiddenScenes)?config.hiddenScenes:[]);
  const scenes=keys.map(key=>({key,node:document.querySelector(SCENE_NODES[key])})).filter(x=>x.node&&!hidden.has(x.key));
  hidden.forEach(key=>{const node=document.querySelector(SCENE_NODES[key]);if(node){node.hidden=true;node.setAttribute("aria-hidden","true");}});
  const backTop=document.getElementById("backTop");
  if(backTop&&scenes.length){const fragment=document.createDocumentFragment();scenes.forEach(x=>fragment.append(x.node));body.insertBefore(fragment,backTop);}
  if(!scenes.length)return;
  body.classList.add("story-sequenced");
  const reduced=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mode=["guided","tap","hold","choice"].includes(config.mode)?config.mode:"guided";
  const effect=["fade","rise","zoom","blur"].includes(config.effect)?config.effect:"fade";
  const duration=Math.max(250,Math.min(1800,Number(config.duration)||700));
  const delay=Math.max(0,Math.min(800,Number(config.delay)||0));
  body.style.setProperty("--zenith-reveal-duration",duration+"ms");
  body.style.setProperty("--zenith-reveal-delay",delay+"ms");
  const itemSelector=".portal,.photo,.chapter,.letter,.star,.star-label,.reason,.open-when-card,.seal";
  const lockItems=scene=>{
   if(config.revealItems===false)return;
   scene.querySelectorAll(itemSelector).forEach(item=>{if(!item.classList.contains("story-item-revealed"))item.classList.add("story-item-locked");});
  };
  scenes.forEach(({node},index)=>{
   node.dataset.storyEffect=effect;
   if(index>0){node.classList.add("story-scene-locked");node.setAttribute("aria-hidden","true");node.inert=true;}
   lockItems(node);
  });
  const revealScene=(index,shouldScroll=true)=>{
   const entry=scenes[index];if(!entry)return;
   entry.node.classList.remove("story-scene-locked");entry.node.classList.add("story-scene-visible");
   entry.node.removeAttribute("aria-hidden");entry.node.inert=false;
   if(shouldScroll)entry.node.scrollIntoView({behavior:reduced?"auto":"smooth",block:"start"});
  };
  const controls=[];
  const advance=(index)=>{
   const scene=scenes[index]?.node;if(!scene)return;
   const nextItem=config.revealItems===false?null:scene.querySelector(itemSelector+".story-item-locked");
   if(nextItem){
    nextItem.classList.remove("story-item-locked");nextItem.classList.add("story-item-revealed");
    nextItem.setAttribute("aria-label",nextItem.getAttribute("aria-label")||"Revealed story moment");
    nextItem.scrollIntoView({behavior:reduced?"auto":"smooth",block:"nearest"});
    const remaining=scene.querySelectorAll(itemSelector+".story-item-locked").length;
    const button=controls[index];if(button)button.textContent=remaining?"Reveal the next moment":"Continue the story";
    return;
   }
   if(index<scenes.length-1)revealScene(index+1,true);
   else{
    const button=controls[index];if(button){button.textContent="You've reached the end";button.disabled=true;}
   }
  };
  scenes.forEach(({node},index)=>{
   const wrap=document.createElement("div");wrap.className="story-next-wrap";
   const button=document.createElement("button");button.type="button";button.className="story-next";
   const initialLabel=config.revealItems!==false&&node.querySelector(itemSelector)?"Reveal the first moment":"Continue the story";
   const labelForMode=()=>mode==="hold"?"Hold to reveal":mode==="tap"?"Tap to reveal":mode==="choice"?"Choose to reveal":initialLabel;
   button.textContent=labelForMode();
   button.setAttribute("aria-label","Continue the ZENITH story");
   if(mode!=="hold")button.addEventListener("click",()=>advance(index));
   if(mode==="hold"){
    let timer=null;
    const refreshLabel=()=>{button.textContent=node.querySelector(itemSelector+".story-item-locked")?"Hold to reveal the next moment":"Hold to continue";};
    const stop=()=>{if(timer!==null){clearTimeout(timer);timer=null;refreshLabel();}};
    const start=()=>{if(timer!==null)clearTimeout(timer);button.textContent="Keep holding…";timer=window.setTimeout(()=>{timer=null;advance(index);refreshLabel();},850);};
    button.addEventListener("pointerdown",start);button.addEventListener("pointerup",stop);button.addEventListener("pointerleave",stop);button.addEventListener("pointercancel",stop);
    button.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();advance(index);refreshLabel();}});
    button.addEventListener("click",event=>event.preventDefault());
   }
   wrap.append(button);node.append(wrap);controls[index]=button;
  });
  revealScene(0,false);
  document.addEventListener("click",event=>{
   const link=event.target.closest?.('a[href^="#"]');if(!link)return;
   const id=link.getAttribute("href").slice(1);if(!id)return;
   const destination=document.getElementById(id);if(!destination)return;
   const index=scenes.findIndex(x=>x.node===destination||x.node.contains(destination));if(index<0)return;
   if(scenes[index].node.classList.contains("story-scene-locked")){
    event.preventDefault();revealScene(index,true);history.replaceState(null,"","#"+id);
   }
  });
 }
 function apply(s){
  if(!s||typeof s!=="object")return;recipientName=String(s.recipient||"baby").trim()||"baby";document.title=personal(s.siteTitle||document.title);
  const vars={bg:"--bg",wine:"--wine",gold:"--gold",cream:"--cream",rose:"--rose"};for(const [k,v]of Object.entries(vars))if(/^#[0-9a-f]{6}$/i.test(s.theme?.[k]||""))document.documentElement.style.setProperty(v,s.theme[k]);
  const nav=document.querySelector("nav");text(nav?.children[0],s.brand);text(nav?.children[1],s.monthsaryLabel);
  const gate=document.querySelector("#introGate");text(gate?.querySelector(".eyebrow"),s.gateEyebrow);text(gate?.querySelector("p"),s.gateMessage);
  const hero=document.querySelector(".hero");text(hero?.querySelector(".eyebrow"),s.heroEyebrow);const h=hero?.querySelector("h1");if(h)h.replaceChildren(document.createTextNode(personal(s.heroTitle||"")),document.createElement("br"),node("em","",s.heroAccent||""));text(hero?.querySelector("p"),s.heroCopy);text(hero?.querySelector(".meta"),s.monthsaryLabel);
  const intro=document.querySelector(".intro");text(intro?.querySelector(".eyebrow"),s.introEyebrow);heading(intro?.querySelector("h2"),s.introTitle);text(intro?.querySelector("p"),s.introCopy);
  const world=document.querySelector("#world");heading(world?.querySelector(".heading"),s.portalHeading);text(world?.querySelector(".sub"),s.portalSubtitle);const portals=world?.querySelector(".portals");if(portals&&Array.isArray(s.portals)){portals.replaceChildren();s.portals.forEach((p,i)=>{const a=node("a","portal");a.href=/^#[a-z][a-z0-9_-]{0,40}$/i.test(p.target||"")?p.target:"#gallery";a.append(node("small","","PORTAL "+(p.number||String(i+1).padStart(2,"0"))),node("h3","",p.title),node("p","",p.description));portals.append(a);});}
  const gallery=document.querySelector("#gallery");heading(gallery?.querySelector(".heading"),s.galleryHeading);text(gallery?.querySelector(".sub"),s.gallerySubtitle);const grid=gallery?.querySelector(".gallery");if(grid&&Array.isArray(s.memories)){grid.replaceChildren();s.memories.forEach(m=>{const card=node("div","photo"),inner=node("div");if(safeMediaUrl(m.imageUrl)){const img=node("img");img.src=m.imageUrl;img.alt=m.title||"Memory";img.loading="lazy";img.referrerPolicy="no-referrer";img.style.cssText="width:100%;height:100%;object-fit:cover;position:absolute;inset:0";card.style.cssText="position:relative;overflow:hidden";inner.style.cssText="position:relative;z-index:1;text-shadow:0 2px 12px #000";card.append(img);}inner.append(node("span","",m.title),node("small","",m.caption));if(m.date)inner.append(node("small","",m.date));card.append(inner);if(safeMediaUrl(m.audioUrl)){const audio=node("audio");audio.controls=true;audio.preload="none";audio.src=m.audioUrl;audio.setAttribute("aria-label","Audio memory: "+(m.title||"memory"));card.append(audio);}grid.append(card);});}
  const timeline=document.querySelector("#chapters");heading(timeline?.querySelector(".heading"),s.timelineHeading);text(timeline?.querySelector(".sub"),s.timelineSubtitle);const chapters=timeline?.querySelector(".chapters");if(chapters&&Array.isArray(s.chapters)){chapters.replaceChildren();s.chapters.forEach((c,i)=>{const card=node("div","chapter");card.append(node("b","",c.number||String(i+1).padStart(2,"0")),node("span","",c.title),node("small","",c.description+(c.date?" · "+c.date:"")));if(safeMediaUrl(c.audioUrl)){const audio=node("audio");audio.controls=true;audio.preload="none";audio.src=c.audioUrl;audio.setAttribute("aria-label","Audio for "+(c.title||"this chapter"));audio.style.cssText="display:block;width:100%;margin-top:12px";card.append(audio);}chapters.append(card);});}
  const letter=document.querySelector("#letter");text(letter?.querySelector(".eyebrow"),s.letterEyebrow);heading(letter?.querySelector(".heading"),s.letterHeading);const article=letter?.querySelector(".letter");if(article)article.replaceChildren(node("div","eyebrow",s.letterEyebrow),node("h3","",s.letterTo),node("p","",s.letterBody),node("div","",s.letterClosing));
  const constellation=document.querySelector("#stars");heading(constellation?.querySelector(".heading"),s.constellationHeading);text(constellation?.querySelector(".sub"),s.constellationSubtitle);const field=constellation?.querySelector(".stars");if(field&&Array.isArray(s.stars)){field.replaceChildren();s.stars.forEach(st=>{const x=Math.max(3,Math.min(97,Number(st.x)||50)),y=Math.max(3,Math.min(97,Number(st.y)||50));const b=node("button","star");b.type="button";b.style.left=x+"%";b.style.top=y+"%";b.setAttribute("aria-label",st.label||st.title||"Reveal a note");b.addEventListener("click",()=>text(constellation.querySelector(".note"),(st.title||"")+" — "+(st.message||"")));field.append(b);const label=node("span","star-label",st.label);label.style.left=Math.max(1,x-11)+"%";label.style.top=Math.max(1,y-12)+"%";field.append(label);});}text(constellation?.querySelector(".note"),"Choose a star to reveal its message.");
  const openWhen=document.querySelector("#openWhen");text(openWhen?.querySelector("#openWhenHeading"),s.openWhenHeading);text(openWhen?.querySelector("#openWhenSubtitle"),s.openWhenSubtitle);const openGrid=openWhen?.querySelector("#openWhenGrid");if(openGrid&&Array.isArray(s.openWhenLetters)){openGrid.replaceChildren();s.openWhenLetters.forEach(letter=>{const card=node("button","open-when-card");card.type="button";card.setAttribute("aria-expanded","false");card.append(node("b","",letter.title),node("span","",letter.prompt),node("span","open-when-message",letter.message));card.addEventListener("click",()=>card.setAttribute("aria-expanded",String(card.getAttribute("aria-expanded")!=="true")));openGrid.append(card);});}text(openWhen?.querySelector("#scratchHeading"),s.scratchHeading);text(openWhen?.querySelector("#scratchSubtitle"),s.scratchSubtitle);text(openWhen?.querySelector("#scratchReveal"),s.scratchReveal);
  const surprise=document.querySelector("#surprise");text(surprise?.querySelector("#surpriseHeading"),s.surpriseHeading);text(surprise?.querySelector("#surpriseButton"),s.surpriseButtonLabel);window.zenithSurprises=Array.isArray(s.surprises)?s.surprises.filter(v=>typeof v==="string"&&v.trim()):[];window.zenithCountdownDate=s.countdownDate||"";text(surprise?.querySelector("#countdownHeading"),s.countdownHeading);const countdown=surprise?.querySelector("#storyCountdown");if(countdown){const target=Date.parse(window.zenithCountdownDate);countdown.replaceChildren();if(Number.isFinite(target)&&target>Date.now())countdown.classList.remove("hidden");else countdown.classList.add("hidden");}
  const reasons=document.querySelector("#reasons");heading(reasons?.querySelector(".heading"),s.reasonsHeading);const rg=reasons?.querySelector(".reasons");if(rg&&Array.isArray(s.reasons)){rg.replaceChildren();s.reasons.forEach((r,i)=>{const card=node("div","reason");card.append(node("b","",String(i+1).padStart(2,"0")),document.createTextNode(r));rg.append(card);});}
  const secret=document.querySelector("#secret");text(secret?.querySelector(".eyebrow"),s.secretEyebrow);heading(secret?.querySelector(".heading"),s.secretHeading);text(secret?.querySelector(".sub"),s.secretSubtitle);text(secret?.querySelector("#secretNote p"),s.secretMessage);
  const ending=document.querySelector(".ending");text(ending?.querySelector(".eyebrow"),s.endingEyebrow);const eh=ending?.querySelector("h2");if(eh)eh.replaceChildren(document.createTextNode(personal(s.endingTitle||"")),document.createElement("br"),node("em","",s.endingAccent||""));text(ending?.querySelector("p"),s.endingCopy);text(document.querySelector(".footer"),s.footer);
  if(ending){
   let interactive=ending.querySelector(".ending-interactive");
   if(!interactive){interactive=node("div","ending-interactive");ending.querySelector("div")?.append(interactive);}
   interactive.replaceChildren();
   if(s.endingQuestion)interactive.append(node("p","ending-question",s.endingQuestion));
   if(Array.isArray(s.endingChoices))s.endingChoices.forEach(choice=>{
    const button=node("button","ending-choice",choice.label||"Choose this");button.type="button";button.setAttribute("aria-expanded","false");
    const answer=node("span","ending-choice-message",choice.message||"");
    button.addEventListener("click",()=>{const open=button.getAttribute("aria-expanded")!=="true";button.setAttribute("aria-expanded",String(open));answer.classList.toggle("open",open);});
    interactive.append(button,answer);
   });
   if(safeMediaUrl(s.endingVoiceUrl)){const audio=node("audio");audio.controls=true;audio.preload="none";audio.src=s.endingVoiceUrl;audio.setAttribute("aria-label","A personal voice message");interactive.append(audio);}
  }
  window.zenithRevealConfig={mode:s.revealMode||"guided",effect:s.revealEffect||"fade",duration:s.revealDuration,delay:s.revealDelay,revealItems:s.revealItems!==false,sceneOrder:Array.isArray(s.sceneOrder)?s.sceneOrder:[],hiddenScenes:Array.isArray(s.hiddenScenes)?s.hiddenScenes:[]};
  setupGuidedReveal(window.zenithRevealConfig);
  const audio=document.querySelector("#zenithMusic");if(safeMediaUrl(s.backgroundMusicUrl)){const a=audio||node("audio");a.id="zenithMusic";a.controls=true;a.preload="none";a.src=s.backgroundMusicUrl;a.setAttribute("aria-label","Love Story background music");a.style.cssText="position:fixed;bottom:14px;right:14px;z-index:8;width:min(280px,calc(100vw - 28px));opacity:.88";if(!audio)document.body.append(a);}else audio?.remove();
 }
 const pathParts=location.pathname.split("/").filter(Boolean);const profileSlug=pathParts.length===2&&pathParts[0].toLowerCase()==="zenith"?pathParts[1]:"";const previewToken=new URLSearchParams(location.search).get("preview");const storyEndpoint=profileSlug?"/api/zenith/story/"+encodeURIComponent(profileSlug):"/api/zenith/story";const query=previewToken?"?preview="+encodeURIComponent(previewToken):"";
 fetch(storyEndpoint+query,{cache:"no-store"}).then(r=>r.ok?r.json():Promise.reject()).then(p=>{if(p?.ok&&p.story)apply(p.story);else setupGuidedReveal({mode:"guided",effect:"fade",duration:700,delay:0,revealItems:true});}).catch(()=>setupGuidedReveal({mode:"guided",effect:"fade",revealItems:true}));
})();
