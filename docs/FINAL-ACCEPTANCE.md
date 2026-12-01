# BYOP-порт Dune (Sega, USA) — финальная приёмка

> **Как читать этот документ.** Таблица ниже — история требований и того, что
> когда-то проверялось. Доказательством она не является: доказательство — отчёт
> `test-results/accept/<run-id>/REPORT.md`, созданный `npm run accept`.
> Правила приёмки и формат доказательств: [VERIFICATION.md](VERIFICATION.md).
> Если отчёта нет, статус требования — «не проверено», а не «OK».

Живой сайт: https://superoles-red.github.io/dune-web/
Последний проверенный деплой: `9d1f21b` (build `06a6ae9955e6`, runtime `62ef6a3a…`).
Живой сайт проверен после деплоя: `tests/browser/phone-presentation.mjs`
(`PHONE_URL=…` → PHONE PRESENTATION OK: HTML-переходы не глушат музыку, пауза
возвращает звук и тот же вид карты), `tests/browser/overscan.mjs`
(`OVERSCAN_URL=…` → OVERSCAN OK: чёрный оверскан + серая линия только по
периметру, линия проходит под мини-картой, проекция тапа = камера),
`tests/browser/legacy-screens.mjs` (`LEGACY_URL=…` → LEGACY-SCREENS OK: main↔options
не глушат музыку (min gain 1.0), на нативной заставке после options нет наших
благодарностей, UPDATE GAME сообщает «последняя версия» без перезагрузки) и
`tests/browser/webkit-legacy.mjs` (`LEGACY_URL=…` → WEBKIT-LEGACY OK).
Приёмка на чистом дереве: run `20261201T132739Z-9d1f21b` — **ACCEPTED**
(19 проверок + визуал 13/13, baseline bootstrap v3). Дополнительно на живом
деплое прогнан `tests/browser/onboarding.mjs` (ONBOARD_URL): обязательный экран
установки с пошаговой инструкцией, About, RU/EN, упрощённая карточка (название и
«SEGA»), отдельный экран «Где взять файл игры» в стиле тетриса (два запроса с
копированием, подсказка, «Назад»), загрузка ROM из .zip, установленное приложение
с сохранённым ROM стартует сразу; обычная ошибка страницы не открывает отладочную
панель (только `?diag=1`) — ONBOARDING OK; sha иконок 180/192/512 на сайте
совпадают с эталонными. Матрица устройств
(`tests/browser/device-matrix.mjs`) — 9 профилей × 2 ориентации, 0 проблем;
галерея [docs/screenshots/devices](screenshots/devices/README.md), на живом
деплое дополнительно прогнаны iPhone 13 и Galaxy S9+ (0 проблем).
Репозиторий: superoles-red/dune-web (main, GitHub Pages деплой из Actions).

## Что должно было получиться

Полная копия старой версии https://superoles-red.github.io/dune-sega-web/:
тот же фронтенд, UI и поведение, но ROM и игровое ядро игрок приносит сам и
сборка идёт на устройстве. Отличия допустимы только там, где без них не
обойтись из-за BYOP.

## Матрица требований и доказательств

