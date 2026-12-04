// BYOP boot for the legacy frontend.
//
// The old `web/` (Dune Sega Web) shipped a prebuilt Emscripten engine with the
// game ROM baked in.  This boot screen replaces that engine:
//
//   1. the player picks a ROM (never leaves the browser);
//   2. `./recompiler.worker.js` (the BYOP recompiler that already ships with
//      dune-web) turns that ROM into `game.wasm` inside a Web Worker (Pyodide);
//   3. `DuneHost` (./host/host.mjs) loads our `runtime.wasm` + the generated
//      `game.wasm` and boots the original game on the runtime;
//   4. the machine is fast-forwarded to the original main menu, and that exact
//      DSAV snapshot is kept as the legacy `frontend.state.bin` fixture
//      (generated on device — the repository carries no ROM-derived data);
//   5. a `Module` facade is attached and the unmodified legacy `shell.js` /
//      `game-ui.mjs` take over through it.
//
// Nothing here contains game data: the ROM, `game.wasm` and the generated state
// live in the player's browser only.

import { DuneHost } from './host/host.mjs?v=c8833eb25623';
import { installationKind, isInstalledWindow } from './browser-features.mjs?v=c8833eb25623';
import { extractRomFromZip } from './rom-zip.mjs?v=c8833eb25623';

const KNOWN_ROM_SHA256 = 'b1bbe73186e0902fa8b2db0f227bf306e3d6a80fe592f927d1aa9d60c0f335ba';
const ROM_BYTES = 1048576;
const CACHE_ROOT = 'dune-web';
const TAPSTART_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'];
const IGN_SAVE_BYTES = 140056; // sizeof(DuneSaveState) / DSAV v2 base payload
const FAST_FORWARD_INSTRUCTIONS = 26_000_000;

const PHASE_LABELS = {
  pyodide: 'Загружаем инструменты сборки (Pyodide)',
  unpack: 'Распаковываем перекомпилятор',
  validate_rom: 'Проверяем ROM',
  z80_images: 'Проверяем образы Z80',
  entry_discovery: 'Ищем код игры',
  translate_emit: 'Переводим игру в WebAssembly',
  hash_output: 'Проверяем результат сборки',
  cache_read: 'Берём ядро из памяти устройства',
  cache: 'Сохраняем ядро на устройстве',
};

const state = {
  phase: 'idle',
  view: 'progress',
  romBytes: null,
  romSha: null,
  gameBytes: null,
  gameSha: null,
  host: null,
  frontendState: null,
  savedRom: null,
  worker: null,
  building: false,
  error: null,
};

/* ------------------------------------------------------------------ UI ---- */

const BOOT_LANGUAGE_KEY = 'dune-sega-language-v1';
const BOOT_INSTALLED_KEY = 'dune-byop-installed';
const BOOT_REPO_URL = 'https://github.com/superoles-red/dune-web';
const BOOT_QUERIES = ['Dune - The Battle for Arrakis (USA).gen', 'dune The Battle for Arrakis rom'];
const BOOT_COPY = {
  ru: {
    kicker: 'DUNE — THE BATTLE FOR ARRAKIS',
    checkingRom: 'Проверяем сохранённый ROM на устройстве…',
    installTitle: 'УСТАНОВИТЬ DUNE',
    installCoverTitle: 'КАК УСТАНОВИТЬ',
    installStep1: 'Откройте эту страницу в Safari {safari} или Chrome {chrome}.',
    installStep2: 'Нажмите кнопку «Поделиться» {share}.',
    installStep3: 'Выберите «На экран Домой» {home} и нажмите «Добавить».',
    installStep4: 'Теперь Dune всегда с вами.',
    installAndroidTitle: 'УСТАНОВИТЬ ПРИЛОЖЕНИЕ',
    installAndroidNote: 'Установите Dune как приложение — потом откройте с иконки и добавьте файл игры.',
    installAppBtn: 'УСТАНОВИТЬ КАК ПРИЛОЖЕНИЕ',
    installAndroidManual: 'Если кнопки нет: меню браузера (⋮) → «Установить приложение» или «Добавить на главный экран».',
    installDesktopHint: 'Откройте Dune в Chrome или Safari и установите как приложение: меню браузера → «Установить приложение» (в Safari — «Файл» → «Добавить в Dock»).',
    installSuccess: 'Готово — Dune установлена. Откройте её с иконки.',
    cardName: 'DUNE — THE BATTLE FOR ARRAKIS (SEGA)',
    romAdded: 'ROM ДОБАВЛЕН',
    addRomTitle: 'ДОБАВИТЬ ФАЙЛ ИГРЫ',
    addRomFormats: '.GEN / .BIN / .MD / .ZIP',
    play: 'ИГРАТЬ',
    changeRom: 'ДРУГОЙ ФАЙЛ',
    findRom: 'КАК НАЙТИ ФАЙЛ?',
    aboutButton: 'О ПРОЕКТЕ',
    helpTitle: 'ГДЕ ВЗЯТЬ ФАЙЛ ИГРЫ',
    helpIntro: 'Мы не можем поставлять файл игры — проект заблокируют за нарушение авторских прав. В оболочке нет игровых данных.',
    searchLabel: 'Поищите в интернете:',
    helpOr: 'или',
    helpDownload: 'Скачайте файл .gen, .bin или .md (можно архив .zip с игрой) и добавьте его сюда кнопкой «Добавить файл игры» — он останется только на вашем устройстве.',
    copiedQuery: 'СКОПИРОВАНО',
    chooseFile: 'ВЫБРАТЬ ФАЙЛ',
    back: 'НАЗАД',
    aboutTitle: 'О ПРОЕКТЕ',
    aboutBody: [
      'Dune — The Battle for Arrakis (Sega Genesis, 1994, Westwood Studios / Virgin Interactive).',
      'Это фанатский браузерный порт: игра не поставляется с ROM и не скачивает его. Вы загружаете собственный дамп USA-версии, а движок ReArrakis (MIT) перекомпилирует его прямо на устройстве.',
      'Порт и интерфейс: superoles-red (MIT), на основе веб-версии andvolodko/dune2-sega-web; FM-синтез — YMFM (Aaron Giles); сборка в браузере — Pyodide и Emscripten/LLVM.',
      'Проект не связан с EA, Westwood Studios и Sega. Права на оригинальную игру принадлежат правообладателям.',
    ],
    aboutRepo: 'ОТКРЫТЬ GITHUB',
    progressTitle: 'ЗАПУСКАЕМ ОРИГИНАЛЬНУЮ ИГРУ',
    firstRun: 'Не закрывайте вкладку: игра собирается на устройстве, это может занять несколько минут.',
    diagnostics: 'ДИАГНОСТИКА / ОТЧЁТ',
    retry: 'ПОВТОРИТЬ',
    backRom: 'ВЫБРАТЬ ДРУГОЙ ROM',
    failed: 'Не удалось запустить игру',
    wrongSize: 'в файле {size} байт, а нужен дамп 1 048 576 байт',
    unpacking: 'Распаковываем ZIP-архив…',
    zipFailed: 'Не удалось распаковать архив',
  },
  en: {
    kicker: 'DUNE · THE BATTLE FOR ARRAKIS',
    checkingRom: 'Checking the saved ROM on this device…',
    installTitle: 'INSTALL DUNE',
    installCoverTitle: 'HOW TO INSTALL',
    installStep1: 'Open this page in Safari {safari} or Chrome {chrome}.',
    installStep2: 'Tap the Share button {share}.',
    installStep3: 'Choose “Add to Home Screen” {home} and tap Add.',
    installStep4: 'Now Dune is always with you.',
    installAndroidTitle: 'INSTALL THE APP',
    installAndroidNote: 'Install Dune as an app, then open it from its icon and add the game file.',
    installAppBtn: 'INSTALL AS APP',
    installAndroidManual: 'If the button is missing: browser menu (⋮) → Install app or Add to Home screen.',
    installDesktopHint: 'Open Dune in Chrome or Safari and install it as an app: browser menu → Install app (Safari: File → Add to Dock).',
    installSuccess: 'Done — Dune is installed. Open it from its icon.',
    cardName: 'DUNE — THE BATTLE FOR ARRAKIS (SEGA)',
    romAdded: 'ROM ADDED',
    addRomTitle: 'ADD GAME FILE',
    addRomFormats: '.GEN / .BIN / .MD / .ZIP',
    play: 'PLAY',
    changeRom: 'ANOTHER FILE',
    findRom: 'WHERE TO FIND THE FILE?',
    aboutButton: 'ABOUT THE PROJECT',
    helpTitle: 'WHERE TO GET THE GAME FILE',
    helpIntro: 'We cannot ship the game file — the project would be blocked for copyright infringement. The shell contains no game data.',
    searchLabel: 'Search the internet:',
    helpOr: 'or',
    helpDownload: 'Download a .gen, .bin or .md file (a .zip archive with the game is fine too) and add it here with the “Add game file” button — it stays only on your device.',
    copiedQuery: 'COPIED',
    chooseFile: 'CHOOSE FILE',
    back: 'BACK',
    aboutTitle: 'ABOUT THE PROJECT',
    aboutBody: [
      'Dune — The Battle for Arrakis (Sega Genesis, 1994, Westwood Studios / Virgin Interactive).',
      'This is a fan-made browser port: it does not ship the ROM and never downloads it. You load your own USA dump and the ReArrakis engine (MIT) recompiles it on the device.',
      'Port and interface: superoles-red (MIT), based on the andvolodko/dune2-sega-web web version; FM synthesis by YMFM (Aaron Giles); in-browser build by Pyodide and Emscripten/LLVM.',
      'Not affiliated with EA, Westwood Studios or Sega. The original game rights belong to their owners.',
    ],
    aboutRepo: 'OPEN GITHUB',
    progressTitle: 'STARTING THE ORIGINAL GAME',
    firstRun: 'Keep this tab open: the game is being built on this device, it can take a few minutes.',
    diagnostics: 'DIAGNOSTICS / REPORT',
    retry: 'TRY AGAIN',
    backRom: 'CHOOSE ANOTHER ROM',
    failed: 'The game could not start',
    wrongSize: 'the file is {size} bytes, but the dump must be 1,048,576 bytes',
    unpacking: 'Unpacking the ZIP archive…',
    zipFailed: 'Could not unpack the archive',
  },
};
const BOOT_INSTALL_ICONS = {
  safari: '<svg viewBox="0 0 24 24" class="step-icon" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#1b8ff0"/><circle cx="12" cy="12" r="7.6" fill="#eaf7ff"/><path d="M15.9 7.4l-3.1 5.6-5.6 3.1 3.1-5.6z" fill="#ff3b30"/></svg>',
  chrome: '<svg viewBox="0 0 24 24" class="step-icon" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#fff"/><path d="M12 2a10 10 0 019.6 7.3H12z" fill="#ea4335"/><path d="M21.6 9.3A10 10 0 0112 22v-9.7z" fill="#34a853"/><path d="M12 22A10 10 0 012.4 9.3H12z" fill="#fbbc05"/><circle cx="12" cy="12" r="3.8" fill="#4285f4"/></svg>',
  share: '<svg viewBox="0 0 24 24" class="step-icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v11"/><path d="M8.5 6.5L12 3l3.5 3.5"/><path d="M6 11v8h12v-8"/></svg>',
  home: '<svg viewBox="0 0 24 24" class="step-icon" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>',
};

