import {MapGestures,placementEdgeVelocity} from './gestures.mjs?v=20261113-feedback';
import {bindMapInput} from './map-input.mjs?v=20261113-feedback';
import {OrderInput} from './order-input.mjs?v=20261113-feedback';
import {PlacementMode,placementWorldToScreen} from './placement-mode.mjs?v=20261113-feedback';
import {PanInertia} from './pan-inertia.mjs?v=20261113-feedback';
import {NativeArt} from './native-ui.mjs?v=20261123-support';
import {GameInterface} from './game-ui.mjs?v=20261123-install-first';
import {validHouse,validMission} from './campaign-state.mjs';
import {contextAction} from './context-action.mjs?v=20261113-feedback';
import {OrderFeedback} from './order-feedback.mjs?v=20261113-feedback';
import {NativeAudioBridge} from './native-audio.mjs?v=20261113-feedback';
import {AudioSettings} from './audio-settings.mjs?v=20261113-feedback';
import {browserFeatures,isAppleMobile} from './browser-features.mjs?v=20261123-install-first';
import {localDiagnostics} from './install-gate.mjs?v=20261123-install-first';
import {bindAppViewport,showFullscreenControl} from './viewport.mjs?v=20261123-map-safe-area';

// The original SDL host names its engine. Keep the game's public page title
// independent of that host metadata, including later pause/stop title writes.
const PAGE_TITLE='Dune - The Battle for Arrakis';
const pageTitleElement=document.querySelector('title');
document.title=PAGE_TITLE;
if(pageTitleElement)new MutationObserver(()=>{if(document.title!==PAGE_TITLE)document.title=PAGE_TITLE;}).observe(pageTitleElement,{childList:true,characterData:true,subtree:true});