| Требование | Как проверено | Результат |
|---|---|---|
| Старый фронтенд/UI/поведение | файлы старого `web/` перенесены в корень; `tests/browser/legacy-screens.mjs` (живой сайт) — OPTIONS/MUSIC 100%→50%, RU, HOW TO PLAY, FILES & OFFLINE, возврат домой | LEGACY-SCREENS OK |
| Запуск кампании | `tests/browser/legacy-start.mjs` (живой сайт): ROM → сборка → меню → дом → миссия → брифинг → карта `armed=1`, звук `running`, 0 ошибок | LEGACY-START OK |
| Старые сохранения | тот же тест: F5 → перезагрузка → CONTINUE → миссия восстановлена | OK |
| Chrome | живые прогоны выше; самообновление: штамп версии в `index.html`, SW v6 `cache: no-store`, self-heal старого SW | OK |
| Safari/WebKit | реальная сборка Pyodide в WebKit (iPhone viewport) → главный экран; `tests/browser/webkit-legacy.mjs` (сетевой стаб ядра) проходит | WEBKIT-LEGACY OK |
| iPhone-специфика | OPFS в WebKit падает с UnknownError → воркер отдаёт ядро в страницу, IndexedDB-кэш; Chromium с принудительно сломанным OPFS: первый запуск 19–32 с, повторный 8–9 с без пикера; WebKit реальная сборка ~17 с | OK |
| PWA/офлайн | `tests/browser/legacy-offline.mjs` (живой сайт): SW-кэш, офлайн-перезагрузка, `name/short_name=Dune`, `standalone`, иконки 192+512 | LEGACY-OFFLINE OK |
| ROM отдельно | ROM не в репозитории (`tools/check_no_game_data.py`), `game.wasm`/`.state.bin` не коммитятся; сборка на устройстве; ROM хранится в OPFS/IndexedDB локально | OK |
| Внешний вид | сверка скриншотов со старым локальным билдом: дома/миссии/подтверждение 0.1–0.2% пикселей (анимации), меню/карта — только кадры анимации/камеры | без структурных отличий |
| Вёрстка на телефонах и планшетах | `tests/browser/device-matrix.mjs` (9 профилей × 2 ориентации: iPhone SE/13/15 Pro Max, Pixel 7, Galaxy S24/S9+, iPad mini/Pro 11, Galaxy Tab S9): нет переполнения, элементы управления не выходят за экран и не перекрывают друг друга, карта CSS×DPR full-bleed, мини-карта внутри экрана; галерея [docs/screenshots/devices](screenshots/devices/README.md) | DEVICE MATRIX OK |
| Экран установки (обязательный гейт) | `browser-onboarding` (гейт): iPhone-браузер показывает обязательную установку с пошаговой инструкцией из тетриса (4 шага с инлайн-иконками Safari/Chrome/«Поделиться»/«На экран Домой»), эталонной иконкой приложения (sha 180/192/512 = старый порт), RU/EN и экраном «О проекте» с текстами кнопок; кнопки «играть в браузере» нет; Android — блок установки/ручная инструкция | OK |
| Карточка игры и ROM | `browser-onboarding` (гейт): карточка с полным названием «DUNE — THE BATTLE FOR ARRAKIS (SEGA)» ровно один раз (без бейджа, года, жанра и отдельной строки SEGA), кнопка «Добавить файл игры» без номера и размера (большая жёлтая надпись, серый список форматов `.GEN/.BIN/.MD/.ZIP` строкой ниже), отдельная кнопка «Как найти файл?» белым текстом в жёлтой рамке → экран в стиле тетриса (объяснение про авторские права, два запроса с копированием через «или», подсказка с форматами, «Назад»); загрузка ROM из zip-архива до главного экрана; установленное приложение с сохранённым ROM стартует сразу. Юнит-тесты `rom-zip` (store/deflate, выбор 1 МиБ, ошибки) | OK |
| Ошибки не закрывают игру отладкой | `browser-onboarding` (гейт): обычная ошибка страницы собирается для диагностики, но не открывает текстовую панель; панель доступна только по `?diag=1` | OK |
| UPDATE GAME: принудительная проверка версии | `tests/host/update.test.mjs` (юнит: latest → без reload и без стирания кэша; новая версия → удаление кэшей/unregister/reload с `?v=<build>`; offline → принудительный путь) + `browser-screens` (реальный экран FILES & OFFLINE: подмена fetch отдаёт текущий build → кнопка сообщает «У ВАС УЖЕ ПОСЛЕДНЯЯ ВЕРСИЯ ИГРЫ» и страница не перезагружается) | OK |
| Благодарности только в CREDITS | `browser-screens` (гейт): после возврата из options на home-экране в нативной заставке нет добавленных строк «ENGINE: REARRAKIS…»; кредиты доступны только оверлеем CREDITS по кнопке в меню | OK |
| Возврат из паузы сохраняет вид | `browser-phone` + `browser-overscan` (гейт): камера до/после паузы совпадает (±2 px), сброс камеры — только при загрузке миссии; пауза/опции/здание вид не сбрасывают | OK |
| Полноэкранная карта и полёт самолётов (телефон) | `browser-phone` (гейт): карта и native victory flyover в expanded-представлении, canvas = CSS×DPR (1170×2532), камера от нативной, тап/приказ, пауза, letterbox терминального ролика | PHONE-PRESENTATION OK |
| Оверскан карты у краёв + серая линия границы | `browser-overscan` (гейт, телефон 390×844 dpr3): clamp расширен на 20% видимого мира с каждой стороны (448/1280, 608/1216), view выходит в чёрную полосу, серая линия 1 CSS px ровно по периметру игрового прямоугольника (толщина ≤4 device px, в центре карты/на паузе линии нет, **линия проходит под мини-картой**), проекция тапа = видимая камера, zoom-out у угла, возврат камеры из паузы; скриншоты 01-left/02-right/03-top/04-bottom | OVERSCAN OK |
| Звук на быстрых переходах (вкл. выход из здания) | `browser-phone` (гейт): HTML-переходы NEW CAMPAIGN→дома→миссии и маршруты «главный экран ↔ options» не меняют gain и не включают turbo; после паузы `turbo=false`, gain≈1, underruns не растут, музыка продолжается. Аудит `audit-audio3` (12 переходов): muted-while-visible 4.2 с → 0.8 с, unmute-lag 110–400 мс → 37–100 мс, frontend-переходы и building enter/exit чистые (0 mute/flush/underrun), под чёрной шторкой остаётся 8× догон интро | OK |
| Управление браузера | живые проверки: `userSelect=none`, `touch-action=manipulation`, нет callout/контекстного меню/зума страницы | OK |
| Установка | кнопка «УСТАНОВИТЬ ИГРУ» при `beforeinstallprompt`; приложение называется Dune | OK |
| Звук | громкость приведена к старому SDL-пути (x4 + soft knee, как `dune_audio_scale`): «рябь»/задержки убраны буфером/ресемплингом, уровень как в старой версии | OK |
| Скорость запуска | первый запуск: fast-forward останавливается на готовом main (~12M инструкций), фикстура кэшируется в OPFS+IndexedDB; iPhone-вьюпорт: первый запуск 16 с, повторный 5 с; прогресс/фаза видны, есть кнопка «ДИАГНОСТИКА / ОТЧЁТ» | OK |
| Credits | `tests/browser/legacy-credits.mjs` (живой сайт): миссия 9 отмечена, replayCredits → нативная сцена `credits`; чекпоинт берётся из старого деплоя same-origin, в репозиторий не кладётся | LEGACY-CREDITS OK |
| Совместимость старых DSAV | старый `house-1.state.bin` (140 921 байт, DSAV v2) загружается нашим рантаймом, сцена credits открывается | OK |