function bootLanguage() {
  try {
    const saved = localStorage.getItem(BOOT_LANGUAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch { /* private mode */ }
  return /^ru(?:-|$)/i.test(navigator.language || '') ? 'ru' : 'en';
}
function bootText(key, vars = {}) {
  const language = bootLanguage();
  const value = (BOOT_COPY[language] || BOOT_COPY.en)[key] ?? BOOT_COPY.en[key] ?? key;
  if (Array.isArray(value)) return value;
  return String(value).replace(/\{(\w+)\}/g, (match, name) => (vars[name] ?? match));
}
function bootStoredInstalled() {
  try { return localStorage.getItem(BOOT_INSTALLED_KEY) === '1'; } catch { return false; }
}
function bootRememberInstalled() {
  try { localStorage.setItem(BOOT_INSTALLED_KEY, '1'); } catch { /* private mode */ }
}

/* ------------------------------------------------------------------ UI ---- */

const ui = {};

function mountBootScreen() {
  const style = document.createElement('style');
  style.textContent = `
    #byop-launch{position:fixed;inset:0;z-index:100;display:grid;place-items:center;overflow:hidden;
      background:#02030a;color:#f0eadc;font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.4px}
    #byop-launch[hidden]{display:none!important}
    #byop-launch [hidden]{display:none!important}
    #byop-launch .byop-space{position:absolute;inset:0;background:#02030a url('./ui-assets/screen-assets/art/title-background.png') center/cover no-repeat;
      image-rendering:pixelated;opacity:.55}
    #byop-launch .byop-veil{position:absolute;inset:0;background:
      radial-gradient(ellipse at 50% 16%, #0000 0%, #000 74%), linear-gradient(180deg, #0000 0%, #000 92%)}
    #byop-frame{position:relative;z-index:1;width:min(540px,100%,calc(100vw - 20px));max-height:calc(100dvh - 12px);overflow:auto;
      display:flex;flex-direction:column;background:#0b0a14f2;border:2px solid #8f8fae;
      box-shadow:0 0 0 2px #241f38, 0 20px 60px #000d;scrollbar-width:thin;overscroll-behavior:contain}
    #byop-frame .byop-cover{display:block;width:100%;height:auto;max-height:30vh;object-fit:contain;image-rendering:pixelated;
      background:#000;border-bottom:2px solid #5d5a86}
    #byop-frame .byop-inner{display:flex;flex-direction:column;gap:10px;padding:12px 16px calc(14px + env(safe-area-inset-bottom))}
    .byop-toprow{display:flex;align-items:center;justify-content:space-between;gap:10px}
    .byop-kicker{font:bold 11px/1.3 ui-monospace,monospace;letter-spacing:1.6px;color:#c9a75a}
    .byop-lang{display:flex;gap:4px}
    .byop-lang button{min-width:40px;min-height:30px;padding:4px 7px;background:#12111d;color:#cfc9dd;border:1px solid #55527a;
      font:bold 11px/1 ui-monospace,monospace;letter-spacing:.6px;cursor:pointer}
    .byop-lang button[aria-pressed="true"]{background:#c3c3d8;color:#0b0a14;border-color:#dedeea}
    .byop-screen{display:flex;flex-direction:column;gap:9px}
    .byop-approw{display:flex;align-items:center;gap:11px}
    .byop-appicon{width:56px;height:56px;min-width:56px;image-rendering:pixelated;border:2px solid #8f8fae;border-radius:12px;background:#000;box-shadow:0 4px 12px #000a}
    #byop-frame h2{margin:0;font:bold 18px/1.25 ui-monospace,monospace;letter-spacing:1.1px;color:#f3dfa4}
    .byop-copy{margin:0;color:#cfc9dd;font:13px/1.5 ui-monospace,monospace}
    .byop-small{font-size:11.5px;line-height:1.45;color:#9b95b5}
    .byop-label{margin:2px 0 0;font:bold 11.5px/1.4 ui-monospace,monospace;letter-spacing:1px;color:#c9a75a;text-transform:uppercase}
    .byop-badge{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;padding:4px 8px;border:1px solid #8a6a1f;
      background:#241a06;color:#ffcf5a;font:bold 10.5px/1.2 ui-monospace,monospace;letter-spacing:.8px}
    .byop-badge.added{border-color:#2f7a46;background:#0b2414;color:#7ef0a2}
    .byop-steps{list-style:none;margin:2px 0 0;padding:0;display:grid;gap:6px;counter-reset:step}
    .byop-steps li{counter-increment:step;display:grid;grid-template-columns:24px 1fr;gap:9px;align-items:start;
      padding-top:6px;border-top:1px solid #221e38;color:#e2dcf2;font:bold 12.5px/1.4 ui-monospace,monospace}
    .byop-steps li:first-child{border-top:0;padding-top:0}
    .byop-steps li::before{content:counter(step);display:grid;place-items:center;width:22px;height:22px;
      background:#e0b64c;color:#1a1204;border:2px solid #6b4f12;font:bold 12px/1 ui-monospace,monospace}
    .byop-steps li:nth-child(even) .byop-step-body{color:#9fe6ff}
    .byop-step-body{display:inline}
    .step-icon{width:18px;height:18px;display:inline-block;vertical-align:-4px;margin:0 2px}
    .byop-actions{display:flex;flex-direction:column;gap:8px;margin-top:3px}
    .byop-btn{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:48px;padding:10px 14px;
      border:2px outset #dedeea;background:linear-gradient(#c3c3d8,#9393b6);color:#0b0a14;
      font:bold 14px/1.2 ui-monospace,monospace;letter-spacing:.8px;text-transform:uppercase;cursor:pointer;
      text-align:center;text-decoration:none;user-select:none;touch-action:manipulation}
    .byop-btn:active{border-style:inset}
    .byop-btn:focus-visible{outline:2px solid #fff;outline-offset:2px}
    .byop-btn.secondary{background:linear-gradient(#1d1b2c,#12111d);color:#d9d3ea;border:1px solid #6a6890}
    .byop-btn[disabled]{opacity:.45;pointer-events:none}
    .byop-link{min-height:36px;padding:6px 10px;align-self:center;background:none;border:0;border-bottom:1px solid #c9a75a;
      color:#c9a75a;font:bold 12px/1.3 ui-monospace,monospace;letter-spacing:.8px;text-transform:uppercase;cursor:pointer;text-decoration:none}
    .byop-file{position:relative}
    .byop-file input{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer}
    .byop-file-button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:100%;min-height:58px;
      padding:11px 12px;background:#05050d;border:2px solid #e0b64c;cursor:pointer;text-align:center}
    .byop-file-button:active{border-style:inset}
    .byop-add-title{color:#f3dfa4;font:bold 15px/1.25 ui-monospace,monospace;letter-spacing:.7px;text-transform:uppercase}
    .byop-add-formats{color:#9b95b5;font:400 11px/1.3 ui-monospace,monospace;letter-spacing:.4px;text-transform:uppercase}
    .byop-outline-btn{width:100%;min-height:48px;padding:10px 12px;background:#05050d;border:2px solid #e0b64c;color:#fff;
      font:bold 13px/1.3 ui-monospace,monospace;letter-spacing:.7px;text-transform:uppercase;cursor:pointer;text-align:center}
    .byop-outline-btn:active{border-style:inset}
    .byop-query-toggle{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:100%;min-height:64px;padding:11px;
      background:#05050d;border:2px solid #e0b64c;color:#f3dfa4;font:bold 13.5px/1.35 ui-monospace,monospace;letter-spacing:.3px;
      text-transform:uppercase;cursor:pointer;text-align:center;overflow-wrap:anywhere}
    .byop-query-toggle:active{border-style:inset}
    .byop-copy-hint{font:bold 10px/1.2 ui-monospace,monospace;letter-spacing:.7px;color:#7ef0a2;text-transform:uppercase}
    .byop-or{margin:0;text-align:center;color:#c9a75a;font:bold 11px/1.2 ui-monospace,monospace;letter-spacing:1px;text-transform:uppercase}
    .byop-help{gap:11px}
    .byop-help h2{text-align:center}
    .byop-help .byop-copy{text-align:center}
    .byop-step{display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;background:#05050d;border:2px solid #3c3a5c;
      color:#e2dcf2;text-align:left;font:bold 13px/1.3 ui-monospace,monospace;letter-spacing:.4px;cursor:pointer;text-transform:uppercase}
    .byop-step .num{flex:0 0 auto;width:22px;height:22px;display:grid;place-items:center;border:2px solid #3c3a5c;color:#9bb7e8;font-size:12px}
    .byop-step .text{display:flex;flex-direction:column;gap:2px;min-width:0}
    .byop-step .text small{font:400 11px/1.3 ui-monospace,monospace;letter-spacing:0;color:#9b95b5;text-transform:none}
    .byop-step .chev{margin-left:auto;color:#6a6890;font-size:18px;line-height:1}
    .byop-step.on{border-color:#e0b64c;color:#f3dfa4}
    .byop-step.on .num{border-color:#e0b64c;color:#f3dfa4}
    .byop-step.done{border-color:#2f7a46;color:#7ef0a2}
    .byop-step.done .num{border-color:#2f7a46;color:#7ef0a2}
    .byop-step[disabled]{opacity:.45;pointer-events:none}
    .byop-table{display:grid;gap:0;border:1px solid #3c3a5c;background:#05050d}
    .byop-table div{display:flex;justify-content:space-between;gap:12px;padding:8px 10px;border-top:1px solid #221e38;font:12px/1.4 ui-monospace,monospace}
    .byop-table div:first-child{border-top:0}
    .byop-table dt{color:#9b95b5;white-space:nowrap}
    .byop-table dd{margin:0;color:#e2dcf2;text-align:right}
    .byop-queries{display:flex;flex-direction:column;gap:6px}
    .byop-query{display:flex;align-items:center;gap:6px;flex-wrap:wrap;background:#05050d;border:1px solid #3c3a5c;padding:7px 8px}
    .byop-query code{flex:1 1 100%;font:12px/1.4 ui-monospace,monospace;color:#c8e6ff;overflow-wrap:anywhere}
    .byop-mini{display:inline-flex;align-items:center;justify-content:center;min-height:30px;padding:4px 8px;background:#12111d;color:#cfc9dd;
      border:1px solid #55527a;font:bold 10px/1.2 ui-monospace,monospace;letter-spacing:.7px;text-transform:uppercase;cursor:pointer;text-decoration:none}
    .byop-mini:active{border-style:inset}
    .byop-progress{width:100%;height:12px;background:#1a1830;border:1px solid #9393b6;overflow:hidden;margin:2px 0}
    .byop-progress span{display:block;height:100%;width:0;background:linear-gradient(#63e06b,#1f9f3f);transition:width .2s linear}
    .byop-indeterminate span{width:32%;animation:byop-progress 1.3s ease-in-out infinite alternate}
    @keyframes byop-progress{from{transform:translateX(-100%)}to{transform:translateX(320%)}}
    #byop-text{margin:0;color:#e2dcf2;font-size:13px;line-height:1.5;min-height:1.5em}
    #byop-text.error{color:#ff9a9a}
    #byop-phase{color:#9adf9a}
    .byop-linkrow{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:2px}
    .byop-legal{display:flex;flex-direction:column;gap:9px}
    .byop-legal p{margin:0;color:#cfc9dd;font:12.5px/1.5 ui-monospace,monospace}
    #byop-launch #byop-diag{display:none}
    #byop-launch #byop-diag[data-available="true"]{display:inline-flex}
    @media (orientation:landscape) and (min-width:700px){
      #byop-frame{width:min(960px,calc(100vw - 24px));flex-direction:row;max-height:calc(100dvh - 12px)}
      #byop-frame .byop-cover{width:44%;height:100%;max-height:none;object-fit:contain;border-bottom:0;border-right:2px solid #5d5a86;background:#02030a}
      #byop-frame .byop-inner{flex:1 1 auto;overflow:auto;justify-content:center}
    }
    #byop-report{position:fixed;inset:0;z-index:10002;background:#000f;color:#fff;display:flex;flex-direction:column;gap:10px;padding:max(16px,env(safe-area-inset-top)) 14px max(16px,env(safe-area-inset-bottom));font:11px/1.4 monospace}
    #byop-report[hidden]{display:none}
    #byop-report textarea{flex:1;width:100%;min-height:0;background:#0b0b10;color:#e8e8f0;border:1px solid #9393b6;padding:10px;font:11px/1.35 monospace;white-space:pre;user-select:text;-webkit-user-select:text}
    #byop-report .byop-report-actions{display:flex;gap:10px;justify-content:center}
    #byop-report button{padding:12px 20px;background:#9393b6;color:#000;border:2px outset #ddd;font:bold 14px monospace}
    #launch{display:none!important}`;
  document.head.append(style);
  const legacyLaunch = document.getElementById('launch');
  if (legacyLaunch) legacyLaunch.hidden = true;
  const bootCanvas = document.getElementById('canvas');
  if (bootCanvas) bootCanvas.style.visibility = 'hidden';

  const panel = document.createElement('div');
  panel.id = 'byop-launch';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', 'Dune — The Battle for Arrakis');
  panel.dataset.screen = 'progress';
  panel.innerHTML = `
    <div class="byop-space" aria-hidden="true"></div>
    <div class="byop-veil" aria-hidden="true"></div>
    <div id="byop-frame" class="byop-frame">
      <img class="byop-cover byop-logo" src="./ui-assets/screen-assets/art/title-complete-without-choices.png"
           width="320" height="224" alt="">
      <div class="byop-inner">
        <div class="byop-toprow">
          <span class="byop-kicker" data-copy="kicker"></span>
          <div class="byop-lang" id="byop-lang" role="group">
            <button type="button" data-lang="ru" lang="ru">РУС</button>
            <button type="button" data-lang="en" lang="en">ENG</button>
          </div>
        </div>

        <section id="byop-screen-install" class="byop-screen">
          <div class="byop-approw">
            <img id="byop-appicon" class="byop-appicon" src="./icons/dune-192.png" width="56" height="56" alt="">
            <h2 data-copy="installTitle"></h2>
          </div>
          <div id="byop-install-ios">
            <p class="byop-label" data-copy="installCoverTitle"></p>
            <ol class="byop-steps" id="byop-install-steps"></ol>
          </div>
          <div id="byop-install-android" hidden>
            <p class="byop-label" data-copy="installAndroidTitle"></p>
            <p class="byop-copy byop-small" data-copy="installAndroidNote"></p>
            <button id="byop-install-android-btn" class="byop-btn" type="button" hidden data-copy="installAppBtn"></button>
            <p id="byop-install-android-manual" class="byop-copy byop-small" data-copy="installAndroidManual"></p>
          </div>
          <div id="byop-install-desktop" hidden>
            <p class="byop-copy byop-small" data-copy="installDesktopHint"></p>
          </div>
          <p id="byop-install-status" class="byop-copy byop-small" hidden></p>
          <div class="byop-actions">
            <button id="byop-install-about" class="byop-link" type="button" data-copy="aboutButton"></button>
          </div>
        </section>

        <section id="byop-screen-card" class="byop-screen" hidden>
          <h2 data-copy="cardName"></h2>
          <button id="byop-add-rom" class="byop-file-button" type="button">
            <span class="byop-add-title" data-copy="addRomTitle"></span>
            <small class="byop-add-formats" data-copy="addRomFormats"></small>
          </button>
          <input id="byop-rom" type="file" accept=".gen,.bin,.md,.rom,.zip,application/zip,application/octet-stream" hidden>
          <div id="byop-rom-done" class="byop-step done" hidden>
            <span class="num">✓</span>
            <span class="text"><span data-copy="romAdded"></span><small id="byop-rom-done-desc"></small></span>
          </div>
          <button id="byop-start-saved" class="byop-btn" type="button" hidden data-copy="play"></button>
          <button id="byop-change" class="byop-btn secondary" type="button" hidden data-copy="changeRom"></button>
          <button id="byop-find-rom" class="byop-outline-btn" type="button" data-copy="findRom"></button>
          <button id="byop-card-about" class="byop-link" type="button" data-copy="aboutButton"></button>
        </section>

        <section id="byop-screen-rom-help" class="byop-screen byop-help" hidden>
          <h2 data-copy="helpTitle"></h2>
          <p class="byop-copy byop-small" data-copy="helpIntro"></p>
          <p class="byop-label" data-copy="searchLabel"></p>
          <div id="byop-queries" class="byop-queries"></div>
          <p class="byop-copy byop-small" data-copy="helpDownload"></p>
          <button id="byop-rom-help-back" class="byop-btn secondary" type="button" data-copy="back"></button>
        </section>

        <section id="byop-screen-about" class="byop-screen byop-legal" hidden>
          <h2 data-copy="aboutTitle"></h2>
          <div id="byop-about-body"></div>
          <div class="byop-actions">
            <a id="byop-about-repo" class="byop-btn" href="${BOOT_REPO_URL}" target="_blank" rel="noopener" data-copy="aboutRepo"></a>
          </div>
          <button id="byop-about-back" class="byop-link" type="button" data-copy="back"></button>
        </section>

        <section id="byop-screen-progress" class="byop-screen" hidden>
          <h2 data-copy="progressTitle"></h2>
          <div id="byop-progress" class="byop-progress byop-indeterminate" role="progressbar"><span id="byop-fill"></span></div>
          <p id="byop-text"></p>
          <p id="byop-hint" class="byop-copy byop-small"></p>
          <p id="byop-phase" class="byop-copy byop-small" hidden></p>
          <p id="byop-firstrun" class="byop-copy byop-small" hidden data-copy="firstRun"></p>
          <div class="byop-linkrow">
            <button id="byop-retry" class="byop-btn secondary" type="button" hidden data-copy="retry"></button>
            <button id="byop-back-rom" class="byop-mini" type="button" hidden data-copy="backRom"></button>
            <button id="byop-diag" class="byop-mini" type="button" hidden data-copy="diagnostics"></button>
          </div>
        </section>
      </div>
    </div>`;
  document.body.append(panel);

  ui.panel = panel;
  ui.kicker = panel.querySelector('.byop-kicker');
  ui.text = panel.querySelector('#byop-text');
  ui.input = panel.querySelector('#byop-rom');
  ui.inputHelp = null;
  ui.progress = panel.querySelector('#byop-progress');
  ui.fill = panel.querySelector('#byop-fill');
  ui.hint = panel.querySelector('#byop-hint');
  ui.retry = panel.querySelector('#byop-retry');
  ui.phase = panel.querySelector('#byop-phase');
  ui.firstRun = panel.querySelector('#byop-firstrun');
  ui.diag = panel.querySelector('#byop-diag');
  ui.startSaved = panel.querySelector('#byop-start-saved');
  ui.change = panel.querySelector('#byop-change');
  ui.addRom = panel.querySelector('#byop-add-rom');
  ui.findRom = panel.querySelector('#byop-find-rom');
  ui.romDone = panel.querySelector('#byop-rom-done');
  ui.romDoneDesc = panel.querySelector('#byop-rom-done-desc');
  ui.installStatus = panel.querySelector('#byop-install-status');
  ui.installAndroid = panel.querySelector('#byop-install-android');
  ui.installAndroidBtn = panel.querySelector('#byop-install-android-btn');
  ui.installIos = panel.querySelector('#byop-install-ios');
  ui.installDesktop = panel.querySelector('#byop-install-desktop');
  ui.installAndroidManual = panel.querySelector('#byop-install-android-manual');
  ui.lang = panel.querySelector('#byop-lang');
  ui.queries = panel.querySelector('#byop-queries');
  ui.backRom = panel.querySelector('#byop-back-rom');
  ui.aboutBody = panel.querySelector('#byop-about-body');
  ui.screens = {
    install: panel.querySelector('#byop-screen-install'),
    card: panel.querySelector('#byop-screen-card'),
    'rom-help': panel.querySelector('#byop-screen-rom-help'),
    about: panel.querySelector('#byop-screen-about'),
    progress: panel.querySelector('#byop-screen-progress'),
  };
  ui.phase.hidden = true;
  ui.progress.classList.add('byop-indeterminate');

  let language = bootLanguage();
  let installed = isInstalledWindow({ win: window, doc: document, nav: navigator }) || bootStoredInstalled();
  let installPrompt = null;
  let installBusy = false;
  let previousScreen = 'card';

  const screenLabel = (name) => (name === 'install' ? bootText('installTitle')
    : name === 'card' ? bootText('cardName')
      : name === 'about' ? bootText('aboutTitle')
        : name === 'rom-help' ? bootText('helpTitle')
          : bootText('progressTitle'));
  function showScreen(name) {
    if (name !== 'about') previousScreen = name;
    state.view = name;
    panel.hidden = false;
    for (const [key, element] of Object.entries(ui.screens)) element.hidden = key !== name;
    // The card carries the full game name itself; the brand kicker above it
    // would print the same title a second time.
    if (ui.kicker) ui.kicker.hidden = name === 'card';
    panel.dataset.screen = name;
    panel.setAttribute('aria-label', screenLabel(name));
    if (name !== 'progress') {
      ui.progress.hidden = false;
      ui.progress.classList.add('byop-indeterminate');
    }
  }
  ui.showScreen = showScreen;

  function renderInstallSteps() {
    const body = (element, text) => {
      element.innerHTML = String(text ?? '').replace(/\{(safari|chrome|share|home)\}/g,
        (match, name) => BOOT_INSTALL_ICONS[name] || '');
    };
    const list = panel.querySelector('#byop-install-steps');
    list.replaceChildren();
    for (const text of [bootText('installStep1'), bootText('installStep2'), bootText('installStep3'), bootText('installStep4')]) {
      const item = document.createElement('li');
      const span = document.createElement('span');
      span.className = 'byop-step-body';
      body(span, text);
      item.append(span);
      list.append(item);
    }
  }

  function installKind() {
    return installationKind(navigator);
  }
  function renderInstallScreen() {
    renderInstallSteps();
    for (const button of ui.lang.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.lang === language));
      button.setAttribute('aria-label', button.dataset.lang === 'ru' ? 'Русский' : 'English');
    }
    const kind = installKind();
    const android = kind === 'android' || kind === 'android-chrome' || kind === 'samsung';
    const apple = kind === 'apple';
    ui.installIos.hidden = !apple;
    ui.installAndroid.hidden = !android;
    ui.installDesktop.hidden = apple || android;
    ui.installAndroidBtn.hidden = !android || !installPrompt || installed;
    if (ui.installAndroidManual) ui.installAndroidManual.hidden = !android || !!installPrompt;
    ui.installStatus.hidden = !installed;
    ui.installStatus.textContent = installed ? bootText('installSuccess') : '';
    panel.dataset.installKind = kind;
    panel.dataset.installed = installed ? '1' : '0';
    panel.dataset.installPrompt = installPrompt ? '1' : '0';
    // iPhone/iPad: numbered Share→Home Screen steps; Android: install button or
    // the browser-menu fallback; desktop: the browser install menu hint.
  }

  function renderQueries() {
    ui.queries.replaceChildren();
    const copyQuery = async (query, hint) => {
      let copied = false;
      try { await navigator.clipboard.writeText(query); copied = true; } catch { /* fallback */ }
      if (!copied) {
        try {
          const area = document.createElement('textarea');
          area.value = query;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.append(area);
          area.select();
          copied = document.execCommand('copy');
          area.remove();
        } catch { copied = false; }
      }
      hint.textContent = copied ? bootText('copiedQuery') : '';
      hint.hidden = !copied;
      if (copied) setTimeout(() => { hint.hidden = true; }, 1800);
    };
    BOOT_QUERIES.forEach((query, index) => {
      if (index > 0) {
        const or = document.createElement('p');
        or.className = 'byop-or';
        or.textContent = bootText('helpOr');
        ui.queries.append(or);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'byop-query-toggle';
      button.dataset.query = query;
      const text = document.createElement('span');
      text.textContent = query;
      const hint = document.createElement('small');
      hint.className = 'byop-copy-hint';
      hint.hidden = true;
      button.append(text, hint);
      button.addEventListener('click', () => copyQuery(query, hint));
      ui.queries.append(button);
    });
  }

  function renderAbout() {
    const body = panel.querySelector('#byop-about-body');
    body.replaceChildren();
    for (const paragraph of bootText('aboutBody')) {
      const p = document.createElement('p');
      p.textContent = paragraph;
      body.append(p);
    }
  }

  function renderCard() {
    const saved = state.savedRom;
    ui.addRom.hidden = !!saved;
    ui.romDone.hidden = !saved;
    ui.startSaved.hidden = !saved;
    ui.change.hidden = !saved;
    if (saved) ui.romDoneDesc.textContent = saved.name || 'Dune (USA).gen';
  }

  function renderCopy() {
    document.documentElement.lang = language;
    for (const button of ui.lang.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.lang === language));
    }
    for (const element of panel.querySelectorAll('[data-copy]')) {
      const value = bootText(element.dataset.copy);
      if (typeof value === 'string') element.textContent = value;
    }
    renderInstallSteps();
    renderQueries();
    renderAbout();
    renderCard();
    renderInstallScreen();
    renderReportLabels();
  }

  function setLanguage(next) {
    language = next === 'ru' ? 'ru' : 'en';
    try { localStorage.setItem(BOOT_LANGUAGE_KEY, language); } catch { /* private */ }
    renderCopy();
  }

  function showCard() { renderCard(); showScreen('card'); }
  function showInstallOrCard() {
    if (installed) {
      if (state.savedRom) startSavedRom();
      else showCard();
    } else {
      renderInstallScreen();
      showScreen('install');
    }
  }
  ui.showCard = showCard;
  ui.showInstallOrCard = showInstallOrCard;
  ui.renderCard = renderCard;
  ui.renderRomState = renderCard;

  async function requestInstall() {
    if (installBusy) return;
    if (installed) { bootRememberInstalled(); showCard(); return; }
    if (!installPrompt) { renderInstallScreen(); return; }
    installBusy = true;
    const prompt = installPrompt;
    installPrompt = null;
    try {
      prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') {
        installed = true;
        bootRememberInstalled();
        renderInstallScreen();
        showCard();
      } else {
        renderInstallScreen();
      }
    } catch { renderInstallScreen(); }
    installBusy = false;
  }

  ui.input.addEventListener('change', () => {
    const file = ui.input.files?.[0];
    if (file) handleRomFile(file);
    ui.input.value = '';
  });
  const chooseFile = () => { ui.input.value = ''; ui.input.click(); };
  ui.addRom.addEventListener('click', chooseFile);
  ui.findRom.addEventListener('click', () => showScreen('rom-help'));
  ui.change.addEventListener('click', chooseFile);
  ui.startSaved.addEventListener('click', () => startSavedRom());
  ui.installAndroidBtn.addEventListener('click', requestInstall);
  panel.querySelector('#byop-install-about').addEventListener('click', () => showScreen('about'));
  panel.querySelector('#byop-card-about').addEventListener('click', () => showScreen('about'));
  panel.querySelector('#byop-about-back').addEventListener('click', () => showScreen(previousScreen === 'about' ? 'card' : previousScreen));
  panel.querySelector('#byop-rom-help-back').addEventListener('click', () => showScreen('card'));
  ui.backRom.addEventListener('click', () => {
    state.error = null;
    if (ui.text) { ui.text.classList.remove('error'); ui.text.textContent = ''; }
    ui.retry.hidden = true;
    ui.backRom.hidden = true;
    showCard();
  });
  ui.retry.addEventListener('click', () => {
    state.error = null;
    resetUi();
  });
  for (const button of ui.lang.querySelectorAll('button')) {
    button.addEventListener('click', () => setLanguage(button.dataset.lang));
  }
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    renderInstallScreen();
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = null;
    installed = true;
    bootRememberInstalled();
    renderInstallScreen();
    if (state.savedRom) startSavedRom();
    else showCard();
  });
  const standaloneQuery = window.matchMedia?.('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)');
  standaloneQuery?.addEventListener?.('change', () => {
    const standalone = isInstalledWindow({ win: window, doc: document, nav: navigator });
    if (standalone && !installed) {
      installed = true;
      bootRememberInstalled();
      if (state.savedRom) startSavedRom(); else showCard();
    }
  });
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.view === 'about') { event.preventDefault(); showScreen(previousScreen); }
  });
  for (const screen of [ui.screens.card, ui.screens['rom-help']]) {
    for (const type of ['dragenter', 'dragover']) screen.addEventListener(type, (event) => event.preventDefault());
    screen.addEventListener('drop', (event) => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (file) handleRomFile(file);
    });
  }

  // Diagnostic report (phones have no devtools) — same as before.
  const report = document.createElement('div');
  report.id = 'byop-report';
  report.hidden = true;
  report.innerHTML = '<textarea id="byop-report-text" readonly spellcheck="false"></textarea>' +
    '<div class="byop-report-actions"><button type="button" id="byop-force-menu"></button>' +
    '<button type="button" id="byop-copy-report"></button>' +
    '<button type="button" id="byop-close-report"></button></div>';
  document.body.append(report);
  const reportText = report.querySelector('#byop-report-text');
  const copyStatus = document.createElement('p');
  copyStatus.className = 'byop-small';
  report.append(copyStatus);
  function renderReportLabels() {
    const labels = language === 'ru'
      ? { menu: 'ПОКАЗАТЬ МЕНЮ', copy: 'СКОПИРОВАТЬ ОТЧЁТ', close: 'ЗАКРЫТЬ' }
      : { menu: 'SHOW MENU', copy: 'COPY REPORT', close: 'CLOSE' };
    report.querySelector('#byop-force-menu').textContent = labels.menu;
    report.querySelector('#byop-copy-report').textContent = labels.copy;
    report.querySelector('#byop-close-report').textContent = labels.close;
  }
  function reportPayload() {
    const rich = typeof window.__DUNE_ERROR_REPORT__ === 'function' ? window.__DUNE_ERROR_REPORT__() : null;
    if (rich) return rich;
    return JSON.stringify({
      url: location.href, ua: navigator.userAgent,
      env: { screen: [screen.width, screen.height], window: [innerWidth, innerHeight], dpr: devicePixelRatio, hidden: document.hidden },
      byop: window.__BYOP_STATUS__ ?? null, timeline: window.__BYOP_TIMELINE__ || [],
      error: window.__BYOP_ERROR__ ?? null, errors: (window.__DUNE_ERRORS__ || []).slice(0, 20),
    }, null, 2);
  }
  function openReport() {
    reportText.value = reportPayload();
    copyStatus.textContent = '';
    report.hidden = false;
  }
  window.__BYOP_OPEN_REPORT__ = openReport;
  report.querySelector('#byop-close-report').addEventListener('click', () => { report.hidden = true; });
  report.querySelector('#byop-force-menu').addEventListener('click', () => {
    const gameUi = window.__DUNE_UI__;
    try {
      if (gameUi && gameUi.element) gameUi.element.hidden = false;
      gameUi?.showHome?.();
      if (gameUi) gameUi.render?.(performance.now());
      window.__BYOP_FORCE_MENU__ = true;
    } catch (error) { copyStatus.textContent = 'Не удалось показать меню: ' + error.message; }
    report.hidden = true;
  });
  report.querySelector('#byop-copy-report').addEventListener('click', async () => {
    const text = reportText.value || reportPayload();
    reportText.value = text;
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch { /* fallback */ }
    if (!copied) {
      try { reportText.focus(); reportText.select(); copied = document.execCommand('copy'); } catch { copied = false; }
    }
    copyStatus.textContent = copied ? 'Отчёт скопирован.' : 'Текст выделен — нажмите «Копировать» в меню iOS.';
  });
  if (new URLSearchParams(location.search).has('diag')) {
    ui.diag.dataset.available = 'true';
    ui.diag.hidden = false;
    ui.diag.addEventListener('click', openReport);
  } else {
    ui.diag.hidden = true;
  }

  renderCopy();
  showScreen('progress');
  ui.text.textContent = bootText('checkingRom');
}

