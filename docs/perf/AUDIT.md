# Dune perf — аудит hot paths

Замеры — `docs/perf/BASELINE.md`. Это аудит кода под baseline `3fde63b`.

## 1. Карта: expanded-кадр 60 раз в секунду

- `web/byop-boot.mjs`: `host.expandedIntervalMs = 16`; `renderTimer` ставит 16
  для `ui.view === 'native'`, 40 иначе.
- `web/host/host.mjs` (`tick`): при `presentation='expanded'` вызывает
  `drawExpandedFrame()` каждые `expandedIntervalMs` ms, без проверки, изменился
  ли кадр/камера/сцена.
- `drawExpandedFrame()`: `expandedFrame()` + `expandedHudFrame()` (оба C,
  дорогие), затем `data.set()` в два offscreen-`ImageData`, два
  `putImageData`, два `drawImage` на canvas физического разрешения
  (1170×2532 на iPhone).
- `dune_rt_virtual_window.inc`: `dune_web_expanded_frame_rgba` каждый вызов
  делает `dune_view_build` (растр мира + повторный рендер чистого native-кадра
  для HUD), `dune_expanded_black`, копию мира, маску; HUD-слой делает
  `memset` полного кадра + композит.
- `dune_expanded_world` при масштабе 1:1 идёт попиксельным циклом с делением,
  хотя это обычная копия.

**Вывод:** 30 fps в покое — самый большой безопасный выигрыш; 60 fps только
при движении камеры; HUD — не чаще 30 fps; C 1:1 — быстрый `memcpy`.

## 2. Полноэкранный слой рамки

- `installMapBorder` (byop-boot) держит свой `requestAnimationFrame`.
- На карте каждый кадр вызывает `cameraDebug()` (JSON из wasm) и
  `clearRect`/рисование полноэкранного прозрачного canvas.
- `clear()` вызывает `ctx.clearRect(0,0,w,h)`, если `overlay.width` не 0 —
  **даже когда слой уже скрыт**. После первого показа это fullscreen-clear
  каждый rAF в меню/паузе/на карте без движения.

**Вывод:** redraw только при изменении камеры; скрытый слой не чистить;
`cameraDebug()` не вызывать в покое.

## 3. Состояние и UI 50 Гц

- `web/shell.js`: `setInterval(pollState,20)` — 50 Гц; в старом `50` мс (20 Гц).
- `pollState` читает 3–4 JSON-экспорта (`camera`, `actions`, `campaign`,
  `building`), обновляет `gameUI`, `orderFeedback`, кнопки.
- `web/game-ui.mjs` `LiveNativeFrame.update` — попиксельная RGB→RGBA
  конвертация и сравнение; `host.drawFrame` — вторая такая же конвертация,
  когда UI закрывает canvas.
- `presentation='auto'` вне карты: `#missionMap()` вызывает `cameraDebug()`
  каждый rAF.

**Вывод:** 20–30 Гц в покое, 50 Гц только на переходах; не рисовать native-кадр
под закрытым UI; вне карты явный `presentation='native'`.

## 4. Native-кадр в меню

- `host.drawFrame`: per-pixel RGB→RGBA + `putImageData` 320×224.
- `game-ui` `LiveNativeFrame.update`: второй per-pixel loop на тот же кадр.
- `host.canvasVisible` нет; `dune_web_canvas_visible` (runtime) в path A не
  используется.
- На home canvas закрыт `#scene-ui`, но host продолжает рисовать; в профиле
  home `drawFrame` = 632 мс/10 с на 4×.

**Вывод:** один источник кадра: при скрытом canvas host не рисует; UI берёт
кадр из wasm сам.

## 5. JS-копии карты

- На кадр 2×`data.set` (по ~0.9 МБ), 2×`putImageData`, 2×`drawImage` на
  физический canvas.
- На 2×: `putImageData` 1.59 ГБ/15 с, `drawImage` 5.31 Гпикс/15 с.
- Оценка чистого JS-композитинга ~0.3–0.4 с/15 с (~2–3 % wall), т.е. меньше
  C-растра, но снимается без потери пикселей.

**Вывод:** `ImageData`-view без `data.set`; потом — native-resolution слои или
WebGL; только по замеру.

## 6. C-растр и HUD

- `dune_view_build`: растр мира чанками + `vdp_render_pixels` полного
  native-кадра для `ui` + попиксельный цикл `v->ui` (memcpy/alpha).
- `dune_expanded_black` заливает весь кадр, хотя следующий `dune_expanded_world`
  пишет весь кадр; при 1:1 — лишний memset.
- `dune_expanded_world`: 1:1 — попиксельный цикл вместо `memcpy` строк.
- `dune_expanded_compose_hud`: source-over с делением на alpha для каждого
  пикселя; HUD почти весь alpha=255.
- HUD-слой `memset` всего кадра.

**Вывод:** C fast paths дают реальный выигрыш без изменения пикселей; требуют
пересборки runtime и ABI/детерминизм-проверок.

## 7. Эмуляция

- Host вызывает `dune_rt_web_step()` на каждую инструкцию из JS; старый
  C-фронтенд крутил цикл в C.
- `planStepBlock` батчит, но каждый шаг всё равно JS→wasm.
- На 4× карта насыщена; эмуляция — существенная доля остатка после
  презентации.

**Вывод:** кандидат — C-функция блока шагов; только после презентационных
побед и с ABI-проверками.

## 8. Аудио

- `DuneAudio.pump` вызывается из rAF и из `setInterval(10)` (~100 Гц).
- На 4× карте 10–14 underruns (старый — 0); при 30 fps и меньшем main-thread
  стрессе должно улучшиться.
- `map-audio-off` почти не меняет duty (99.5 → 99.5), значит синтез не главный
  на карте; но подрывы важны для играбельности.

**Вывод:** не трогать аудио-путь до презентационных побед; затем — 16–20 мс
pump и проверка underruns.

## Приоритет экспериментов

1. H1 — 30 fps в покое / 60 при панораме, HUD ≤30 fps, skip неизменного.
2. H3 — рамка без покадрового redraw/clear.
3. H4 — pollState 20–30 Гц.
4. H5 — скрытый native-кадр + `presentation='native'` вне карты.
5. H2 — ImageData-view без `data.set`.
6. H7 — C fast paths (1:1 memcpy, убрать лишний clear, HUD alpha fast path).
7. H8 — аудио pump.
8. H9 — WebGL/слои, только если после 1–7 JS/композитинг ≥20 %.
9. H10/H11 — C-цикл шагов, `-O3`/LTO/SIMD.
10. H12/H13 — кэш террейна/HUD, только при доказанной доминанте и после
    простых волн.

## Решения

- 30 fps только в покое карты; при панораме — 60 fps.
- HUD можно обновлять 30 fps, мир — 60/30.
- Никаких изменений симуляции, камеры, сейвов, данных и качества картинки.
- Каждый эксперимент — отдельный коммит/PR с замером и визуальной проверкой.
