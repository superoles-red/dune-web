/* Launch gate: the player's first tap starts the game (and unlocks sound).
 *
 * On phones an AudioContext can only be unlocked by a real user gesture.  The
 * boot flow used to start the native intro as soon as the core was ready, so
 * iOS/Safari could leave the audio context suspended (or resume it seconds
 * later) — the game then began silently / with a delayed soundtrack.  This
 * full-screen title gate shows the player's own game artwork (the native title
 * screen without its menu entries) on a dark space backdrop and waits; the tap
 * that dismisses it runs inside the gesture, so `audio.enable()` resumes the
 * context in the trusted event turn, and only then does the host start the
 * machine, i.e. the original intro and its music begin together, with sound.
 *
 * The gate is skipped for automation (`navigator.webdriver`, unless forced with
 * `?gate=1`) and can be disabled with `?gate=0`; the browser tests and QA can
 * therefore drive the normal flow, while the real app always shows it.
 */

const COPY = {
  ru: {
    kicker: 'SEGA GENESIS · USA',
    play: 'ИГРАТЬ',
    hint: 'ЗВУК ВКЛЮЧИТСЯ ПОСЛЕ НАЖАТИЯ',
    starting: 'ВКЛЮЧАЕМ ЗВУК…',
    silent: 'ЗВУК НЕДОСТУПЕН — ИГРА НАЧНЁТСЯ БЕЗ НЕГО',
    foot: 'ВАШ ROM ОСТАЁТСЯ НА УСТРОЙСТВЕ',
  },
  en: {
    kicker: 'SEGA GENESIS · USA',
    play: 'PLAY',
    hint: 'SOUND STARTS AFTER THE TAP',
    starting: 'STARTING SOUND…',
    silent: 'SOUND UNAVAILABLE — STARTING WITHOUT IT',
    foot: 'YOUR ROM STAYS ON THIS DEVICE',
  },
};

const STYLE_ID = 'dune-launch-gate-style';

function detectLanguage() {
  try {
    const stored = localStorage.getItem('dune-sega-language-v1');
    if (stored === 'ru' || stored === 'en') return stored;
  } catch { /* private mode */ }
  try {
    const languages = navigator.languages?.length ? navigator.languages : [navigator.language || ''];
    return String(languages[0] || '').toLowerCase().startsWith('ru') ? 'ru' : 'en';
  } catch { return 'ru'; }
}

function shouldSkip({ force = false } = {}) {
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('gate') === '0') return true;
    if (params.get('gate') === '1' || force) return false;
  } catch { /* no location */ }
  return navigator.webdriver === true;
}