function resetUi() {
  state.error = null;
  ui.panel.hidden = false;
  if (ui.text) { ui.text.classList.remove('error'); ui.text.textContent = ''; }
  if (ui.hint) { ui.hint.hidden = true; ui.hint.textContent = ''; }
  if (ui.retry) ui.retry.hidden = true;
  if (ui.backRom) ui.backRom.hidden = true;
  if (ui.progress) ui.progress.classList.add('byop-indeterminate');
  if (ui.input) ui.input.value = '';
  ui.showInstallOrCard?.();
  setStatus('idle');
}

let bootStartedAt = performance.now();
/* Created inside the first real gesture (ROM pick/Start), so the browser does not
 * leave us with a suspended context after the long in-browser build. */
let prewarmedAudioContext = null;
function prewarmAudioContext() {
  if (prewarmedAudioContext && prewarmedAudioContext.state !== 'closed') {
    try { prewarmedAudioContext.resume?.()?.catch?.(() => {}); } catch { /* ignore */ }
    return prewarmedAudioContext;
  }
  prewarmedAudioContext = null;
  try {
    const Factory = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Factory) return null;
    prewarmedAudioContext = new Factory({ sampleRate: 48000, latencyHint: 'interactive' });
    try { prewarmedAudioContext.resume?.()?.catch?.(() => {}); } catch { /* ignore */ }
    window.__BYOP_AUDIO_CTX__ = prewarmedAudioContext;
    return prewarmedAudioContext;
  } catch { return null; }
}
for (const eventName of ['pointerdown', 'touchend', 'click', 'keydown']) {
  window.addEventListener(eventName, prewarmAudioContext, { capture: true });
}
function setStatus(phase, detail = '') {
  state.phase = phase;
  window.__BYOP_STATUS__ = { phase, detail };
  const text = detail || PHASE_LABELS[phase] || '';
  if (text) ui.text.textContent = text;
  if (ui.phase && ui.phase.textContent !== text) ui.phase.textContent = text;
  if (ui.firstRun) ui.firstRun.hidden = !['build', 'pyodide', 'unpack', 'fast-forward'].includes(phase);
  window.__BYOP_TIMELINE__ = window.__BYOP_TIMELINE__ || [];
  const now = Math.round(performance.now());
  const last = window.__BYOP_TIMELINE__[window.__BYOP_TIMELINE__.length - 1];
  if (!last || last.phase !== phase || last.detail !== text) window.__BYOP_TIMELINE__.push({ at: now, phase, detail: text });
  if (ui.phase && phase !== 'error' && bootStartedAt) {
    const seconds = Math.round((performance.now() - bootStartedAt) / 1000);
    if (seconds >= 8) ui.phase.textContent = `${text} · ${seconds} с`;
  }
}