// Input and presentation only. The original Sega handlers decide every game action.
const canvas=document.getElementById('canvas');
const actionPanel=document.getElementById('context-actions');
const actionButton=document.getElementById('native-action');
const targetConfirm=document.getElementById('target-confirm'),targetCancel=document.getElementById('target-cancel');
const menuButton=document.getElementById('native-menu');
const fullscreenButton=document.getElementById('global-fullscreen');
const status=document.getElementById('status');
const startup=window.duneStartup;
const SAVE_KEY='dune-original-aot-state-v2';
const params=new URLSearchParams(location.search),{qa:qaMode,legacy:legacyMode,inputcheck:inputCheckMode}=localDiagnostics(new URL(location.href));
let gameUI=null,art=null,enginePromise=null,resolveEngine,rejectEngine,actionView=null;
function browserStorage(){try{return qaMode?sessionStorage:localStorage;}catch{return {getItem:()=>null,setItem:()=>{throw Error('Хранилище браузера недоступно');}};}}
let mapInput=null,inputCheck=null,lastMapTap=null,latestCamera={};
let started=false,ready=false,bootstrapPaused=false,messageTimer,lastSize='',queuedResize=false;
let mapHudTopInset=0,lastMapHudTopRatio=0;
let lastGesture='idle',lastEdgeTime=0,latestActions={},lastActionKind='',lastCanvasVisible=null;
let panMayCoast=false,inertialCameraHeld=false,pendingReadyYard=null,lastPointerPoint=null,lastPointerKind=initialPointerKind(),targetConfirmView=null,targetCancelView=null;
// Playable map field border: measure the real map rectangle once, then mask
// everything outside it black and draw a straight two-pixel white edge.
let mapBorder=null,mapBorderKey='';
const mapBorderCanvas=document.createElement('canvas');mapBorderCanvas.id='map-border';mapBorderCanvas.setAttribute('aria-hidden','true');mapBorderCanvas.style.cssText='position:fixed;inset:0;z-index:4;pointer-events:none;display:none';document.body.append(mapBorderCanvas);
function measureMapBorder(){
 if(mapBorder||!ready)return;
 const c0=nativeJSON('_dune_web_camera_debug');if(!c0.map)return;
 if(!Module._dune_web_begin?.(innerWidth/2,innerHeight/2))return;
 try{
  Module._dune_web_pan?.(1e7,1e7);const cMin=nativeJSON('_dune_web_camera_debug');
  Module._dune_web_pan?.(-2e7,-2e7);const cMax=nativeJSON('_dune_web_camera_debug');
  const scale=c0.scale||1;
  Module._dune_web_pan?.(-(c0.left-cMax.left)*(c0.cssWidth/(c0.outputWidth||c0.cssWidth||1))*scale,-(c0.top-cMax.top)*(c0.cssHeight/(c0.outputHeight||c0.cssHeight||1))*scale);
  const back=nativeJSON('_dune_web_camera_debug');
  if(Math.abs(back.left-c0.left)>1||Math.abs(back.top-c0.top)>1)return;
  const mx=160,my=112;
  mapBorder={left:cMin.cameraX+mx,right:cMax.cameraX-mx+320,top:cMin.cameraY+my,bottom:cMax.cameraY-my+224};
  console.log('[map] border',JSON.stringify(mapBorder));
 }catch{mapBorder=null;}finally{Module._dune_web_end?.();}
}
function drawMapBorder(camera){
 const active=!!mapBorder&&!!camera.map&&gameUI?.displayed==='map'&&!gameUI?.capturesInput&&gameUI?.view==='native';
 if(!active){if(mapBorderCanvas.style.display!=='none')mapBorderCanvas.style.display='none';return;}
 const dpr=Math.min(devicePixelRatio||1,3),w=innerWidth,h=innerHeight;
 const key=[dpr,w,h,camera.left,camera.top,camera.scale,mapBorder.left,mapBorder.right,mapBorder.top,mapBorder.bottom].join(':');
 if(key===mapBorderKey&&mapBorderCanvas.style.display==='block')return;mapBorderKey=key;
 if(mapBorderCanvas.width!==w*dpr){mapBorderCanvas.width=w*dpr;mapBorderCanvas.height=h*dpr;}
 const x=mapBorderCanvas.getContext('2d');x.setTransform(dpr,0,0,dpr,0,0);x.clearRect(0,0,w,h);
 x.fillStyle='#000';x.fillRect(0,0,w,h);
 const l=(mapBorder.left-camera.left)*camera.scale,r=(mapBorder.right-camera.left)*camera.scale,t=(mapBorder.top-camera.top)*camera.scale,b=(mapBorder.bottom-camera.top)*camera.scale;
 x.clearRect(Math.max(0,l),Math.max(0,t),Math.max(0,Math.min(w,r)-Math.max(0,l)),Math.max(0,Math.min(h,b)-Math.max(0,t)));
 x.fillStyle='#fff';
 if(l>=0&&l<w)x.fillRect(Math.floor(l),0,2,h);if(r>0&&r<=w)x.fillRect(Math.ceil(r)-2,0,2,h);
 if(t>=0&&t<h)x.fillRect(0,Math.floor(t),w,2);if(b>0&&b<=h)x.fillRect(0,Math.ceil(b)-2,w,2);
 mapBorderCanvas.style.display='block';
}
function effectivePointerKind(kind){return qaMode&&params.get('pointer')==='touch'?'touch':kind;}
function initialPointerKind(){return window.matchMedia?.('(pointer: coarse)').matches?'touch':'mouse';}
const panInertia=new PanInertia();
const counters={taps:0,selectRequests:0,commandRequests:0,panEvents:0,zooms:0,placementDrags:0,edgePans:0,clearRequests:0,bRequests:0};
const orderFeedback=new OrderFeedback({canvas,anchoredSpecial:!legacyMode});
// Read-only handle for visual regression/diagnostic screenshots (no game input).
window.__DUNE_ORDER_FEEDBACK__=orderFeedback;
const platform=browserFeatures();
const fullscreenDisplay=window.matchMedia?.('(display-mode: fullscreen)');
function syncFullscreenControl(){const visible=!!art?.ready&&showFullscreenControl({state:platform.snapshot(),displayFullscreen:!!fullscreenDisplay?.matches}),mode=visible?'visible':'hidden';if(fullscreenButton.hidden===visible)fullscreenButton.hidden=!visible;if(document.body.dataset.fullscreenControl!==mode)document.body.dataset.fullscreenControl=mode;}
const local=e=>{const r=canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
function resumeAudio(){nativeAudio.resume({trusted:globalThis.navigator?.userActivation?.isActive!==false});}
function tell(text){document.getElementById('message').textContent=text;clearTimeout(messageTimer);messageTimer=setTimeout(()=>{document.getElementById('message').textContent='';},2500);}
function nativeJSON(name,...args){try{return ready&&Module[name]?JSON.parse(Module.UTF8ToString(Module[name](...args))):{};}catch{return {};}}
function query(x,y){return ready&&!gameUI?.capturesInput?(Module._dune_web_gesture_query?.(x,y)??0):0;}
function resizeGame(){
 if(queuedResize)return;
 queuedResize=true;
 requestAnimationFrame(()=>{
  queuedResize=false;
  if(!ready)return;
  const rect=canvas.getBoundingClientRect(),width=Math.round(rect.width),height=Math.round(rect.height);
  if(!width||!height)return;
  const key=width+':'+height,hudTopRatio=mapHudTopInset/rect.height;
  if(key!==lastSize){
   cancelGesture();
   lastSize=key;
   Module._dune_web_resize?.(width,height);
  }
  if(hudTopRatio!==lastMapHudTopRatio){
   lastMapHudTopRatio=hudTopRatio;
   Module._dune_web_set_map_hud_top?.(hudTopRatio);
  }
 });
}
function stopPanMotion(){const held=inertialCameraHeld;panInertia.cancel();panMayCoast=false;inertialCameraHeld=false;if(held&&ready)Module._dune_web_end?.();return held;}
function cancelGesture(){pendingReadyYard=null;mapInput?.reset();gestures.cancel();orders.cancel();const ended=stopPanMotion();if(ready&&!ended)Module._dune_web_end?.();lastEdgeTime=0;}
function clearSelection(){if(!ready)return;cancelGesture();if(targetMode.active){targetMode.cancel('clear');pollState();return;}orderFeedback.clear();Module._dune_web_placement_cancel?.();counters.clearRequests++;Module._dune_web_clear_selection?.();pollState();}
function nativeAction(){if(!ready)return;const action=contextAction(latestActions);if(!action)return;cancelGesture();resumeAudio();counters.bRequests++;Module._dune_web_action_b?.();pollState();}
function beginPointer(id,p,kind){if(!ready||gameUI?.capturesInput)return false;kind=effectivePointerKind(kind);lastPointerPoint={...p};lastPointerKind=kind;stopPanMotion();panMayCoast=!gestures.points.size&&['touch','pen'].includes(kind);if(panMayCoast)panInertia.begin(kind,performance.now());orderFeedback.setPointerKind(kind);resumeAudio();if(query(p.x,p.y)===1)orderFeedback.aimAt(p.x,p.y);canvas.focus({preventScroll:true});if(!gestures.points.size)Module._dune_web_begin?.(p.x,p.y);gestures.down({id,...p,kind});return true;}
function endPointer(id,p){gestures.up({id,...p});if(query(p.x,p.y)===1)orderFeedback.releaseAim(p.x,p.y);else orderFeedback.releaseAim();if(!gestures.points.size&&!inertialCameraHeld)Module._dune_web_end?.();}
const orders=new OrderInput({
 readState:(x,y)=>{const hit=nativeJSON('_dune_web_target_screen',x,y);return {...hit.inputActor,target:hit.target,context:hit.context,capturesInput:!ready||!!gameUI?.capturesInput};},
 captureActor:()=>ready?(Module._dune_web_actor_capture?.()??0):0,
 select:selectMapObject,
 command:(x,y,token)=>{pendingReadyYard=null;counters.commandRequests++;return Module._dune_web_command_screen?.(x,y,token)??0;},
});
function screenWorld(x,y){
 if(!ready||Module._dune_web_gesture_query?.(x,y)!==1)return null;
 const wx=Module._dune_web_world_x?.(),wy=Module._dune_web_world_y?.();
 return Number.isFinite(wx)&&Number.isFinite(wy)?{x:Math.floor(wx/32)*32+16,y:Math.floor(wy/32)*32+16}:null;
}
function targetState(){return {map:!!latestCamera.map,blocked:!ready||!!gameUI?.capturesInput,placementActive:!!latestActions.placementActive,powerArmed:!!latestActions.special?.armed,runId:targetRunId,outcomeSeq:targetOutcomeSeq};}
let targetRunId='',targetOutcomeSeq=0;
function powerIdentity(s=latestActions){const p=s.selected;return p?.kind==='building'&&s.special?.armed?{pointer:p.pointer,id:p.id,owner:p.owner,type:p.type}:null;}
function samePower(a,b){return !!a&&!!b&&['pointer','id','owner','type'].every(k=>a[k]===b[k]);}
const targetMode=new PlacementMode({
 readState:targetState,screenToWorld:screenWorld,
 beginPlacement:(x,y,w)=>Module._dune_web_placement_begin_world?.(w.x,w.y)??0,
 movePlacement:(x,y)=>Module._dune_web_placement_move?.(x,y)??0,
 confirmPlacement:()=>Module._dune_web_placement_confirm?.()??0,
 cancelPlacement:()=>Module._dune_web_placement_cancel?.(),
 confirmPower:(x,y,identity,w)=>{const fresh=nativeJSON('_dune_web_actions_debug');if(!samePower(identity,powerIdentity(fresh)))return 0;const token=Module._dune_web_actor_capture?.();if(!token)return 0;counters.commandRequests++;return Module._dune_web_command_world?.(w.x,w.y,token)??0;},
 cancelPower:()=>Module._dune_web_clear_selection?.(),
 onChange:s=>{orderFeedback.setTargetPreview?.(s.active?s.target:null);renderTargetActions(s);},
});
function selectMapObject(x,y){
 const hit=nativeJSON('_dune_web_target_screen',x,y),previous=pendingReadyYard;pendingReadyYard=null;counters.selectRequests++;
 const result=Module._dune_web_select_screen?.(x,y)??0;
 if(result>0){pendingReadyYard=hit.context===1&&hit.target?.own&&hit.target.ready?{world:{x:(hit.tile%64)*32+16,y:Math.floor(hit.tile/64)*32+16},yard:hit.target.pointer,id:hit.target.id,waitPair:!!hit.inputActor?.powerArmed||!!hit.inputActor?.own&&hit.inputActor.kind==='unit'}:null;}
 if(!result&&previous&&hit.target?.ready&&hit.target.own&&hit.target.pointer===previous.yard&&hit.target.id===previous.id)pendingReadyYard=previous;
 return result;
}
function renderTargetActions(s=targetMode.snapshot()){
 const shown=s.active&&!gameUI?.capturesInput&&!!latestCamera.map;
 targetConfirm.hidden=!shown||lastPointerKind==='mouse';targetCancel.hidden=!shown;
 targetConfirm.disabled=!s.canConfirm;
 const label=s.mode==='power'?'ATTACK':'PLACE';
 targetConfirmView?.update(label,{disabled:!s.canConfirm,ariaLabel:label,tone:s.mode==='power'?'attack':'confirm'});
 if(shown){actionPanel.hidden=false;actionButton.hidden=true;}
 document.body.classList.toggle('targeting',shown);
}
function syncTargetMode(camera,campaign){
 latestCamera=camera;targetRunId=[campaign.houseId,campaign.mission,campaign.activeRunHouse,campaign.activeRunMission].join(':');targetOutcomeSeq=campaign.outcomeSeq||0;
 targetMode.sync(camera,targetState());
 if(pendingReadyYard&&!targetMode.active&&!gameUI?.capturesInput&&camera.map){
  const p=pendingReadyYard,a=latestActions.selected;
  if(!p.waitPair||!orders.snapshot().pending){
   const pt=placementWorldToScreen(p.world,camera);
   if(a?.kind==='building'&&a.pointer===p.yard&&a.id===p.id&&latestActions.readyYard&&pt){
    if(targetMode.beginPlacement(pt.x,pt.y)){pendingReadyYard=null;orders.cancel();if(lastPointerKind==='mouse'&&lastPointerPoint)targetMode.tap(lastPointerPoint.x,lastPointerPoint.y);}
   }else if(!latestActions.operation&&!latestActions.phase&&a?.kind==='building'&&a.pointer!==p.yard)pendingReadyYard=null;
  }
 }
 if(!targetMode.active&&!targetMode.powerPending&&latestActions.special?.armed&&!gameUI?.capturesInput&&camera.map){
  const id=powerIdentity(),r=canvas.getBoundingClientRect(),p=lastPointerPoint&&screenWorld(lastPointerPoint.x,lastPointerPoint.y)?lastPointerPoint:{x:r.width/2,y:r.height/2};
  if(id&&targetMode.beginPower(id,p.x,p.y))orders.cancel();
 }
 renderTargetActions();
}
function confirmTarget(){if(!ready||!targetMode.active)return;stopPanMotion();resumeAudio();targetMode.confirm();pollState();}
function cancelTarget(){if(!ready)return;cancelGesture();targetMode.cancel('reset');pollState();}
function mapTap(x,y,kind='mouse',button=0){
 if(!ready||gameUI?.capturesInput)return;
 counters.taps++;lastPointerKind=kind;lastPointerPoint={x,y};orderFeedback.setPointerKind(kind);orderFeedback.aimAt(x,y);resumeAudio();Module._dune_web_end?.();
 let result,intent;
 if(!legacyMode&&targetMode.active){const moved=targetMode.tap(x,y);if(kind==='mouse'&&button===0&&moved)confirmTarget();return;}
 if(legacyMode){orders.cancel();result=button===0?Module._dune_web_selection_tap_screen?.(x,y):0;intent='legacy';}
 else if(query(x,y)===2){pendingReadyYard=null;orders.cancel();result=button===0?Module._dune_web_select_screen?.(x,y):0;intent='native-ui';}
 else{result=orders.tap(x,y,kind,button);intent=orders.snapshot().lastAction;}
 if(inputCheckMode)lastMapTap={x,y,kind,button,intent,result:result??null};
 if(pendingReadyYard&&!pendingReadyYard.waitPair)orders.cancel();
 // A queue acceptance is not an attack/move decision. The read-only native
 // commit observer supplies its actual D4 action and target to pollState.
}
const gestures=new MapGestures({
  canPanAt:(x,y)=>query(x,y)===1,
  minimapStart:(x,y)=>ready&&Module._dune_web_minimap_begin?.(x,y),
  minimapMove:(x,y)=>Module._dune_web_minimap_move?.(x,y),
  tap:(x,y,kind)=>mapTap(x,y,effectivePointerKind(kind)),
  pan:(dx,dy)=>{if(!ready)return;if(panMayCoast&&gestures.mode==='pan')panInertia.sample(dx,dy,performance.now());orderFeedback.panAim();counters.panEvents++;Module._dune_web_pan?.(dx,dy);},
  panEnd:()=>{inertialCameraHeld=panMayCoast&&panInertia.release(performance.now());panMayCoast=false;},
  zoom:(factor,x,y)=>{if(!ready)return;orderFeedback.panAim();counters.zooms++;Module._dune_web_zoom?.(factor,x,y);},
  placementStart:(x,y)=>{if(!legacyMode)return false;const ok=ready&&(Module._dune_web_placement_begin?.(x,y)??0);if(ok)counters.placementDrags++;return !!ok;},
  placementMove:(x,y)=>Module._dune_web_placement_move?.(x,y),
  placementEnd:(x,y)=>Module._dune_web_placement_end?.(x,y),
  placementCancel:()=>Module._dune_web_placement_cancel?.(),
  state:mode=>{lastGesture=mode;if(['pan','pinch','place','minimap','blocked'].includes(mode)){pendingReadyYard=null;orders.cancel();}if(['pinch','place','minimap','blocked'].includes(mode))stopPanMotion();document.body.classList.toggle('dragging',mode==='pan');document.body.classList.toggle('placing',mode==='place');},
});
// One PointerEvent stream owns mouse/touch/pen before SDL sees compatibility
// mouse events. A click is committed only on the real pointer release.
mapInput=bindMapInput(canvas,{
  begin:beginPointer,move:(id,p)=>gestures.move({id,...p}),end:endPointer,
  cancel:cancelGesture,hover:(p,kind)=>{kind=effectivePointerKind(kind);lastPointerPoint={...p};lastPointerKind=kind;orderFeedback.setPointerKind(kind);if(targetMode.active){if(kind==='mouse')targetMode.tap(p.x,p.y);}else if(query(p.x,p.y)===1)orderFeedback.aimAt(p.x,p.y);},position:local,
  command:(p,kind)=>mapTap(p.x,p.y,kind,2),
});
canvas.addEventListener('wheel',e=>{stop(e);stopPanMotion();const p=local(e);if(query(p.x,p.y)!==1||gestures.points.size)return;pendingReadyYard=null;orders.cancel();const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1;const factor=Math.exp(-Math.max(-240,Math.min(240,e.deltaY*unit))*(e.ctrlKey?.006:.002));orderFeedback.panAim();counters.zooms++;Module._dune_web_zoom?.(factor,p.x,p.y);orderFeedback.releaseAim(p.x,p.y);},{capture:true,passive:false});
window.addEventListener('pointerdown',stopPanMotion,{capture:true,passive:true});

function bindButton(button,action){
  // Standard HTML click owns the action. Keep NativeArt's same-element visual
  // listeners and browser click synthesis; stop only propagation to SDL.
  for(const name of ['pointerdown','pointerup','pointercancel','mousedown','mouseup','touchstart','touchmove','touchend'])button.addEventListener(name,e=>e.stopPropagation(),{passive:true});
  button.addEventListener('pointerdown',resumeAudio);
  button.addEventListener('click',e=>{e.stopPropagation();if(button.disabled)return;resumeAudio();button._nativeArtView?.pulse();action();});
  button.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();});
}
function pulseStart(){if(!ready)return;resumeAudio();cancelGesture();if(!legacyMode&&Module._dune_web_campaign_input)Module._dune_web_campaign_input(0,128);else{Module._dune_web_pad(128,1);setTimeout(()=>Module._dune_web_pad?.(128,0),140);}canvas.focus({preventScroll:true});}
bindButton(targetConfirm,confirmTarget);bindButton(targetCancel,cancelTarget);
bindButton(actionButton,nativeAction);bindButton(fullscreenButton,()=>gameUI?.toggleFullscreen());bindButton(menuButton,()=>{if(!legacyMode&&gameUI){cancelGesture();targetMode.cancel('menu');gameUI.openPause();}else pulseStart();});
function saveGame(silent=false){
  if(!ready||gameUI?.demoMode||gameUI?.trainingMode||gameUI?.creditsReplay||gameUI?.fileImportInProgress)return false;
  const run=nativeJSON('_dune_web_campaign_json');
  if(!run.activeRunArmed||run.fault||run.pending||run.routePending||run.uiCallActive||!run.sceneReady||!['map','building','pause'].includes(run.scene)||!validHouse(run.activeRunHouse)||!validMission(run.activeRunMission))return false;
  try{const size=Module._dune_save_state_to_buffer();if(size<=0||size>256*1024)return false;
    const ptr=Module._dune_get_save_buffer(),bytes=Module.HEAPU8.subarray(ptr,ptr+size);let binary='';
    for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    const value=btoa(binary);if(legacyMode)browserStorage().setItem(SAVE_KEY,value);else if(!gameUI?.store.saveSlot(run.activeRunHouse,run.activeRunMission,value))throw Error('Браузер не разрешил записать сохранение');if(!silent)tell('Игра сохранена.');return true;
  }catch(e){if(!silent)tell(`Сохранение недоступно: ${e.message}`);return false;}
}
function loadPayload(value,silent=false){
  if(!ready||!value)return false;
  try{
    const bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0)),ptr=Module._dune_get_save_buffer();
    if(bytes.length>256*1024||bytes.length>Module.HEAPU8.length-ptr)throw new Error('Сохранение повреждено');
    cancelGesture();targetMode.clear('load');orderFeedback.clear({reset:true});Module.HEAPU8.set(bytes,ptr);
    if(!Module._dune_load_state_from_buffer(bytes.length))throw new Error('Сохранение не подходит к этой сборке');
    Module._dune_web_selection_reset?.();Module._dune_web_menu_select_reset?.();Module._dune_web_rebase?.();if(!legacyMode){audioSettings.restoreNativeMute(nativeJSON('_dune_web_campaign_json'));audioSettings.apply();}if(gameUI){gameUI.frame.valid=false;gameUI.building.frame.valid=false;gameUI.building.key='';}if(!silent)tell('Игра загружена.');return true;
  }catch(e){if(!silent)tell(e.message);return false;}
}
function loadGame(silent=false){
  if(!ready)return false;
  let slot=null;try{if(!legacyMode){const p=gameUI?.store.progress;slot=gameUI?.store.resumable();}}
  catch{}
  let value=slot?.state||gameUI?.store.legacy();if(!value&&legacyMode)try{value=browserStorage().getItem(SAVE_KEY);}catch{}
  if(!legacyMode&&gameUI){if(!value)return false;return gameUI.resumeSlot({state:value},{saveCurrent:false});}
  const ok=loadPayload(value,silent);if(ok&&gameUI){gameUI.demoMode=false;gameUI.resuming=true;gameUI.view='native';gameUI.lastNativeKey='';gameUI.bootTarget=null;pollState();}return ok;
}
const Module=window.Module={
  canvas,locateFile:name=>'engine/'+name+(name.endsWith('.wasm')?'?v=6a8da54436ec0946':'?v=20261113-feedback'),
  print:(...args)=>console.log(...args),printErr:(...args)=>console.warn(...args),
  setStatus:text=>{status.textContent=text;if(text)startup?.engine();},
  onRuntimeInitialized:()=>{},
  postRun:[()=>{ready=true;if(!legacyMode&&!gameUI){bootstrapPaused=true;Module._dune_web_set_paused?.(1);}Module._dune_web_native_video?.(legacyMode?1:0);Module._dune_web_set_hidden?.(document.hidden?1:0);if(legacyMode){document.getElementById('launch').hidden=true;loadGame(true);canvas.focus();}resizeGame();Module._dune_web_rebase?.();nativeAudio.start();if(!legacyMode)audioSettings.apply();resolveEngine?.();pollState();}],
  onAbort:reason=>{ready=false;status.textContent=`Не удалось запустить игру: ${reason}`;rejectEngine?.(Error(status.textContent));startup?.fail();if(legacyMode||!gameUI)document.getElementById('launch').hidden=false;else tell(status.textContent);},
};
// BYOP: the old prebuilt engine (`engine/dune_web.js` + `.wasm`) is gone. The
// original game now runs on our `runtime.wasm`, and `byop-boot.mjs` attaches
// every `_dune_web_*`/save/HEAPU8 symbol of the Emscripten Module ABI to this
// object. Everything below is the untouched legacy frontend.
window.duneByop?.attach?.(Module);
const audioSettings=new AudioSettings({storage:browserStorage(),apply:(music,sound)=>ready&&!!Module._dune_web_audio_levels?.(music,sound)});
const nativeAudio=new NativeAudioBridge({Module,recoverInterruptions:isAppleMobile(),audioSession:globalThis.navigator?.audioSession,workletUrl:new URL('./native-audio-worklet.js?v=20261113-feedback',import.meta.url)});
nativeAudio.setPageActive(!document.hidden);
function startEngine(){
 if(ready)return Promise.resolve();if(enginePromise)return enginePromise;
 enginePromise=new Promise((resolve,reject)=>{resolveEngine=resolve;rejectEngine=reject;});started=true;
 status.textContent='Подготовка оригинальной игры…';document.getElementById('start').disabled=true;
 // BYOP: instead of loading the old Emscripten engine, wait for the boot module
 // (ROM picker -> in-browser recompile -> runtime.wasm + game.wasm) and then run
 // exactly what the old `postRun` used to run once the engine was initialised.
 if(!window.duneByop?.ready){Module.onAbort('Ядро BYOP не готово — выберите ROM заново.');return enginePromise;}
 try{Module.postRun[0]();}catch(error){Module.onAbort(error?.message||String(error));}
 return enginePromise;
}
try{if(localStorage.getItem(SAVE_KEY))document.getElementById('start').textContent='Продолжить игру';}catch{}
document.getElementById('start').onclick=()=>startEngine().catch(e=>tell(e.message));