function gateStyle() {
  return `
  #dune-gate{position:fixed;inset:0;z-index:140;display:grid;place-items:center;overflow:hidden;
    background:#03040a;color:#f3e6c8;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    touch-action:none;user-select:none;-webkit-user-select:none;opacity:1;transition:opacity .24s ease}
  #dune-gate[hidden]{display:none!important}
  #dune-gate .dg-space{position:absolute;inset:-5%;background:#02030a url('./ui-assets/screen-assets/art/title-background.png') center/cover no-repeat;
    image-rendering:pixelated;opacity:.9;transform:scale(1.05);animation:dg-drift 26s ease-in-out infinite alternate}
  #dune-gate .dg-veil{position:absolute;inset:0;background:
    radial-gradient(ellipse at 50% 34%, #0000 0%, #000000b8 58%, #000 88%),
    linear-gradient(180deg,#00000055 0%,#0000 22%,#0000 55%,#000000dd 92%)}
  #dune-gate .dg-stars{position:absolute;inset:0;opacity:.55;background-image:
    radial-gradient(1px 1px at 12% 18%, #cfe6ff99 50%, #0000 51%),
    radial-gradient(1px 1px at 78% 12%, #ffffff80 50%, #0000 51%),
    radial-gradient(1px 1px at 88% 62%, #cfe6ff66 50%, #0000 51%),
    radial-gradient(1px 1px at 24% 74%, #ffffff70 50%, #0000 51%),
    radial-gradient(1px 1px at 62% 84%, #cfe6ff55 50%, #0000 51%),
    radial-gradient(1px 1px at 42% 34%, #ffffff4d 50%, #0000 51%)}
  #dune-gate .dg-inner{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;
    gap:clamp(12px,2.4vh,26px);width:min(100%,960px);max-height:100dvh;padding:
    max(16px,env(safe-area-inset-top)) 18px max(16px,env(safe-area-inset-bottom));animation:dg-fade .5s ease both}
  #dune-gate .dg-kicker{font:bold 11px/1.3 ui-monospace,monospace;letter-spacing:.42em;color:#b99a5a;text-transform:uppercase;
    text-shadow:0 1px 0 #000}
  #dune-gate .dg-art{display:block;width:min(94vw,760px,calc((100dvh - 300px) * 1.4286));height:auto;image-rendering:pixelated;
    background:#000;border:1px solid #c9a45a4d;box-shadow:0 0 0 1px #000c, inset 0 0 0 1px #ffffff0d, 0 18px 46px #000c, 0 0 26px #ffb84d18;
    filter:drop-shadow(0 0 1px #000);animation:dg-float 9s ease-in-out infinite alternate}
  #dune-gate .dg-play{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:16px;
    min-width:min(300px,74vw);min-height:62px;padding:15px 46px;cursor:pointer;
    background:linear-gradient(#251a09,#120d05);border:1px solid #c9a45a;border-radius:2px;color:#f6e2ab;
    font:bold 18px/1 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.34em;text-transform:uppercase;
    box-shadow:0 0 0 1px #6b4f1244, inset 0 0 22px #ffb84d12, 0 0 30px #ffb84d1f, 0 14px 34px #0009;
    animation:dg-pulse 2.6s ease-in-out infinite;touch-action:manipulation}
  #dune-gate .dg-play::before,#dune-gate .dg-play::after{content:'';position:absolute;top:5px;bottom:5px;width:1px;
    background:linear-gradient(180deg,#c9a45a00,#c9a45a88,#c9a45a00)}
  #dune-gate .dg-play::before{left:9px}
  #dune-gate .dg-play::after{right:9px}
  #dune-gate .dg-play .dg-arrow{font-size:22px;line-height:1;color:#f0cd77;transform:translateY(-1px)}
  #dune-gate .dg-play:hover,#dune-gate .dg-play:focus-visible{background:linear-gradient(#37260c,#1b1206);
    border-color:#f0cd77;color:#fff3cf;outline:none;box-shadow:0 0 0 1px #c9a45a, inset 0 0 26px #ffb84d1c, 0 0 46px #ffb84d44, 0 14px 34px #0009}
  #dune-gate .dg-play:active{transform:translateY(1px);box-shadow:0 0 0 1px #c9a45a, inset 0 0 30px #00000088, 0 0 26px #ffb84d33}
  #dune-gate .dg-play[disabled]{pointer-events:none;opacity:.9;animation:none}
  #dune-gate .dg-hint{margin:0;font:11px/1.5 ui-monospace,monospace;letter-spacing:.18em;color:#8f8570;text-align:center;text-transform:uppercase}
  #dune-gate .dg-hint.live{color:#e8c169}
  #dune-gate .dg-foot{position:absolute;left:0;right:0;bottom:max(8px,env(safe-area-inset-bottom));text-align:center;
    font:9.5px/1.4 ui-monospace,monospace;letter-spacing:.24em;color:#57524a;text-transform:uppercase}
  #dune-gate .dg-corner{position:absolute;width:18px;height:18px;border:1px solid #c9a45a55;pointer-events:none}
  #dune-gate .dg-corner.tl{left:14px;top:calc(14px + env(safe-area-inset-top));border-right:0;border-bottom:0}
  #dune-gate .dg-corner.tr{right:14px;top:calc(14px + env(safe-area-inset-top));border-left:0;border-bottom:0}
  #dune-gate .dg-corner.bl{left:14px;bottom:calc(14px + env(safe-area-inset-bottom));border-right:0;border-top:0}
  #dune-gate .dg-corner.br{right:14px;bottom:calc(14px + env(safe-area-inset-bottom));border-left:0;border-top:0}
  #dune-gate.tapped .dg-play{background:linear-gradient(#2b1f0b,#150e05);color:#fff3cf}
  @keyframes dg-drift{from{transform:scale(1.05) translate3d(-0.6%,-0.4%,0)}to{transform:scale(1.12) translate3d(0.8%,0.6%,0)}}
  @keyframes dg-float{from{transform:translateY(0)}to{transform:translateY(-5px)}}
  @keyframes dg-fade{from{opacity:0}to{opacity:1}}
  @keyframes dg-pulse{0%,100%{box-shadow:0 0 0 1px #6b4f1244, inset 0 0 22px #ffb84d12, 0 0 26px #ffb84d18, 0 14px 34px #0009}
    50%{box-shadow:0 0 0 1px #8a6a2f88, inset 0 0 26px #ffb84d1c, 0 0 44px #ffb84d3d, 0 14px 34px #0009}}
  @media (orientation:portrait){#dune-gate .dg-inner{transform:translateY(-3.2vh)}}
  @media (max-height:520px){#dune-gate .dg-art{width:min(72vw,520px,calc((100dvh - 190px) * 1.4286))}
    #dune-gate .dg-play{min-height:52px;padding:11px 34px;font-size:15px}
    #dune-gate .dg-hint{display:none}}
  @media (prefers-reduced-motion:reduce){#dune-gate .dg-space,#dune-gate .dg-art,#dune-gate .dg-play,#dune-gate .dg-inner{animation:none}}
  `;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Show the title gate and resolve after the player's tap.
 *
 * @param {object} options
 * @param {object|null} options.audio  DuneAudio bridge (its enable() runs inside the gesture)
 * @param {{music:number,sound:number}} options.levels  player's saved levels
 * @param {boolean} options.force  show even in automation
 * @param {(message:string)=>void} options.log
 * @returns {Promise<{skipped:boolean,tappedAt?:number,audioEnabled?:boolean,shownAt?:number}>}
 */
export function showLaunchGate({ audio = null, levels = { music: 100, sound: 100 }, force = false, log = () => {}, onShow = null } = {}) {
  if (typeof document === 'undefined') return Promise.resolve({ skipped: true });
  if (shouldSkip({ force })) {
    log('skipped (automation or ?gate=0)');
    return Promise.resolve({ skipped: true });
  }
  const shownAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  window.__BYOP_GATE__ = { shownAt, tappedAt: null, audioEnabled: false, skipped: false };
  try { document.getElementById('dune-gate')?.remove(); } catch { /* none */ }
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = gateStyle();
    document.head.append(style);
  }
  const language = detectLanguage();
  const copy = COPY[language] || COPY.ru;
  const root = document.createElement('div');
  root.id = 'dune-gate';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', language === 'ru' ? 'Запустить Dune со звуком' : 'Start Dune with sound');
  root.innerHTML = `
    <div class="dg-space" aria-hidden="true"></div>
    <div class="dg-veil" aria-hidden="true"></div>
    <div class="dg-stars" aria-hidden="true"></div>
    <span class="dg-corner tl" aria-hidden="true"></span><span class="dg-corner tr" aria-hidden="true"></span>
    <span class="dg-corner bl" aria-hidden="true"></span><span class="dg-corner br" aria-hidden="true"></span>
    <div class="dg-inner">
      <div class="dg-kicker">${copy.kicker}</div>
      <img class="dg-art" src="./ui-assets/screen-assets/art/title-complete-without-choices.png"
           width="320" height="224" alt="Dune — The Battle for Arrakis" draggable="false">
      <button class="dg-play" type="button" autofocus><span class="dg-arrow" aria-hidden="true">▶</span><span class="dg-label">${copy.play}</span></button>
      <p class="dg-hint" data-dg-hint>${copy.hint}</p>
    </div>
    <div class="dg-foot">${copy.foot}</div>`;
  document.body.append(root);
  try { onShow?.(); } catch { /* optional */ }
  const button = root.querySelector('.dg-play');
  const hint = root.querySelector('[data-dg-hint]');
  const started = { value: false };

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      root.removeEventListener('pointerup', onPointerUp, true);
      root.removeEventListener('click', onClick, true);
      root.removeEventListener('keydown', onKeyDown, true);
      try { button.removeEventListener('click', onClick); } catch { /* already gone */ }
      resolve(result);
    };

    const start = async (event) => {
      if (started.value) return;
      if (event?.target?.closest?.('[data-dg-no-start]')) return;
      started.value = true;
      const tappedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      root.classList.add('tapped');
      try { event?.preventDefault?.(); } catch { /* ignore */ }
      // Run enable() synchronously inside the trusted event turn: iOS only
      // unlocks the AudioContext there (an await before it loses the gesture).
      let enablePromise = null;
      if (audio && typeof audio.enable === 'function') {
        try { enablePromise = audio.enable(levels); } catch (error) { log(`audio enable threw: ${error?.message ?? error}`); }
      }
      if (hint) { hint.textContent = copy.starting; hint.classList.add('live'); }
      try { button.disabled = true; } catch { /* ignore */ }
      if (enablePromise) {
        const outcome = await Promise.race([
          enablePromise.then(() => true, () => false),
          sleep(2400).then(() => null),
        ]);
        if (outcome === false && hint) { hint.textContent = copy.silent; hint.classList.remove('live'); }
      }
      // Let the press state be visible for a moment, then fade out.
      await sleep(180);
      window.__BYOP_GATE__ = {
        shownAt,
        tappedAt,
        enabledAt: (typeof performance !== 'undefined' ? performance.now() : Date.now()),
        audioEnabled: Boolean(audio?.enabled),
        skipped: false,
      };
      log(`tapped in ${Math.round(tappedAt - shownAt)} ms; audio ${audio?.enabled ? 'running' : 'not running'}`);
      root.style.opacity = '0';
      await sleep(260);
      root.hidden = true;
      try { root.remove(); } catch { /* ignore */ }
      finish({ skipped: false, shownAt, tappedAt, audioEnabled: Boolean(audio?.enabled) });
    };

    const onPointerUp = (event) => {
      if (event.pointerType === 'mouse' && event.button > 0) return;
      start(event);
    };
    const onClick = (event) => start(event);
    const onKeyDown = (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.code === 'Space' || event.code === 'Enter') {
        start(event);
      }
    };
    root.addEventListener('pointerup', onPointerUp, true);
    root.addEventListener('click', onClick, true);
    root.addEventListener('keydown', onKeyDown, true);
    button.addEventListener('click', onClick);
    // Focus the play button for keyboard/switch users without scrolling.
    requestAnimationFrame(() => { try { button.focus({ preventScroll: true }); } catch { /* ignore */ } });
    log('shown');
  });
}