function setProgress(fraction) {
  ui.progress.hidden = false;
  ui.progress.classList.remove('byop-indeterminate');
  ui.fill.style.width = `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`;
}

function fail(error) {
  state.error = error;
  state.building = false;
  console.error('[byop]', error);
  ui.showScreen?.('progress');
  ui.panel.hidden = false;
  ui.progress.hidden = true;
  ui.retry.hidden = false;
  ui.backRom.hidden = false;
  ui.text.classList.add('error');
  ui.text.textContent = `${bootText('failed')}: ${error?.message || error}`;
  ui.hint.hidden = true;
  setStatus('error', String(error?.message || error));
  window.__BYOP_ERROR__ = String(error?.message || error);
}

/* --------------------------------------------------------------- helpers -- */

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function cacheDir(name, { create = false } = {}) {
  const root = await navigator.storage.getDirectory();
  const rootDir = await root.getDirectoryHandle(CACHE_ROOT, { create });
  return rootDir.getDirectoryHandle(name, { create });
}

/** The built core cached by the worker (`web/app.mjs` uses the same location). */
async function readCachedGame(romSha) {
  const dir = await cacheDir(`rom-${romSha}`, { create: false });
  const file = await (await dir.getFileHandle('game.wasm')).getFile();
  return new Uint8Array(await file.arrayBuffer());
}

/** Legacy `frontend.state.bin` generated on this device for this exact core. */
async function readCachedFrontendState(romSha, gameSha) {
  const key = `frontend-${romSha.slice(0, 16)}-${gameSha.slice(0, 16)}.bin`;
  try {
    const dir = await cacheDir('legacy', { create: false });
    const file = await (await dir.getFileHandle(key)).getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length >= IGN_SAVE_BYTES) return bytes;
  } catch { /* fall through to IndexedDB */ }
  const bytes = await idbGet(`fixture-${key}`);
  return bytes && bytes.length >= IGN_SAVE_BYTES ? bytes : null;
}

async function writeCachedFrontendState(romSha, gameSha, bytes) {
  try {
    const dir = await cacheDir('legacy', { create: true });
    const handle = await dir.getFileHandle(`frontend-${romSha.slice(0, 16)}-${gameSha.slice(0, 16)}.bin`, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    console.warn('[byop] cannot cache the generated frontend state in OPFS:', error.message);
  }
  await idbPut(`fixture-frontend-${romSha.slice(0, 16)}-${gameSha.slice(0, 16)}.bin`, bytes);
}

/* On-device captured button cue (derived from the player's own ROM audio).
 * Never committed, never uploaded; it just saves the one-time capture per
 * ROM/core so subsequent launches have instant button feedback immediately. */
async function readCachedUiCue(romSha, gameSha) {
  if (!romSha) return null;
  const key = `ui-cue-${romSha.slice(0, 16)}-${(gameSha || '').slice(0, 16)}.bin`;
  try {
    const dir = await cacheDir('legacy', { create: false });
    const file = await (await dir.getFileHandle(key)).getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > 64) return bytes;
  } catch { /* fall through to IndexedDB */ }
  try {
    const bytes = await idbGet(key);
    return bytes && bytes.length > 64 ? bytes : null;
  } catch { return null; }
}

async function writeCachedUiCue(romSha, gameSha, bytes) {
  if (!romSha) return;
  const key = `ui-cue-${romSha.slice(0, 16)}-${(gameSha || '').slice(0, 16)}.bin`;
  try {
    const dir = await cacheDir('legacy', { create: true });
    const handle = await dir.getFileHandle(key, { create: true });
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  } catch (error) {
    console.warn('[byop] cannot cache the captured UI cue in OPFS:', error.message);
  }
  try { await idbPut(key, bytes); } catch { /* IndexedDB may be unavailable */ }
}

/* ---------------------------------------------- IndexedDB fallback cache -- */
// WebKit/iOS can expose OPFS but fail every write with UnknownError. IndexedDB
// is a second, widely available cache so those devices do not rebuild forever.

const IDB_NAME = 'dune-byop-cache';
const IDB_STORE = 'blobs';

function idbOpen() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbGet(key) {
  try {
    const db = await idbOpen();
    return await new Promise((resolve, reject) => {
      const request = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      request.onsuccess = () => resolve(request.result ? new Uint8Array(request.result) : null);
      request.onerror = () => reject(request.error);
    });
  } catch { return null; }
}

async function idbPut(key, bytes) {
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bytes, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* cache is best effort */ }
}

/* -------------------------------------------------------- saved ROM ----- */

/** Remember the validated ROM in OPFS so a reload does not ask for the file.
 *  It is stored on this device only and is never uploaded/cached by the SW. */
async function saveRomInput(romBytes, name) {
  try {
    const rootDir = await (await navigator.storage.getDirectory()).getDirectoryHandle(CACHE_ROOT, { create: true });
    const dir = await rootDir.getDirectoryHandle('rom-input', { create: true });
    const file = await dir.getFileHandle('rom.bin', { create: true });
    const writable = await file.createWritable();
    await writable.write(romBytes);
    await writable.close();
    const meta = await dir.getFileHandle('rom.json', { create: true });
    const metaWriter = await meta.createWritable();
    await metaWriter.write(new TextEncoder().encode(JSON.stringify({ name: name || 'Dune (USA).gen', sha256: KNOWN_ROM_SHA256, savedAt: Date.now() })));
    await metaWriter.close();
  } catch (error) {
    console.warn('[byop] cannot remember the ROM in OPFS, using IndexedDB:', error.message);
    await idbPut('rom', romBytes);
    try { localStorage.setItem('dune-byop-rom-name', name || 'Dune (USA).gen'); } catch { /* ignore */ }
  }
}

async function readSavedRom() {
  try {
    const rootDir = await (await navigator.storage.getDirectory()).getDirectoryHandle(CACHE_ROOT, { create: false });
    const dir = await rootDir.getDirectoryHandle('rom-input', { create: false });
    const bytes = new Uint8Array(await (await (await dir.getFileHandle('rom.bin')).getFile()).arrayBuffer());
    let name = 'Dune (USA).gen';
    try {
      const meta = JSON.parse(new TextDecoder().decode(await (await (await dir.getFileHandle('rom.json')).getFile()).arrayBuffer()));
      if (meta?.name) name = meta.name;
    } catch { /* name is optional */ }
    if (bytes.length !== ROM_BYTES) return null;
    const digest = await sha256Hex(bytes);
    if (digest !== KNOWN_ROM_SHA256) return null;
    return { bytes, name };
  } catch {
    const bytes = await idbGet('rom');
    if (!bytes || bytes.length !== ROM_BYTES) return null;
    const digest = await sha256Hex(bytes);
    if (digest !== KNOWN_ROM_SHA256) return null;
    let name = 'Dune (USA).gen';
    try { name = localStorage.getItem('dune-byop-rom-name') || name; } catch { /* ignore */ }
    return { bytes, name };
  }
}

async function offerSavedRom() {
  const saved = await readSavedRom();
  if (!saved) {
    state.savedRom = null;
    resetUi();
    return false;
  }
  state.savedRom = saved;
  ui.renderRomState?.();
  // The game starts only from the install gate: an installed app with a saved
  // ROM boots straight in, a browser tab without the install first shows the
  // install steps (the user asked to keep install-only entry).
  const installed = isInstalledWindow({ win: window, doc: document, nav: navigator })
    || navigator.webdriver === true || bootStoredInstalled();
  if (!installed) {
    ui.showScreen?.('install');
    return true;
  }
  ui.showScreen?.('progress');
  ui.text.textContent = '';
  setTimeout(() => { if (!state.building && !state.host) startSavedRom(); }, 0);
  return true;
}

function startSavedRom() {
  if (!state.savedRom || state.building || state.host) return;
  ui.startSaved.hidden = true;
  startRom(state.savedRom.bytes, state.savedRom.name, { saved: true });
}

/* The deployed reference pins the deterministic game core for THIS runtime.
 * A device may keep an older game.wasm in OPFS/IndexedDB across a deploy; using
 * it with the new runtime produced a silent, frozen game after an update. */
async function loadCoreReference() {
  const deployedBuild = document.querySelector('meta[name="dune-build"]')?.content || '';
  const versioned = deployedBuild ? './reference.json?v=' + encodeURIComponent(deployedBuild) : './reference.json';
  try {
    // The versioned URL misses the service-worker cache after a deploy, so the
    // validation data always describes the runtime that was actually shipped.
    let response = await fetch(versioned, { cache: 'no-store' });
    if (!response.ok) response = await fetch('./reference.json', { cache: 'no-store' });
    if (!response.ok) return null;
    const reference = await response.json();
    return Number.isSafeInteger(reference.expected_game_bytes) && typeof reference.expected_game_sha256 === 'string'
      ? reference
      : null;
  } catch { return null; }
}
function coreMatchesReference(bytes, sha, reference) {
  return !reference || (sha === reference.expected_game_sha256 && bytes.length === reference.expected_game_bytes);
}

/* ---------------------------------------------------------------- build --- */

