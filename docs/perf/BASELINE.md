# Dune perf — baseline 2026-12-04

Baseline заморожен: tag `good-20261204` → `3fde63b`, ветка `stable/20261204`,
архив `backups/dune-web-20261204/` (build stamp `8aedb45fdb2c`).
Пока план утверждался, в `main` влили T-012 (`3fde63b`), поэтому заморожен
именно текущий `main`, а не `fac040a` из черновика.

## Стенд

| Поле | Значение |
|---|---|
| Chrome | 158.0.8127.108 |
| Node | v24.16.0 |
| Viewport | 390×844 CSS, DPR 3 |
| CPU throttle | 2× (relative duty) и 4× (phone-like saturation) |
| Повторы | 3, медиана; перед сценарием прогрев |
| ROM | pinned USA ROM (`b1bbe731…`), локально |
| SW | заблокирован в benchmark, чтобы билды не смешивались |
| New | `http://127.0.0.1:<port>/`, миссия 1 через реальный UI |
| Old | `dune-sega-web` локально, только чтение; home — `?qa=1`, map — `?legacy=1` + `demo-harkonnen.state.bin` |

**Оговорка о карте:** новый билд измерен на миссии 1, старый — на штатном
Harkonnen demo state (иначе старый интерфейс требует полного прохождения
брифинга). Это разные карты; для финального P0-сравнения нужно повторить на
одном state (см. «Дальше»). Home-сравнение эквивалентно по UI-пути.

## Результаты

### 2× CPU throttle (относительная работа)

| Сценарий | New duty | Old duty | Разрыв |
|---|---:|---:|---:|
| home | **42.4 %** | **26.0 %** | +16.4 п.п. (39 % относительно) |
| map-idle | **62.5 %** | **48.0 %** | +14.5 п.п. (23 % относительно) |
| map-pan | **62.4 %** | **48.3 %** | +14.1 п.п. (23 % относительно) |

### 4× CPU throttle (как на медленном телефоне)

| Сценарий | New duty | New FPS | New p95 | Old duty | Old FPS | Old p95 |
|---|---:|---:|---:|---:|---:|---:|
| home | 81.2 % | 58.7 | 16.7 мс | 58.8 % | 59.2 | 16.7 мс |
| map-idle | **99.5 %** | **33.3** | **33.3 мс** | 92.0 % | 58.7 | 16.7 мс |
| map-pan | **99.6 %** | **30.9** | **33.3 мс** | 91.3 % | 59.8 | 16.7 мс |
| map-audio-off | 99.5 % | 34.6 | 33.3 мс | — | — | — |

На 4× новый билд **не держит 60 fps на карте**: main thread насыщен, кадры идут
через 33 мс; старый держит 60 fps при ~92 % duty. Это и есть главный разрыв,
который видит владелец как нагрев/расход.

### Разбор карты (2×, new)

| Компонент | Время | Доля wall |
|---|---:|---:|
| `expandedFrame` (C: мир + HUD/мат) | 3 507 мс / 15 с | 23.4 % |
| `expandedHudFrame` (C: HUD-слой) | 237 мс / 15 с | 1.6 % |
| JS-копии + `drawImage` (оценка `drawExpandedFrame` минус C) | ~355 мс / 15 с | 2.4 % |
| `drawImage` площадь | 5.31 Гпикс / 15 с | — |
| `putImageData` | 1.59 ГБ / 15 с | — |
| audio pump | 104 мс / 15 с | 0.7 % |
| underruns | 2 за сценарий | — |

C-растр — главная статья; JS-копии — заметная, но не главная. 30 fps на
простое (R5) снимает примерно половину C-растра; HUD можно обновлять реже.
В 4× underruns на карте: 10–14; старый — 0.

### Что уже видно в home

`drawFrame` на 4× — 632 мс / 10 с, при этом HTML-интерфейс закрывает canvas:
кадр конвертируется и рисуется зря. Плюс `pollState` 50 Гц против 20 Гц у
старого, двойная RGB→RGBA конвертация (host + `LiveNativeFrame`) и
`presentation='auto'` с `cameraDebug()` каждый rAF.

## Цель, зафиксированная по baseline

P0 (главная) — не хуже `dune-sega-web` в тех же сценариях.

| Метрика | Baseline | P0 (эталон) | P1 минимум | Целевой минимум |
|---|---:|---:|---:|---:|
| map 2× duty | 62.5 % | ≤ 48.0 % | ≤ 46.9 % (−25 %) | **≤ 40.6 % (−35 %)** |
| map 4× FPS | 33.3 | ≥ 58.7 | — | **60** |
| map 4× p95 | 33.3 мс | ≤ 16.7 мс | — | 16.7 мс |
| map 4× duty | 99.5 % | ≤ 92.0 % | — | **≤ 85 %** |
| home 2× duty | 42.4 % | ≤ 26.0 % | ≤ 27.4 % (−35 %)* | **≤ 23.5 % (−45 %)** |
| home 4× duty | 81.2 % | ≤ 58.8 % | ≤ 60.9 % (−25 %)* | **≤ 55 %** |
| audio underruns map | 10–14 (4×) | 0 | — | 0 |

\* Для home минимум −25 % ещё хуже эталона; P0 обязывает к ~−39 %, поэтому
цель по home выше минимальной планки. Это соответствует правилу
`max(25 %, разрыв с эталоном)`.

**Батарея:** минимум −25 %, целевой минимум −35 %; после достижения — волны
максимизации до потолка (см. `TASKS.md` T-019/T-020).

## Файлы и воспроизведение

Полные отчёты: `docs/perf/baseline/*.report.json` и `*.REPORT.md`.
Сырые профили — в `test-results/perf/<run-id>/profile.json` (gitignored).

```sh
cd /Users/oleskarpov/Documents/My Gamedev/dune-web/.local/worktrees/perf
DUNE_ROM="/Users/oleskarpov/Documents/My Gamedev/dune-web/.local/wasm-z80/http/rom.gen" \
  node tests/perf/bench.mjs --label baseline-new --repeat 3 --throttle 4
node tests/perf/bench.mjs --legacy --label baseline-old-home --scenarios home --repeat 3 --throttle 4
node tests/perf/bench.mjs --legacy --label baseline-old-map --scenarios map-idle,map-pan --repeat 3 --throttle 4
```

## Дальше

1. Stage 2: 30 fps карты в покое / 60 при панораме, HUD ≤30 fps, убрать
   покадровый border-overlay, `pollState` 20–30 Гц, не рисовать native-кадр под
   закрытым UI, `presentation='native'` вне карты.
2. Повторить 2×/4×; сравнить с `docs/perf/baseline`.
3. Для честного P0 сравнения карты повторить old reference на **том же
   mission-save**, что и new (взять DSAV v2 из `host.saveState()` и загрузить
   старым движком); результаты обновить здесь.
4. iPhone: 2–3×20 минут после появления кандидата.