window.addEventListener('keydown',e=>{if(e.target.closest?.('#qa-modern-panel'))return;if(gameUI?.fileImportInProgress){stop(e);return;}resumeAudio();if(e.code==='F5'){stop(e);saveGame();return;}if(e.code==='F8'){stop(e);if(!gameUI?.tutorial?.active)loadGame();return;}
 if(['Enter','Space'].includes(e.code)&&e.target instanceof HTMLButtonElement){stop(e);if(!e.repeat&&!e.target.disabled&&!gameUI?.curtain.active)e.target.click();return;}
 if(gameUI?.tutorial?.active){gameUI.tutorial.key(e);if(e.defaultPrevented){stop(e);return;}}
 if(gameUI?.capturesInput){if(e.code==='Escape'){stop(e);if(!e.repeat)gameUI.back();return;}if(['Enter','Space'].includes(e.code)&&e.target instanceof HTMLButtonElement){stop(e);if(!e.repeat&&!e.target.disabled)e.target.click();return;}e.stopImmediatePropagation();return;}
 if(e.code==='Space'){stop(e);if(!e.repeat)clearSelection();return;}
 if(['KeyZ','KeyX','KeyC','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape'].includes(e.code)){stop(e);return;}if(e.code==='Tab')e.stopImmediatePropagation();if(e.code==='Enter'&&e.target instanceof HTMLButtonElement)e.stopImmediatePropagation();},true);