function ensureWorker() {
  if (state.worker) return state.worker;
  // The recompiler worker lives at the BYOP root; its relative fetches
  // (reference.json, py-package.zip, vendor/pyodide/) then resolve there too.
  const worker = new Worker('./recompiler.worker.js', { type: 'module' });
  worker.addEventListener('message', (event) => {
    const message = event.data;
    if (message.type === 'state') {
      const label = message.label || PHASE_LABELS[message.phase] || '';
      const percent = Number.isFinite(message.fraction) ? ` ${Math.round(message.fraction * 100)}%` : '';
      setStatus(message.phase, label ? `${label}${percent}` : '');
      if (Number.isFinite(message.fraction)) setProgress(message.fraction);
    } else if (message.type === 'log') {
      console.log('[recompiler]', message.line);
    } else if (message.type === 'rom') {
      if (Number.isFinite(message.romBytes)) ui.hint.textContent = `ROM ${message.romBytes} байт · SHA-256 ${String(message.romSha256).slice(0, 16)}…`;
    }
  });
  state.worker = worker;
  return worker;
}

function buildCore(romBytes) {
  return new Promise((resolve, reject) => {
    const worker = ensureWorker();
    const onMessage = (event) => {
      const message = event.data;
      if (message.type === 'result') {
        worker.removeEventListener('message', onMessage);
        if (message.result?.ok) resolve(message.result);
        else reject(new Error(message.result?.error || 'сборка не удалась'));
      } else if (message.type === 'error') {
        worker.removeEventListener('message', onMessage);
        reject(new Error(message.message || 'сборка не удалась'));
      }
    };
    worker.addEventListener('message', onMessage);
    const copy = romBytes.slice();
    const buildId = document.querySelector('meta[name="dune-build"]')?.content || '';
    worker.postMessage({ type: 'build', romBytes: copy, force: false, build: buildId }, [copy.buffer]);
  });
}

/* ----------------------------------------------------------------- host --- */

async function bootHost(romBytes, gameBytes) {
  const canvas = document.getElementById('canvas');
  // Version the runtime URL like the rest of the deploy graph: a stale service
  // worker used to return the previous runtime.wasm for the new game core, which
  // froze the boot (no animation, no audio) exactly after an update.
  const deployedBuild = document.querySelector('meta[name="dune-build"]')?.content || '';
  const runtimeUrl = new URL('./runtime/runtime.wasm' + (deployedBuild ? '?v=' + encodeURIComponent(deployedBuild) : ''), import.meta.url).href;
  const host = new DuneHost({
    canvas,
    runtimeUrl,
    log: (line) => console.log('[host]', line),
  });
  await host.init({ gameBytes });
  await host.loadRomFromBytes(romBytes);
  host.boot();
  state.host = host;
  return host;
}

async function prepareFrontendState(host, romSha, gameSha) {
  const cached = await readCachedFrontendState(romSha, gameSha);
  window.__BYOP_FIXTURE__ = cached ? 'cached' : 'generated';
  if (cached) {
    if (!host.loadState(cached)) throw new Error('сохранённое состояние главного меню не принято ядром');
    // A fresh load reports the native scene as "unknown" until the game runs its
    // next poll (~100k instructions, a few frames); then it is back on "main".
    host.advanceSteps(120_000);
    setStatus('state', 'Состояние главного меню взято из памяти устройства');
    return cached;
  }
  setStatus('fast-forward', 'Прокручиваем оригинальное интро до главного меню');
  // Chunked on purpose: iPhone Safari kills the tab on a single very long
  // synchronous task, and the first launch (no cached fixture yet) used to do
  // all ~26M instructions in one go. Yielding keeps the boot screen alive.
  const chunk = 1_000_000;
  let advanced = 0;
  const readCampaign = () => {
    const pointer = host.exports.dune_web_campaign_json();
    const bytes = new Uint8Array(host.memory.buffer, pointer);
    let end = 0;
    while (end < bytes.length && bytes[end]) end += 1;
    return JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
  };
  for (let done = 0; done < FAST_FORWARD_INSTRUCTIONS; done += chunk) {
    host.advanceInstructions(chunk, { maxSteps: 300_000_000 });
    advanced = done + chunk;
    const percent = Math.min(99, Math.round((advanced / FAST_FORWARD_INSTRUCTIONS) * 100));
    setStatus('fast-forward', `Прокручиваем оригинальное интро… ${percent}%`);
    // Yield after every chunk so the progress line repaints on a slow phone.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Stop as soon as the native main menu is actually ready instead of always
    // running the full 26M instructions (roughly halves the iPhone first boot).
    if (done >= chunk && (done + chunk) % (chunk * 2) === 0) { const probe = readCampaign(); if (probe.scene === 'main' && probe.sceneReady === true) break; }
  }
  window.__BYOP_FAST_FORWARDED__ = advanced;
  const campaign = readCampaign();
  if (campaign.scene !== 'main' || campaign.sceneReady !== true) {
    throw new Error(`интро не дошло до главного меню (scene=${campaign.scene})`);
  }
  const bytes = host.saveState();
  if (!bytes || bytes.length < IGN_SAVE_BYTES) throw new Error('ядро не отдало состояние главного меню');
  await writeCachedFrontendState(romSha, gameSha, bytes);
  setStatus('state', `Состояние главного меню снято (${bytes.length} Б)`);
  return bytes;
}

/* Live startup (reference behaviour): the engine boots from reset and plays
 * the native intro with its music. The old frontend's `frontend.state.bin` is
 * captured from this live main menu the first time it is requested, instead of
 * being pre-generated by a silent fast-forward. */