Скриншоты и JSON-отчёты прогонов: `test-results/legacy/` и
`test-results/parity/` (не коммитятся, создаются тестами).

## Осознанные отличия из-за BYOP

1. **Первый запуск** — сборка ядра из ROM (Pyodide) занимает время; повторные
   запуски идут из кэша (OPFS или IndexedDB) за секунды.
2. **ROM** хранится только на устройстве; после очистки данных сайта или в
   приватном окне его нужно выбрать снова.
3. **Credits** используют ROM-зависимый чекпоинт `credits/house-N.state.bin`,
   который по правилам BYOP не лежит в репозитории: страница берёт его у
   старого деплоя (тот же origin, `../dune-sega-web/credits/...`). Если старый
   сайт недоступен/офлайн, старый UI покажет своё сообщение об ошибке.
   `demo-harkonnen.state.bin`/`training.state.bin` в старом фронтенде нигде не
   вызываются (мёртвый код), поэтому сцен demo/training в игре нет и в
   оригинале.
4. **Install-gate** старой версии заменён на необязательную кнопку установки:
   игра доступна сразу после выбора ROM.

## Как воспроизвести проверки

```bash
# локально
python3 tools/serve.py --port 4550
DUNE_ROM="/path/Dune - The Battle for Arrakis (USA).gen" LEGACY_URL="http://127.0.0.1:4550/" \
  node tests/browser/legacy-start.mjs
DUNE_ROM="..." LEGACY_URL="http://127.0.0.1:4550/" node tests/browser/legacy-screens.mjs
DUNE_ROM="..." LEGACY_PORT=4577 node tests/browser/legacy-offline.mjs
node tests/browser/webkit-legacy.mjs   # движок Safari (нужен WebKit Playwright)

# живой сайт
DUNE_ROM="..." LEGACY_URL="https://superoles-red.github.io/dune-web/" \
  node tests/browser/legacy-start.mjs
```
