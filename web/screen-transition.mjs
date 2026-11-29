// Presentation timing only. Readiness always comes from completed native frames.
export class ScreenTransition {
 constructor(art){this.art=art;this.version=0;this.active=false;this.revealing=false;this.opaque=false;this.loading=false;this.started=0;this.covered=Promise.resolve();this.timeScale=0.4;this.element=document.createElement('div');this.element.id='screen-transition';this.element.hidden=true;this.element.setAttribute('aria-hidden','true');this.canvas=document.createElement('canvas');this.element.append(this.canvas);document.body.append(this.element);}
 cover({instant=false,loading=false,from=0,duration=240}={}){
  duration=Math.max(80,Math.round(duration*this.timeScale));
  // A frontend panel can hand its already covered screen to a native route.
  // Reusing completed opacity avoids a second artificial wait; destination
  // readiness still belongs to that route, never this presentation timer.
  const reuse=this.active&&this.opaque&&!this.revealing,version=++this.version,wasActive=this.active;
  this.active=true;this.revealing=false;this.opaque=reuse;this.loading=loading;this.started=performance.now();this.loadingPaintKey='';this.element.hidden=false;this.duration=duration;this.element.style.transitionDuration=duration+'ms';this.element.classList.toggle('instant',instant);
  if(!wasActive&&!instant){this.element.style.opacity=String(Math.max(0,Math.min(1,from)));this.element.getBoundingClientRect();}this.element.style.opacity='1';
  if(reuse){this.element.classList.remove('instant');this.covered=Promise.resolve();}
  else this.covered=new Promise(resolve=>setTimeout(()=>{if(version===this.version){this.opaque=true;this.element.classList.remove('instant');}resolve();},instant?0:duration+5));
  return this.covered;
 }
 async reveal(){if(!this.active||this.revealing)return;this.revealing=true;const version=++this.version;await this.covered;if(version!==this.version)return;await new Promise(resolve=>requestAnimationFrame(resolve));if(version!==this.version)return;this.loading=false;this.element.classList.remove('instant');const out=Math.max(80,Math.round(this.duration));this.element.style.transitionDuration=out+'ms';this.element.style.opacity='0';setTimeout(()=>{if(version===this.version){this.active=false;this.revealing=false;this.element.hidden=true;}},out+25);}
 paint(now){if(!this.active||!this.loading||now-this.started<350){this.canvas.hidden=true;return;}this.canvas.hidden=false;const d=Math.min(globalThis.devicePixelRatio||1,3),w=160,h=32,dots='.'.repeat(1+Math.floor((now-this.started)/220)%3),key=[d,dots,this.art.language?.revision].join(':');if(key===this.loadingPaintKey)return;this.loadingPaintKey=key;this.canvas.width=w*d;this.canvas.height=h*d;const c=this.canvas.getContext('2d');c.scale(d,d);c.imageSmoothingEnabled=false;this.art.text(c,'LOADING'+dots,w/2,8,{align:'center',shadow:true,scale:1.5});}
 debug(){return {active:this.active,loading:this.loading};}
}