window.addEventListener('keyup',e=>{if(e.target.closest?.('#qa-modern-panel'))return;if(gameUI?.capturesInput){if(['Enter','Space'].includes(e.code))stop(e);else e.stopImmediatePropagation();return;}if(e.code==='Space'){stop(e);return;}if(['KeyZ','KeyX','KeyC','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape','Tab'].includes(e.code))e.stopImmediatePropagation();if(e.code==='Enter'&&e.target instanceof HTMLButtonElement)e.stopImmediatePropagation();},true);
window.addEventListener('blur',()=>{cancelGesture();nativeAudio.noteInterruption();});
// Non-mouse pointerup/touchend carry iOS activation even when a map handler
// stops propagation. Recovery neither intercepts nor changes the game input.
if(isAppleMobile())for(const event of ['pointerup','touchend'])window.addEventListener(event,e=>{
 if(e.isTrusted&&!document.hidden&&globalThis.navigator?.userActivation?.isActive!==false)
  nativeAudio.resume({trusted:true,repair:true});
},{capture:true,passive:true});
document.addEventListener('visibilitychange',()=>{nativeAudio.setPageActive(!document.hidden);if(document.hidden){cancelGesture();if(!qaMode){pollState();saveGame(true);}}if(ready)Module._dune_web_set_hidden?.(document.hidden?1:0);});
window.addEventListener('pagehide',()=>{nativeAudio.setPageActive(false);cancelGesture();if(!qaMode){pollState();saveGame(true);}});
for(const event of ['pageshow','focus'])window.addEventListener(event,()=>nativeAudio.setPageActive(!document.hidden));
const icons={
  repeat:'<path d="M22 10a9 9 0 1 0 1 8M22 4v7h-7"/><path d="M10 10h7v8h-7z"/>',
  'confirm-devastator':'<path d="m14 2 2 7 6-4-3 7 7 2-7 3 3 7-6-4-2 7-3-7-6 4 3-7-7-3 7-2-3-7 6 4Z"/>',
  'confirm-mcv':'<path d="M4 24V13l10-7 10 7v11H4Zm6 0v-8h8v8M14 2v4M5 4l4 4M23 4l-4 4"/>'
};
const labels={repeat:'Повторить производство', 'confirm-devastator':'Подтвердить самоподрыв — оригинальная B', 'confirm-mcv':'Подтвердить развёртывание — оригинальная B'};
function pollState(){
  const camera=nativeJSON('_dune_web_camera_debug');if(inputCheckMode)latestCamera=camera;latestActions=nativeJSON('_dune_web_actions_debug');
  const campaign=nativeJSON('_dune_web_campaign_json');
  if(!legacyMode&&['main','options','pause','map','building'].includes(campaign.scene)&&campaign.sceneReady===true&&campaign.inputReady!==false){if(audioSettings.observeNative(campaign))audioSettings.apply();}
  const needsBuilding=campaign.scene==='building'||gameUI?.building.active,
   building=needsBuilding?nativeJSON('_dune_web_building_ui_json'):{active:false};
  if(qaMode){
   document.getElementById('native-state').textContent=JSON.stringify({...nativeJSON('_dune_web_debug'),browserAudio:nativeAudio.snapshot()});
   document.getElementById('camera-state').textContent=JSON.stringify(camera);
   document.getElementById('layout-state').textContent=JSON.stringify(nativeJSON('_dune_web_portrait_debug'));
   document.getElementById('selection-state').textContent=JSON.stringify(latestActions);
   document.getElementById('menu-state').textContent=JSON.stringify(nativeJSON('_dune_web_menu_select_debug'));
   document.getElementById('gesture-state').textContent=JSON.stringify({mode:lastGesture,...counters,inertia:panInertia.debug(),nativeCameraHeld:inertialCameraHeld,orderFeedback:orderFeedback.debug()});
  }
  gameUI?.update(campaign,camera,building);
  if(camera.map&&gameUI?.displayed==='map'&&!gameUI?.capturesInput&&gameUI?.view==='native'){measureMapBorder();drawMapBorder(camera);}
  if(gameUI?.capturesInput)orders.cancel();if(gameUI?.capturesInput||!camera.map)stopPanMotion();
  if(!legacyMode)syncTargetMode(camera,campaign);
  if(!legacyMode)orderFeedback.observe(latestActions,{blocked:!ready||!!gameUI?.capturesInput});
  if(qaMode){document.getElementById('target-state').textContent=JSON.stringify({...targetMode.snapshot(),pendingReadyYard});document.getElementById('campaign-state').textContent=JSON.stringify(campaign);document.getElementById('building-ui-state').textContent=JSON.stringify(building);document.getElementById('interface-state').textContent=JSON.stringify(gameUI?.debug()||{});}
  const canvasVisible=legacyMode||!gameUI||gameUI.element.hidden&&!gameUI.building.active&&!gameUI.tutorial?.active;if(ready&&canvasVisible!==lastCanvasVisible){lastCanvasVisible=canvasVisible;Module._dune_web_canvas_visible?.(canvasVisible?1:0);}
  menuButton.hidden=!ready||!camera.map||!!gameUI?.capturesInput;
  syncFullscreenControl();
  const action=contextAction(latestActions);actionPanel.hidden=!!gameUI?.capturesInput||!camera.map||(!action&&!targetMode.active);actionButton.hidden=!action||targetMode.active;
  const kind=action?.kind||'none';if(kind!==lastActionKind){lastActionKind=kind;actionButton.dataset.action=kind;actionButton.setAttribute('aria-label',action?.aria||'Особое действие');actionButton.title=action?.aria||'';if(actionView)actionView.update(action?.label||'ACTION',{ariaLabel:action?.aria||'Особое действие'});else actionButton.textContent=action?.label||'ACTION';}
  renderTargetActions();inputCheck?.refresh();

}
function placementFrame(now){
  requestAnimationFrame(placementFrame);
  if(ready)orders.flush?.(performance.now());
  if(panInertia.active){if(!ready||gameUI?.capturesInput||gestures.points.size)stopPanMotion();else{const delta=panInertia.step(performance.now());if(delta){orders.cancel();orderFeedback.panAim();if(Module._dune_web_pan?.(delta.dx,delta.dy)!==1)stopPanMotion();}if(!panInertia.active)stopPanMotion();}}
  gameUI?.render(now);
  if(orderFeedback.active){const camera=nativeJSON('_dune_web_camera_debug');orderFeedback.render(performance.now(),camera,{blocked:!ready||!!gameUI?.capturesInput});}
  const dt=lastEdgeTime?Math.min(.05,(now-lastEdgeTime)/1000):0;lastEdgeTime=now;
  if(!ready||gestures.mode!=='place')return;
  const p=gestures.points.get(gestures.primary);if(!p)return;
  const vx=placementEdgeVelocity(p.x,canvas.clientWidth),vy=placementEdgeVelocity(p.y,canvas.clientHeight);
  if(dt&&(vx||vy)){Module._dune_web_pan?.(-vx*dt,-vy*dt);counters.edgePans++;}
  Module._dune_web_placement_move?.(p.x,p.y);
}
if(inputCheckMode)import('./input-check.mjs?v=20261113-feedback').then(({mountInputCheck})=>{
 inputCheck=mountInputCheck({canvas,read:()=>({taps:counters.taps,selectRequests:counters.selectRequests,commandRequests:counters.commandRequests,pan:counters.panEvents,inertia:panInertia.active,mode:gestures.mode,lastTap:lastMapTap,lastOrder:latestActions.lastOrder,special:latestActions.special,unitSpecial:latestActions.unitSpecial,bAvailable:latestActions.bAvailable,bKind:latestActions.bKind,orders:orders.snapshot(),selected:{kind:latestActions.selected?.kind||'none',id:latestActions.selected?.id,type:latestActions.selected?.type},ready,capturesInput:!!gameUI?.capturesInput,camera:{map:latestCamera.map,css:[latestCamera.cssWidth,latestCamera.cssHeight],output:[latestCamera.outputWidth,latestCamera.outputHeight],left:latestCamera.left,top:latestCamera.top,scale:latestCamera.scale,queued:latestCamera.queuedClicks}})});
}).catch(e=>console.warn('Input diagnostic unavailable:',e.message));
setInterval(pollState,20); // faster route/scene detection for menu transitions
if(!qaMode)setInterval(()=>saveGame(true),30000);
bindAppViewport({onResize:({topInset})=>{mapHudTopInset=topInset;resizeGame();}});resizeGame();requestAnimationFrame(placementFrame);
if(legacyMode){document.getElementById('launch').hidden=false;if(qaMode)import('./qa.mjs');}
else (async()=>{try{
 // Decode the native runtime while the original PNG interface is loading.
 // If compilation wins the race, hold only this fresh boot until its interface
 // exists: the full original intro is then visible, without a raw-menu flash.
 startEngine().catch(e=>{console.warn('Background engine preload failed:',e);startup?.fail();tell(e.message);});
 art=await new NativeArt({storage:browserStorage()}).load({onProgress:state=>startup?.progress(state)});
 await startup?.stylesReady();
 gameUI=new GameInterface({art,Module,storage:browserStorage(),startEngine,isReady:()=>ready,resumeAudio,saveCurrent:saveGame,loadPayload,tell,platform,audioSettings,resolvePointerKind:effectivePointerKind,cancelGesture:()=>{cancelGesture();targetMode.cancel('screen');}});
 // BYOP diagnostics/test hook only; the legacy code keeps using its own closure.
 window.__DUNE_UI__=gameUI;window.__BYOP_SHELL_STAGE__='ui';
 if(bootstrapPaused){bootstrapPaused=false;Module._dune_web_set_paused?.(0);}
 window.__BYOP_SHELL_STAGE__='campaign';await gameUI.loadCampaign();window.__BYOP_SHELL_STAGE__='decorate';targetConfirmView=art.decorate(targetConfirm,'PLACE');targetCancelView=art.decorate(targetCancel,'CLEAR',{back:true});art.decorate(menuButton,'MENU',{ariaLabel:'Пауза — меню игры (Start)'});const fullscreenView=art.decorate(fullscreenButton,'',{ariaLabel:'FULL SCREEN'});platform.subscribe(s=>fullscreenView.update('',{ariaLabel:s.fullscreen?'EXIT FULL SCREEN':'FULL SCREEN'}));syncFullscreenControl();actionView=art.decorate(actionButton,'REPEAT',{ariaLabel:'Повторить производство'});
 window.__BYOP_SHELL_STAGE__='finish';if(startup)startup.finish();else document.getElementById('launch').hidden=true;window.__BYOP_SHELL_STAGE__='finished';pollState();
 orderFeedback.load().catch(e=>console.warn('Original order feedback unavailable:',e.message));
 if(qaMode){const {installModernQA}=await import('./qa-modern.mjs');await installModernQA({Module,startEngine,loadPayload,ui:gameUI,pollState});}
}catch(e){console.error(e);window.__BYOP_SHELL_STAGE__='error:'+e.message;status.textContent='Не удалось подготовить интерфейс: '+e.message;startup?.fail();document.getElementById('launch').hidden=false;}})();