function deferredFrontendFixture(host, romSha, gameSha, stateRef) {
  let capture = null;
  const snapshot = async () => {
    if (stateRef && stateRef.frontendState && stateRef.frontendState.length >= IGN_SAVE_BYTES) return stateRef.frontendState;
    if (capture) return capture;
    // A previous session already captured the main menu: use it immediately so
    // opening OPTIONS during the intro does not wait for this boot's intro.
    try {
      const cached = await readCachedFrontendState(romSha, gameSha);
      if (cached && cached.length >= IGN_SAVE_BYTES) {
        stateRef.frontendState = cached;
        window.__BYOP_FIXTURE__ = 'cached';
        return cached;
      }
    } catch { /* no cached fixture: fall through to the live capture */ }
    capture = (async () => {
      const readCampaign = () => {
        const pointer = host.exports.dune_web_campaign_json();
        const bytes = new Uint8Array(host.memory.buffer, pointer);
        let end = 0;
        while (end < bytes.length && bytes[end]) end += 1;
        return JSON.parse(new TextDecoder().decode(bytes.subarray(0, end)));
      };
      for (let attempt = 0; attempt < 900; attempt += 1) {
        const campaign = readCampaign();
        if (campaign.scene === 'main' && campaign.sceneReady === true) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const bytes = host.saveState();
      if (!bytes || bytes.length < IGN_SAVE_BYTES) throw new Error('ядро не отдало состояние главного меню');
      window.__BYOP_FIXTURE__ = 'live';
      writeCachedFrontendState(romSha, gameSha, bytes);
      setStatus('state', 'Главное меню снято с живого интро');
      return bytes;
    })();
    return capture;
  };
  return snapshot;
}

/* --------------------------------------------------------------- facade --- */

/**
 * Attach the old Emscripten `Module` surface to the BYOP runtime.
 *
 * Every `dune_*` runtime export becomes `Module._dune_*`, which is exactly what
 * the legacy frontend calls (`_dune_web_frame_rgb`, `_dune_save_state_to_buffer`,
 * `_dune_web_audio_worklet`, …).  The few APIs that also need host bookkeeping
 * are wrapped explicitly.
 */
/* ------------------------------------------------------- map field frame --- */

/**
 * Thin white line around the playable mission rectangle.
 *
 * The map overscan lets the player pan a little past the mission rectangle into
 * the black surround (runtime/adapters/em_web_camera.h). The reference old port
 * outlined its playfield; the user asked for the same neat hairline now that the
 * black strip is reachable. The line is drawn on a separate pointer-events:none
 * canvas above the game canvas, in device pixels: 1 CSS pixel wide, pure white,
 * at the exact mission-rectangle edges (native camera bounds + the native
 * 320x224 viewport). It only shows while a map edge is inside the viewport, so
 * it never appears inside the world or on menus; no mask/no fake cells.
 *
 * The rectangle is read from the native game RAM (the same words the game uses
 * to clamp its own camera): $E400/$E402 = camera x min/max, $E3FC/$E3FE = y.
 * Presentation only: nothing here feeds back into the emulated game.
 */
function installMapBorder(host) {
  const canvas = document.getElementById('canvas');
  if (!canvas || !document.body) return;
  document.getElementById('map-frame')?.remove();
  const overlay = document.createElement('canvas');
  overlay.id = 'map-frame';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2;display:none';
  document.body.append(overlay);
  const ctx = overlay.getContext('2d');
  if (!ctx) return;
  let rect = null;
  let rectReadAt = 0;
  let lastActive = null;
  let lastKey = '';
  const readRect = () => {
    try {
      const fields = host.abi?.fields || {};
      if (!host.exports?.dune_cpu_ptr || fields.OFF_RAM == null) return null;
      const base = host.exports.dune_cpu_ptr() + fields.OFF_RAM;
      const view = new DataView(host.memory.buffer);
      const word = (offset) => view.getUint16(base + offset, false);
      const xMin = word(0xe400), xMax = word(0xe402);
      const yMin = word(0xe3fc), yMax = word(0xe3fe);
      if (!(xMax > xMin) || !(yMax > yMin)) return null;
      return { xMin, xMax: xMax + 320, yMin, yMax: yMax + 224 };
    } catch { return null; }
  };
  const clear = () => {
    // Only the active->hidden transition needs work. The previous version
    // cleared the full physical canvas every rAF even after the layer was
    // hidden, which burned battery in every menu/pause screen.
    if (lastActive === true && overlay.width) ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (lastActive !== false) overlay.style.display = 'none';
    lastActive = false;
    lastKey = '';
  };
  const draw = () => {
    const ui = window.__DUNE_UI__;
    const hostRef = window.__DUNE_HOST || host;
    const active = !!ui && ui.view === 'native' && ui.displayed === 'map';
    if (!active) { clear(); return; }
    const camera = hostRef?.cameraDebug ? hostRef.cameraDebug() : null;
    if (!camera || !camera.map || !(camera.worldWidth > 0) || !(camera.scale > 0)) { clear(); return; }
    const bounds = canvas.getBoundingClientRect();
    if (!(bounds.width > 0) || !(bounds.height > 0)) { clear(); return; }
    const size = `${canvas.width}:${canvas.height}`;
    const key = [
      size, camera.cameraX, camera.cameraY, camera.left, camera.top, camera.scale,
      camera.minimap?.visible, camera.minimap?.x, camera.minimap?.y,
      camera.minimap?.width, camera.minimap?.height,
    ].join(':');
    // Direct runtime pans (tests, adapters) do not go through the host camera
    // version, so the cheap camera JSON is still consulted; only the expensive
    // full-screen clear/draw is skipped while the camera is unchanged.
    if (lastActive === true && lastKey === key) return;
    // object-fit: contain letterboxes when the backing aspect differs from the
    // CSS box (native 320x224 frames). The border only makes sense when the
    // expanded world raster fills the box, so require matching aspects.
    if (Math.abs(canvas.width / canvas.height - bounds.width / bounds.height) > 0.02) { clear(); return; }
    const now = performance.now();
    if (!rect || now - rectReadAt > 1000) { rect = readRect(); rectReadAt = now; }
    if (!rect) { clear(); return; }
    if (overlay.width !== canvas.width) overlay.width = canvas.width;
    if (overlay.height !== canvas.height) overlay.height = canvas.height;
    if (lastActive !== true) overlay.style.display = 'block';
    lastActive = true;
    lastKey = key;
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const sx = overlay.width / bounds.width;
    const sy = overlay.height / bounds.height;
    const scaleX = camera.scale * sx;
    const scaleY = camera.scale * sy;
    // One CSS pixel wide, neutral grey. Draw only the four sides of the
    // rectangle, each clipped to its own span (xMin..xMax / yMin..yMax): at a
    // corner the two sides meet and stop, instead of full-screen lines crossing
    // and continuing past the corner ("нахлёст" outside the map perimeter).
    const thickness = Math.max(1, Math.ceil(Math.min(sx, sy)));
    ctx.fillStyle = '#a0a0a0';
    const toX = (worldX) => (worldX - camera.left) * scaleX;
    const toY = (worldY) => (worldY - camera.top) * scaleY;
    const xMin = toX(rect.xMin), xMax = toX(rect.xMax);
    const yMin = toY(rect.yMin), yMax = toY(rect.yMax);
    const verticalTop = Math.max(0, Math.round(Math.min(yMin, yMax)));
    const verticalBottom = Math.min(overlay.height, Math.round(Math.max(yMin, yMax)));
    if (verticalBottom > verticalTop) {
      for (const x of [xMin, xMax]) {
        const px = Math.round(x);
        if (px < -thickness || px > overlay.width + thickness) continue;
        ctx.fillRect(px === overlay.width ? px - thickness : px, verticalTop, thickness, verticalBottom - verticalTop);
      }
    }
    const horizontalLeft = Math.max(0, Math.round(Math.min(xMin, xMax)));
    const horizontalRight = Math.min(overlay.width, Math.round(Math.max(xMin, xMax)));
    if (horizontalRight > horizontalLeft) {
      for (const y of [yMin, yMax]) {
        const py = Math.round(y);
        if (py < -thickness || py > overlay.height + thickness) continue;
        ctx.fillRect(horizontalLeft, py === overlay.height ? py - thickness : py, horizontalRight - horizontalLeft, thickness);
      }
    }
    // The frame belongs UNDER the minimap: the minimap is part of the native
    // frame below this overlay, so punch its rectangle back out (with a 1 px
    // margin) instead of drawing the hairline across it.
    const minimap = camera.minimap;
    if (minimap && minimap.visible && minimap.width > 0 && minimap.height > 0) {
      const pad = Math.max(1, thickness);
      ctx.clearRect(
        Math.round(minimap.x * sx) - pad,
        Math.round(minimap.y * sy) - pad,
        Math.round(minimap.width * sx) + pad * 2,
        Math.round(minimap.height * sy) + pad * 2,
      );
    }
  };
  const frame = () => { draw(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  window.addEventListener('beforeunload', () => { overlay.remove(); }, { once: true });
}

function attachFacade(Module, host) {
  if (!Module || Module.__byopAttached) return Module;
  Module.__byopAttached = true;
  host.uiModule = Module;
  try { host.__setupUiCue?.(); } catch { /* the captured cue is optional */ }
  const exports = host.exports;
  for (const name of Object.keys(exports)) {
    if (!name.startsWith('dune_')) continue;
    const value = exports[name];
    if (typeof value !== 'function') continue;
    Module[`_${name}`] = (...args) => value(...args);
  }

  // Linear memory can grow, so views must be created on every access.
  const memoryView = (name, Ctor) => Object.defineProperty(Module, name, {
    configurable: true,
    get: () => new Ctor(host.memory.buffer),
  });
  memoryView('HEAPU8', Uint8Array);
  memoryView('HEAPU32', Uint32Array);
  memoryView('HEAP32', Int32Array);
  Module.UTF8ToString = (pointer) => host.readCString(pointer);

  // Keep the path-A virtual SDL surface in sync with the CSS size the legacy
  // shell reports (the old Emscripten `emscripten_get_element_css_size` did the
  // same); camera/tap adapters then see real CSS pixels.
  Module._dune_web_zoom = (...args) => {
    window.__BYOP_ZOOM_AT__ = performance.now();
    try { window.__DUNE_HOST?.noteCameraMotion?.(); } catch { /* older host */ }
    return exports.dune_web_zoom(...args);
  };
  // The legacy shell calls the raw runtime exports for inertia/edge panning;
  // tell the host so the expanded map can switch to 60 fps while the camera is
  // actually moving (and back to 30 fps in idle).
  Module._dune_web_pan = (...args) => {
    try { window.__DUNE_HOST?.noteCameraMotion?.(); } catch { /* older host */ }
    return exports.dune_web_pan(...args);
  };
  Module._dune_web_begin = (...args) => {
    try { window.__DUNE_HOST?.noteCameraMotion?.(); } catch { /* older host */ }
    return exports.dune_web_begin(...args);
  };

  Module._dune_web_resize = (width, height) => {
    if (host.virtualWindow) {
      host.virtualWindow.width = Math.max(1, Math.round(width));
      host.virtualWindow.height = Math.max(1, Math.round(height));
    }
    return exports.dune_web_resize(width, height);
  };

  // Saving/loading goes through the host so metrics and the audio bridge stay in
  // sync (the legacy frontend writes the payload into HEAPU8 first, which is the
  // same linear memory the host reads).
  Module._dune_save_state_to_buffer = () => exports.dune_save_state_to_buffer();
  Module._dune_get_save_buffer = () => exports.dune_get_save_buffer();
  Module._dune_load_state_from_buffer = (size) => {
    const ok = exports.dune_load_state_from_buffer(size);
    if (ok) {
      // A loaded snapshot reports scene 'unknown' until the game runs a few
      // frames (the reference frontend polls until main). Path A must advance
      // the machine here, otherwise routes like pause -> MAIN MENU never match.
      host.advanceSteps(180_000);
      try { host.audio?.flush?.(); } catch { /* audio is optional */ }
    }
    return ok;
  };

  // The legacy AudioWorklet bridge needs the Emscripten `SDL2` object; path A
  // has no SDL, so the bridge falls back to silent SDL output.  Expose the
  // native level setter so the frontend's MUSIC/SOUND controls still reach the
  // synth, and let our DuneAudio bridge own the actual PCM output.
  Module._dune_web_audio_levels = (music, sound) => {
    try { host.audio?.setLevels?.(music, sound); } catch { /* ignore */ }
    return exports.dune_web_audio_levels(music, sound);
  };
  return Module;
}

/* -------------------------------------------------------------- plumbing -- */

function installFetchFixture(fixtureLoader) {
  const original = window.fetch.bind(window);
  let fixturePromise = null;
  let fixtureBytes = null;
  // A Response body is single-use. The legacy frontend asks for the main-menu
  // snapshot more than once (its own startup plus OPTIONS after a fast
  // pause -> main return), so a second fetch must get a fresh Response over the
  // same bytes instead of "body stream already read".
  const fixtureResponse = () => {
    if (!fixturePromise) {
      fixturePromise = Promise.resolve().then(fixtureLoader).then((bytes) => { fixtureBytes = bytes; });
    }
    return fixturePromise.then(() => new Response(new Blob([fixtureBytes], { type: 'application/octet-stream' }), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } }));
  };
  // The old site published a few ROM-derived native snapshots (credits/demo)
  // that BYOP must not commit. They are served from the same origin by the old
  // deployment, so credits replay can still use them when that site is online;
  // locally/offline the fetch fails and the old frontend shows its own error.
  const LEGACY_FIXTURE = /(^|\/)(credits\/house-[012]\.state\.bin|demo-harkonnen\.state\.bin|demo\.state\.bin)(?:[?#]|$)/;
  const legacyFetch = async (raw, input, init) => {
    let response = null;
    try { response = await original(input, init); } catch (error) { if (!LEGACY_FIXTURE.test(raw)) throw error; }
    if (response?.ok || !LEGACY_FIXTURE.test(raw)) return response;
    try {
      const path = raw.replace(/^\.\//, '').replace(/^\/+/, '');
      const fallback = await original(new URL(`../dune-sega-web/${path}`, location.href).href, { cache: 'force-cache' });
      if (fallback.ok) return fallback;
    } catch { /* old site unavailable: keep the original 404 */ }
    return response;
  };
  window.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    if (typeof raw === 'string' && /(^|\/)frontend\.state\.bin(?:[?#]|$)/.test(raw)) {
      return fixtureResponse();
    }
    return legacyFetch(raw, input, init);
  };
}

function installStartupHooks() {
  const startup = window.duneStartup;
  if (!startup) return;
  const finish = startup.finish.bind(startup);
  startup.finish = () => {
    finish();
    hideBootScreen();
  };
  const fail = startup.fail.bind(startup);
  startup.fail = () => {
    fail();
    failScreen('Не удалось подготовить интерфейс');
  };
}

function hideBootScreen() {
  ui.panel.hidden = true;
  window.__BYOP_READY__ = true;
  const canvas = document.getElementById('canvas');
  if (canvas) canvas.style.visibility = '';
  // Drop the PCM queued during the build so the intro/menu starts in sync.
  try { window.__DUNE_HOST?.audio?.flush?.(); } catch { /* ignore */ }
}

function failScreen(message) {
  ui.showScreen?.('progress');
  ui.panel.hidden = false;
  ui.progress.hidden = true;
  ui.retry.hidden = false;
  ui.backRom.hidden = false;
  ui.text.classList.add('error');
  ui.text.textContent = message;
}

/* ------------------------------------------------------------------ main -- */

function isZipFile(file) {
  return /\.zip$/i.test(file.name || '') || /zip/i.test(file.type || '');
}

/** Accept a raw .gen dump or a .zip archive that contains it. */
async function handleRomFile(file) {
  if (!file || state.building) return;
  try {
    if (isZipFile(file)) {
      ui.showScreen?.('progress');
      ui.hint.hidden = true;
      ui.text.classList.remove('error');
      ui.text.textContent = bootText('unpacking');
      ui.progress.hidden = false;
      ui.progress.classList.add('byop-indeterminate');
      const archive = new Uint8Array(await file.arrayBuffer());
      const found = await extractRomFromZip(archive);
      if (found.bytes.length !== ROM_BYTES) {
        fail(new Error(`${bootText('wrongSize').replace('{size}', found.bytes.length)} (${found.name})`));
        return;
      }
      startRom(found.bytes, found.name);
      return;
    }
    if (file.size !== ROM_BYTES) {
      fail(new Error(bootText('wrongSize').replace('{size}', file.size)));
      return;
    }
    const romBytes = new Uint8Array(await file.arrayBuffer());
    startRom(romBytes, file.name);
  } catch (error) {
    fail(new Error(`${bootText('zipFailed')}: ${error?.message || error}`));
  }
}

async function chooseRom(file) {
  return handleRomFile(file);
}

async function startRom(romBytes, name, { saved = false } = {}) {
  if (state.building || state.host) return;
  state.building = true;
  state.error = null;
  ui.showScreen?.('progress');
  ui.text.classList.remove('error');
  ui.text.textContent = '';
  ui.hint.hidden = true;
  ui.retry.hidden = true;
  ui.backRom.hidden = true;
  ui.progress.hidden = false;
  ui.progress.classList.add('byop-indeterminate');
  state.savedRom = { bytes: romBytes, name: name || 'Dune (USA).gen' };
  try {
    state.romBytes = romBytes;
    state.romSha = await sha256Hex(romBytes);
    if (state.romSha !== KNOWN_ROM_SHA256) {
      throw new Error('этот дамп не поддерживается — нужна USA-версия Dune: The Battle for Arrakis');
    }
    ui.hint.textContent = `ROM ${romBytes.length} байт · SHA-256 ${state.romSha.slice(0, 16)}…`;
    state.coreReference = await loadCoreReference();
    window.__BYOP_ROM_SHA__ = state.romSha;
    saveRomInput(romBytes, name);
    // If this ROM was built before, use the cached core directly: no Worker,
    // no Pyodide, no network. This makes repeat launches instant and lets the
    // game start fully offline.
    try {
      const cached = await readCachedGame(state.romSha);
      if (cached && cached.length > 1024) {
        const sha = await sha256Hex(cached);
        if (coreMatchesReference(cached, sha, state.coreReference)) {
          state.gameBytes = cached;
          state.gameSha = sha;
          setStatus('cache_read', 'Игра уже собрана — запускаем из памяти устройства');
        } else {
          console.warn('[byop] cached core belongs to an older runtime; rebuilding');
          state.staleCore = true;
        }
      }
    } catch { /* no OPFS cache yet */ }
    if (!state.gameBytes) {
      const idbCore = await idbGet(`core-${state.romSha}`);
      if (idbCore && idbCore.length > 1024) {
        const sha = await sha256Hex(idbCore);
        if (coreMatchesReference(idbCore, sha, state.coreReference)) {
          state.gameBytes = idbCore;
          state.gameSha = sha;
          setStatus('cache_read', 'Игра уже собрана — запускаем из памяти устройства');
        } else {
          console.warn('[byop] cached IndexedDB core belongs to an older runtime; rebuilding');
          state.staleCore = true;
        }
      }
    }

    if (!state.gameBytes) {
      setStatus('build', 'Собираем игру из ROM…');
      const result = await buildCore(romBytes);
      state.gameSha = result.output_sha256 || result.game_sha256;
      if (state.gameBytes && state.coreReference
        && !coreMatchesReference(state.gameBytes, state.gameSha, state.coreReference)) {
        // The worker built a core for an older runtime (stale SW/py-package).
        // Drop the stale offline shell once, then reload into a consistent graph.
        if (!sessionStorage.getItem('byop-core-repair')) {
          sessionStorage.setItem('byop-core-repair', '1');
          setStatus('cache', 'Обновляем устаревшие файлы игры…');
          try {
            const registrations = await navigator.serviceWorker?.getRegistrations?.() ?? [];
            await Promise.all(registrations.map((r) => r.unregister?.().catch(() => {})));
          } catch { /* ignore */ }
          try {
            const keys = await caches.keys();
            await Promise.all(keys.map((key) => caches.delete(key)));
          } catch { /* ignore */ }
          location.reload();
          return;
        }
        throw new Error('устаревшие файлы игры: обновите страницу');
      }
      // The worker transfers the built core back, so the game can start even if
      // this browser's OPFS is unusable (WebKit/iOS may fail createWritable).
      if (result.core_bytes && result.core_bytes.length > 1024) {
        state.gameBytes = result.core_bytes instanceof Uint8Array ? result.core_bytes : new Uint8Array(result.core_bytes);
      }
      // Release Pyodide and the worker as soon as the core is available: on an
      // iPhone the ~100 MB recompiler heap is exactly what pushes Safari into
      // killing the tab right after the first boot/music.
      try { state.worker?.terminate?.(); } catch { /* ignore */ }
      state.worker = null;
      console.log('[byop] recompiler worker released');
      if (!state.gameBytes) {
        setStatus('load', 'Загружаем ядро игры…');
        state.gameBytes = await readCachedGame(state.romSha);
      }
    }
    const gameBytes = state.gameBytes;
    if (!saved && gameBytes && gameBytes.length > 1024) idbPut(`core-${state.romSha}`, gameBytes);

    const host = await bootHost(romBytes, gameBytes);
    window.__DUNE_HOST = host;
    window.__BYOP_HOST__ = host;
    // Reuse the AudioContext that the first real gesture unlocked (the ROM
    // pick happens before the long in-browser build). A context created after
    // the build, outside the activation window, stays suspended on Safari/iOS
    // until the next tap — which sounded like "the game connects audio after a
    // few seconds". The same unlocked context is handed to the audio bridge.
    try {
      host.audio.audioContextFactory = () => prewarmAudioContext();
    } catch { /* audio is optional */ }
    setStatus('boot', 'Запускаем оригинальную игру…');
    // Reference startup: live native intro + music, no silent fast-forward.
    // The frontend main-menu fixture is captured from the live menu when the
    // legacy shell first asks for it.
    const fixtureLoader = deferredFrontendFixture(host, state.romSha, state.gameSha, state);
    installFetchFixture(fixtureLoader);

    // The legacy frontend owns the #canvas now: the host keeps emulating and
    // re-frames the native 320x224 screen (expanded overview on the mission map)
    // like the old SDL presentation did.
    host.setPresentation?.('native');
    // SPEC docs/specs/map-presentation.md: the old engine keeps the canvas at
    // physical (CSS x DPR) resolution and lets the GPU nearest-scale the world
    // raster texture. Reproduce that: compose the expanded frame at the world
    // raster's own resolution (runtime divisor -1), then host.drawExpandedFrame
    // uploads it to a physical-resolution canvas with drawImage. This is crisp
    // at every zoom (like the old SDL texture path) and does not resample the
    // world in software, so it stays fast.
    //
    // This is the reference presentation on every device, not only on phones:
    // the old SDL build always uploaded the 320x224-equivalent world raster as
    // a texture and nearest-scaled it to the CSS x DPR canvas, so desktop pixel
    // art stays crisp instead of being bilinearly resampled (which made the
    // desktop map visibly smoother than the old build).
    const dprForFrame = Math.min(globalThis.devicePixelRatio || 1, 3);
    const hidpiRequested = new URLSearchParams(location.search).has('hidpi');
    const hidpiFits = innerWidth * dprForFrame <= 4096 && innerHeight * dprForFrame <= 4096;
    if (hidpiRequested && hidpiFits) {
      try {
        host.exports.dune_web_set_expanded_output_divisor?.(1 / dprForFrame);
        host.setExpandedPhysical?.(false);
        window.__BYOP_HIDPI__ = 1 / dprForFrame;
      } catch (error) { console.warn('[byop] hidpi frame unavailable:', error.message); }
    } else {
      try {
        host.exports.dune_web_set_expanded_output_divisor?.(-1);
        host.setExpandedPhysical?.(true);
        window.__BYOP_FRAME_QUALITY__ = 'world-native';
        window.__BYOP_HIDPI__ = -1;
      } catch (error) { console.warn('[byop] world-raster frame unavailable:', error.message); }
    }
    // The map is redrawn at 30 fps in idle and 60 fps only while the camera
    // moves (host.noteCameraMotion); the old SDL presentation ran at refresh.
    host.expandedIntervalMs = 33;

    // Respect the player's saved MUSIC/SOUND levels instead of forcing 100%.
    const savedAudioLevels = () => {
      try {
        const value = JSON.parse(localStorage.getItem('dune-sega-audio-v1') || 'null');
        if (value?.version === 1 && [100, 50, 25, 10, 0].includes(value.music) && [100, 50, 25, 10, 0].includes(value.sound)) {
          return { music: value.music, sound: value.sound };
        }
      } catch { /* ignore */ }
      return { music: 100, sound: 100 };
    };

    // Tap-to-start: keep the normal startup screen (the HTML home over the
    // native title artwork) but hold the emulated machine, so the original
    // intro does not play until the player touches the screen.  The first
    // interaction starts the empty machine on the old startup screen; the same
    // trusted gesture unlocks the AudioContext, so the intro and its music begin
    // together with sound.  Menu buttons are not intercepted: their handlers run
    // in the same gesture and do exactly what they did before.  Automation and
    // ?tapstart=0 start immediately (tests), ?tapstart=1 forces the freeze.
    let machineStarted = false;
    const startMachine = (reason) => {
      if (machineStarted) return;
      machineStarted = true;
      try { host.start(); } catch (error) { console.warn('[byop] host start failed:', error?.message || error); }
      try { window.__BYOP_TAPSTART__ = { startedAt: performance.now(), reason }; } catch { /* diagnostics only */ }
      console.log('[byop] machine started after', reason);
    };
    const tapStartWanted = (() => {
      try {
        const params = new URLSearchParams(location.search);
        if (params.get('tapstart') === '0') return false;
        if (params.get('tapstart') === '1') return true;
      } catch { /* no URL/search support */ }
      return navigator.webdriver !== true;
    })();
    const canvasEl = document.getElementById('canvas');
    if (canvasEl) canvasEl.style.visibility = '';
    if (!tapStartWanted) {
      startMachine('automation');
    } else {
      window.__BYOP_TAPSTART__ = { startedAt: null, reason: null };
      const firstInteraction = (event) => {
        // Do not consume the event: a menu button's own handler must still run.
        for (const name of TAPSTART_EVENTS) window.removeEventListener(name, firstInteraction, true);
        // Unlock AudioContext inside the trusted gesture (iOS requirement) and
        // release the machine so the original intro starts now.
        try { host.audio?.enable?.(savedAudioLevels()); } catch { /* audio optional */ }
        startMachine(`first-${event?.type || 'interaction'}`);
      };
      for (const name of TAPSTART_EVENTS) window.addEventListener(name, firstInteraction, true);
      console.log('[byop] waiting for the first tap to start the intro');
    }
    // Hairline frame around the playable map rectangle (visible in the
    // overscan strip at the map edges; SPEC docs/specs/audio-ui-indicators.md R7).
    installMapBorder(host);

    const initialLevels = savedAudioLevels();
    // Instant, consistent button feedback: replay the game's own captured cue
    // from the AudioWorklet instead of waiting for the next native menu poll.
    // The capture needs the Module facade (created by the legacy shell) and a
    // running audio bridge, so the setup is retried from both sides.
    let uiCue = null;
    let uiCueStarting = null;
    const maybeSetupUiCue = () => {
      if (uiCue || uiCueStarting || !host.audio?.enabled || !host.uiModule || !state.romSha) return;
      uiCueStarting = (async () => {
        try {
          const { UiCue } = await import('./host/ui-cue.mjs?v=c8833eb25623');
          const cue = new UiCue({
            host,
            audio: host.audio,
            module: host.uiModule,
            exports: host.exports,
            cache: {
              load: () => readCachedUiCue(state.romSha, state.gameSha),
              save: (bytes) => writeCachedUiCue(state.romSha, state.gameSha, bytes),
            },
            log: (...args) => console.log('[byop] ui-cue', ...args),
          });
          cue.install();
          await cue.init();
          uiCue = cue;
          window.__BYOP_UI_CUE__ = cue;
          console.log('[byop] ui-cue', cue.ready ? 'ready (instant button feedback)' : 'armed: capturing the native button cue');
        } catch (error) {
          console.warn('[byop] ui-cue unavailable:', error.message);
          uiCueStarting = null;
        }
      })();
    };
    host.__setupUiCue = maybeSetupUiCue;
    // A gesture already happened (file picker click), so bring up audio once.
    host.audio?.enable?.(initialLevels).then(
      () => { console.log('[byop] audio enabled'); maybeSetupUiCue(); },
      (error) => { console.warn('[byop] audio unavailable:', error.message); if (prewarmedAudioContext?.state === 'closed') prewarmedAudioContext = null; },
    );
    // Chrome/Safari may keep the context suspended when the build took longer
    // than the user activation window: resume it on the first real gesture.
    // iOS only allows the first AudioContext resume inside a gesture. The build
    // can take minutes, so the original activation is gone by then; retry on
    // every gesture until the audio pipeline is actually enabled.
    let audioGestureBusy = false;
    const resumeAudioOnGesture = () => {
      if (audioGestureBusy) return;
      const levels = savedAudioLevels();
      const tryEnable = () => {
        try {
          host.audio?.enable?.(levels).then(
            () => { audioGestureBusy = false; console.log('[byop] audio enabled after gesture'); maybeSetupUiCue(); },
            (error) => { audioGestureBusy = false; if (prewarmedAudioContext?.state === 'closed') prewarmedAudioContext = null; console.warn('[byop] audio enable retry failed:', error?.message || error); },
          );
        } catch { audioGestureBusy = false; }
      };
      if (!host.audio?.enabled) {
        audioGestureBusy = true;
        setTimeout(() => { audioGestureBusy = false; }, 4000);
        try { host.audio?.resume?.()?.catch?.(() => {}); } catch { /* ignore */ }
        tryEnable();
        return;
      }
      // Already enabled: keep resuming until the context is actually running
      // (iOS may leave it suspended/interrupted after a long in-browser build).
      try { host.audio.resume?.()?.catch?.(() => {}); host.audio.pump?.(); } catch { /* ignore */ }
      if (host.audio.context?.state !== 'running') {
        audioGestureBusy = true;
        setTimeout(() => { audioGestureBusy = false; }, 4000);
        setTimeout(() => { audioGestureBusy = false; try { host.audio.resume?.()?.catch?.(() => {}); host.audio.pump?.(); } catch { /* ignore */ } }, 120);
      }
    };
    // Safari/iOS historically needs touchend/click as the activation gesture.
    for (const gestureEvent of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) {
      window.addEventListener(gestureEvent, resumeAudioOnGesture, { capture: true, passive: true });
    }
    // If the game is already running but the context fell back to suspended
    // (route load, interruption), resume on the next tick without requiring a
    // new gesture when the page is visible.
    const audioWatchdog = setInterval(() => {
      if (document.hidden || !host.audio?.enabled) return;
      try {
        if (host.audio.context?.state !== 'running') host.audio.resume?.()?.catch?.(() => {});
        host.audio.pump?.();
        maybeSetupUiCue();
      } catch { /* ignore */ }
    }, 1000);
    window.addEventListener('beforeunload', () => clearInterval(audioWatchdog));

    // Minimising the app must not leave a backlog: pause the device clock while
    // hidden, then drop queued PCM and restart cleanly on return (otherwise the
    // first seconds after resume sound delayed/garbled).
    const onVisibility = () => {
      try {
        if (document.hidden) {
          host.audio?.suspend?.();
          host.audio?.flush?.();
        } else {
          host.audio?.flush?.();
          host.audio?.resume?.()?.catch?.(() => {});
          setTimeout(() => host.audio?.pump?.(), 60);
        }
      } catch { /* audio is optional */ }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', () => { try { host.audio?.suspend?.(); } catch { /* ignore */ } });
    window.addEventListener('pageshow', () => { try { host.audio?.flush?.(); host.audio?.resume?.()?.catch?.(() => {}); } catch { /* ignore */ } });

    // The old engine received keyboard input through SDL; the BYOP runtime has no
    // SDL event pipe, so forward the original Sega pad bits ourselves. This is
    // what lets a desktop player advance the native intro/briefing with A/Start.
    const KEY_PAD = { KeyZ: 64, KeyX: 16, KeyC: 32, Enter: 128, NumpadEnter: 128 };
    const inNativeStoryScene = () => {
      const ui = window.__DUNE_UI__;
      const scene = ui?.state?.scene;
      if (!ui || ui.view !== 'native' || !scene) return false;
      return !['main', 'house', 'options', 'map', 'pause', 'building'].includes(scene);
    };
    const forwardPadKey = (event, down) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (!inNativeStoryScene()) return;
      const bit = KEY_PAD[event.code];
      if (!bit) return;
      try {
        host.exports.dune_web_pad(bit, down ? 1 : 0);
      } catch { /* runtime without the pad export */ }
    };
    window.addEventListener('keydown', (event) => forwardPadKey(event, true), true);
    window.addEventListener('keyup', (event) => forwardPadKey(event, false), true);
    window.addEventListener('blur', () => {
      for (const bit of Object.values(KEY_PAD)) {
        try { host.exports.dune_web_pad(bit, 0); } catch { /* ignore */ }
      }
    });

    // Native briefing/cutscene screens have no HTML controls until their last
    // page, so a first-time player may think the game is stuck. Show a small
    // hint like the old touch UX did.
    const hint = document.createElement('div');
    hint.id = 'byop-native-hint';
    hint.textContent = 'ТАП / КЛИК — ДАЛЕЕ';
    hint.style.cssText = 'position:fixed;z-index:8;right:12px;bottom:calc(env(safe-area-inset-bottom) + 14px);padding:6px 10px;background:#191b1de0;border:1px solid #8b8b8488;color:#e2e2de;font:12px/1 monospace;letter-spacing:.08em;pointer-events:none;opacity:0;transition:opacity .3s';
    if (document.body) document.body.append(hint);
    else document.addEventListener('DOMContentLoaded', () => document.body.append(hint));
    let hintTimer = 0;
    const updateNativeHint = () => {
      const ui = window.__DUNE_UI__;
      const scene = ui?.state?.scene;
      const show = !!ui && ui.view === 'native' && typeof scene === 'string' && scene.includes('briefing');
      hint.style.opacity = show ? '1' : '0';
    };
    hintTimer = window.setInterval(updateNativeHint, 800);

    window.duneByop = {
      ready: true,
      host,
      romBytes,
      romSha: state.romSha,
      gameSha: state.gameSha,
      attach: (Module) => attachFacade(Module, host),
      status: () => ({ ...state, host: undefined, worker: undefined }),
    };
    window.__DUNE_HOST = host;
    window.__BYOP_HOST__ = host;

    window.__BYOP_TIMINGS__ = { ...(window.__BYOP_TIMINGS__ || {}), shellAt: Date.now() };
    setStatus('shell', 'Передаём управление старому интерфейсу…');
    installStartupHooks();
    const shellWatchdog = setTimeout(() => {
      if (window.__DUNE_UI__) return;
      ui.showScreen?.('progress');
      ui.panel.hidden = false;
      ui.progress.hidden = true;
      ui.retry.hidden = false;
      ui.backRom.hidden = false;
      ui.text.classList.add('error');
      ui.text.textContent = 'Интерфейс игры не запустился. Перезагрузите страницу или пришлите отчёт диагностики (?diag=1).';
      setStatus('error', 'shell import did not finish');
      window.__BYOP_ERROR__ = 'shell import did not finish';
    }, 45000);
    await import('./shell.js?v=c8833eb25623');
    clearTimeout(shellWatchdog);
    // Reference startup shows the native intro first and only then the HTML
    // home screen. Hide the frontend UI (the canvas stays visible) until the
    // native main menu is actually ready.
    const introGate = setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui) return;
      const main = ui.state && ui.state.scene === 'main' && ui.state.sceneReady === true;
      if (main) {
        window.__BYOP_INTRO_DONE__ = true;
        if (!state.frontendState) {
          try {
            const bytes = host.saveState();
            if (bytes && bytes.length >= IGN_SAVE_BYTES) {
              state.frontendState = bytes;
              window.__BYOP_FIXTURE__ = 'live';
              writeCachedFrontendState(state.romSha, state.gameSha, bytes);
              console.log('[byop] main menu snapshot captured');
            }
          } catch (error) { console.warn('[byop] main menu snapshot failed:', error.message); }
        }
        clearInterval(introGate);
      }
    }, 100);
    // Trace the legacy UI route calls and pointer targets so a phone report can
    // show exactly where a tap sequence stalls.
    const trace = [];
    window.__BYOP_TRACE__ = trace;
    const record = (kind, detail) => {
      trace.push({ t: Math.round(performance.now()), kind, detail });
      if (trace.length > 60) trace.shift();
    };
    window.addEventListener('pointerdown', (event) => {
      const button = event.target?.closest?.('button');
      record('pointerdown', `${event.pointerType || ''} ${button?.id || event.target?.id || event.target?.tagName || ''}`.trim());
    }, true);
    window.addEventListener('click', (event) => {
      const button = event.target?.closest?.('button');
      record('click', `${button?.id || event.target?.id || event.target?.tagName || ''}`.trim());
    }, true);
    const wrap = (ui, name) => {
      if (!ui || typeof ui[name] !== 'function' || ui[name].__byopWrapped) return;
      const original = ui[name];
      ui[name] = function (...args) { record(name, args.map((a) => (a && typeof a === 'object' ? 'obj' : String(a))).join(',')); return original.apply(this, args); };
      ui[name].__byopWrapped = true;
    };
    // Safari standalone sometimes reports the CSS canvas size late; force the
    // path-A virtual window to the current CSS pixel size so the expanded map
    // frame is rendered at the real viewport size (otherwise the 320x224 frame
    // gets CSS-stretched, which deforms sprites on tall phones).
    const syncVirtualSize = () => {
      try {
        const canvas = document.getElementById('canvas');
        const rect = canvas?.getBoundingClientRect?.();
        const width = Math.round(rect?.width || innerWidth || 0);
        const height = Math.round(rect?.height || innerHeight || 0);
        if (width > 0 && height > 0) {
          const before = [host.exports?.dune_web_virtual_window_width?.(), host.exports?.dune_web_virtual_window_height?.()];
          host.exports?.dune_web_resize?.(width, height);
          const after = [host.exports?.dune_web_virtual_window_width?.(), host.exports?.dune_web_virtual_window_height?.()];
          if (before[0] !== after[0] || before[1] !== after[1]) console.log('[byop] virtual window', before, '->', after);
        }
      } catch { /* older runtime */ }
    };
    setTimeout(syncVirtualSize, 1500);
    window.addEventListener('resize', syncVirtualSize);
    window.addEventListener('orientationchange', () => setTimeout(syncVirtualSize, 400));
    if (globalThis.visualViewport) globalThis.visualViewport.addEventListener('resize', syncVirtualSize);
    // During a mission intro the legacy curtain can stay active until the map
    // is armed; it must not swallow the taps that advance briefing pages.
    const introTapTimer = setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui) return;
      const scene = ui.state?.scene;
      const storyIntro = ui.pendingScreen?.kind === 'mission' && (scene === 'briefing' || scene === 'campaign' || scene === 'house_briefing');
      if (ui.curtain?.element) ui.curtain.element.style.pointerEvents = storyIntro ? 'none' : '';
    }, 200);
    window.addEventListener('beforeunload', () => clearInterval(introTapTimer));
    // Native menu fades (options, pause, building, briefing) are rendered by the
    // game itself; run emulation a bit faster only while a legacy transition is
    // actually covering/awaiting a native scene, then return to real time.
    let turboScale = 1;
    const transitionTurbo = setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui || !host.setTimeScale) return;
      // Boost only while the transition still hides the game. As soon as the
      // reveal starts, glide back to real time; the fade masks the tail so the
      // player never sees units sped up (pause -> resume regression).
      // Only a native route/building transition needs the emulation boost. A
      // plain HTML screen switch (home -> houses -> missions, LANGUAGES, help)
      // sets ui.busy and runs a curtain fade, but the game is not waiting for
      // anything native; boosting there only made the audio bridge duck/flush
      // the music for a DOM-only switch, which the player heard as a hiccup.
      // The audio-timeline audit (test-results/audit-audio3) measured 240-300 ms
      // of audible music cut on those switches before this guard.
      const curtainBlocking = !!(ui.curtain?.active && !ui.curtain?.revealing);
      // Building enter/exit also carries ui.building.transitioning/holdFrame, but
      // its native part is a short self-contained fade: boosting it only made the
      // bridge duck the music right at the moment the player leaves the shop
      // ("при выходе из здания провал"). Leave building transitions at 1x.
      //
      // The home <-> options routes carry a playing music track: boosting them
      // forced the audio bridge to duck the menu music for the whole transition,
      // which the player heard as a music drop between the main screen and
      // options. Such a route stays at 1x while the track is audible; silent
      // routes (pause -> main menu, intro catch-up) keep the speed-up.
      const pending = ui.pendingScreen;
      // Routes whose destination carries the menu music (options / main menu)
      // are never ducked: the native screen starts its track while the route
      // loads, so a duck here cut the music exactly between the main screen and
      // options. Silent routes (pause open/close, mission start, intro catch-up)
      // keep the speed-up.
      const musicRoute = !!(pending && (pending.target === 'options' || pending.target === 'main'));
      const nativeWork = !!pending && !musicRoute;
      const covered = nativeWork && (ui.busy || curtainBlocking || nativeWork);
      if (!covered && ui.curtain?.revealing) {
        // The fade is already uncovering the game: drop straight to real time
        // so the player never sees units move at turbo speed after a resume.
        // The audio bridge flushes and fades back in on setTimeScale(1) itself
        // (audio.setTurbo(false)); an extra flush here would cut the stream a
        // second time and double the re-prime silence.
        turboScale = 1;
        host.setTimeScale(1);
        return;
      }
      // If the player opens a menu during the still-playing native intro, the
      // route has to wait for the intro to finish. Speed that catch-up much more
      // aggressively; it happens behind the HTML screens and is flushed after.
      const introScenes = ['boot', 'title', 'house', 'campaign', 'briefing'];
      const introCatchUp = ui.pendingScreen && introScenes.includes(ui.state?.scene);
      const target = covered ? (introCatchUp ? 8 : 2.5) : 1;
      // Smooth S-curve: ramp up quickly, come back down slightly slower.
      const step = target > turboScale ? 0.30 : 0.22;
      turboScale += (target - turboScale) * step;
      if (Math.abs(target - turboScale) < 0.03) turboScale = target;
      host.setTimeScale(turboScale);
    }, 50);
    window.addEventListener('beforeunload', () => clearInterval(transitionTurbo));
    // Never leave the black transition curtain covering a stuck native route
    // (e.g. a poll that never matches because the scene is 'unknown').
    setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui || !ui.pendingScreen || !ui.busy) return;
      const pending = ui.pendingScreen;
      if (!pending.__byopSince) pending.__byopSince = performance.now();
      // The main-menu route is the most common stall (pause -> MAIN MENU); do
      // not leave the black curtain up for 8 seconds, recover quickly.
      // OPTIONS can be slow on a phone while the native screen fades in; retry
      // the request once before dropping the player back to the main menu.
      const limit = pending.kind === 'frontend' ? 3500 : (pending.target === 'options' ? 9000 : 6000);
      if (performance.now() - pending.__byopSince < limit) return;
      if (!pending.__byopRetried) {
        pending.__byopRetried = true;
        pending.__byopSince = performance.now();
        pending.sent = false;
        record('route-retry', `${pending.kind}:${pending.target || ''}`);
        try { ui.tryPending?.(); } catch { /* retry is best effort */ }
        return;
      }
      record('route-timeout', `${pending.kind}`);
      try { ui.failNative?.(pending, Error('native route timeout')); } catch (error) { record('route-timeout-fail', error.message); }
    }, 1000);
    // Frontend menus paint several large art canvases; keeping the emulated
    // native frame at a full 60 fps underneath makes those transitions stutter
    // on a phone. Menus only need a slow native backdrop; the map keeps 60 fps.
    let worldPresented = false;
    // A camera reset is needed when a mission is (re)loaded, but NOT when the
    // player simply returns from pause/options/building: the adapted camera is
    // host-side and stays valid, and resetting it snapped the view back to the
    // native camera near the base ("выходишь из паузы — кидает к базе"). Any
    // mission-loading scene below marks the next world entry dirty.
    let worldCameraDirty = true;
    const MISSION_LOAD_SCENES = new Set(['boot', 'title', 'house', 'campaign', 'briefing', 'house_briefing']);
    const renderTimer = setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui || !host) return;
      host.expandedIntervalMs = 33;
      // Keep the map presentation sticky. Deriving it from cameraDebug().map
      // every frame made the host flip between the expanded frame and the
      // native 320x224 frame; the canvas backing size changed with it, which is
      // exactly the 'old TV / extra pixels while swiping' the iPhone showed.
      //
      // The reference SDL engine presents the mission world through the adapted
      // viewport exactly while the campaign adapter reports the world visible
      // (`battlePresentation`) — that is the mission map AND the native
      // victory/defeat flyover. Everything else is a plain native 320x224 frame.
      // Forcing those scenes to 'native' letterboxed the map on a phone (the
      // "обычный обрезанный экран" regression) and shrank the flyover planes
      // instead of the full-screen adapted presentation the old build shows.
      const state = ui.state || {};
      if (!worldPresented && MISSION_LOAD_SCENES.has(state.scene)) worldCameraDirty = true;
      // The terminal movie is deliberately letterboxed like the reference;
      // the victory/defeat flyover above it is the full-screen adapted world.
      const terminalMovie = state.scene === 'victory_movie' || state.scene === 'defeat_movie';
      const world = ui.view === 'native'
        && (state.scene === 'map' || (!!state.battlePresentation && !terminalMovie));
      if (world !== worldPresented) {
        worldPresented = world;
        // The reference engine re-centres the adapted camera from the native
        // camera on every non-world -> world transition (its non-adapted draw
        // invalidated the camera). Path A draws no non-adapted frames, so ask
        // the runtime explicitly; otherwise the mission starts at the boot
        // camera (0,0) and the map is off-screen. Only do it for a real mission
        // load: pause/building/options round-trips must keep the player's view.
        if (world && worldCameraDirty) {
          worldCameraDirty = false;
          try { host.exports?.dune_web_reset_view_camera?.(); } catch { /* older runtime */ }
          try { host.noteCameraMotion?.(); } catch { /* older host */ }
        }
      }
      host.setPresentation?.(world ? 'expanded' : 'native');
    }, 250);
    window.addEventListener('beforeunload', () => clearInterval(renderTimer));
    const traceTimer = setInterval(() => {
      const ui = window.__DUNE_UI__;
      if (!ui) return;
      clearInterval(traceTimer);
      for (const name of ['showHouses', 'showMissions', 'chooseMission', 'startMission', 'requestRoute', 'front', 'mainMenu']) wrap(ui, name);
      if (ui.curtain) {
        for (const name of ['cover', 'reveal']) {
          if (typeof ui.curtain[name] !== 'function') continue;
          const original = ui.curtain[name];
          ui.curtain[name] = function (...args) { record('curtain.' + name, args.map((a) => (a && typeof a === 'object' ? JSON.stringify(a).slice(0, 60) : String(a))).join(',')); return original.apply(this, args); };
        }
      }
    }, 100);
    // The shell can import successfully and still leave a blank home screen
    // (asset/layout failure on a phone). Surface that instead of a black page.
    const health = setInterval(() => {
      if (!window.__DUNE_UI__) return;
      clearInterval(health);
      setTimeout(() => {
        if (!window.__DUNE_UI__) return;
        // The native intro intentionally has no HTML buttons yet.
        if (window.__BYOP_INTRO_DONE__ !== true) return;
        const ui = window.__DUNE_UI__;
        if (!new URLSearchParams(location.search).has('diag')) return;
        const visible = [...document.querySelectorAll('#scene-ui button, #scene-ui [role="button"], #byop-launch button')].some((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
        });
        if (!visible && window.__BYOP_OPEN_REPORT__) {
          window.__BYOP_OPEN_REPORT__();
          return;
        }
        if (ui.view === 'home' && !visible) {
          ui.showScreen?.('progress');
          ui.progress.hidden = true;
          ui.retry.hidden = false;
          ui.backRom.hidden = false;
          ui.text.classList.add('error');
          ui.text.textContent = 'Интерфейс загрузился, но главный экран не отрисовался. Нажмите «Перезагрузить» или пришлите отчёт (?diag=1).';
          setStatus('error', 'home screen has no visible controls');
          window.__BYOP_ERROR__ = 'home screen has no visible controls';
        }
      }, 3000);
    }, 400);
    window.__BYOP_SHELL_IMPORTED__ = true;
    // shell.js hides the old boot screen through startup.finish(); keep ours up
    // until the legacy interface reports ready (or 30 s pass on a slow device).
    setTimeout(() => { if (!window.__BYOP_READY__) hideBootScreen(); }, 30_000);
  } catch (error) {
    fail(error);
  } finally {
    state.building = false;
  }
}

mountBootScreen();
window.__BYOP_BOOT__ = { state, chooseRom };
if (typeof window.__BYOP_STATUS__ === 'undefined') setStatus('idle');
// A previously validated ROM stays on this device, so a reload should not ask
// for the file again; ?rom=pick forces the picker (e.g. to switch dumps).
if (new URLSearchParams(location.search).get('rom') === 'pick') {
  const forcedInstalled = isInstalledWindow({ win: window, doc: document, nav: navigator })
    || navigator.webdriver === true || bootStoredInstalled();
  if (forcedInstalled) { state.savedRom = null; ui.showCard?.(); setStatus('idle'); }
  else { ui.showInstallOrCard?.(); setStatus('idle'); }
} else {
  offerSavedRom().catch((error) => { console.warn('[byop] saved ROM unavailable:', error.message); resetUi(); });
}
