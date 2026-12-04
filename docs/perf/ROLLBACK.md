# Откат Dune после перф-работ (baseline 2026-12-04)

## Что заморожено

| Поле | Значение |
|---|---|
| Репозиторий | `/Users/oleskarpov/Documents/My Gamedev/dune-web` |
| Commit | `3fde63b1d400294760a3a1d313d6f73c65b29a14` |
| Tag | `good-20261204` (annotated) |
| Branch | `stable/20261204` |
| Pages build | `8aedb45fdb2c` |
| Live | https://superoles-red.github.io/dune-web/ |
| `runtime.wasm` SHA-256 | `1cf72a7c6fd602af25cd529d22133ce4822060e47ecb58fb5dd73831d560bf81` |
| Acceptance | `20261203T143644Z-8120589` — ACCEPTED (24/24 + visual 14/14) |

Baseline был обновлён с `fac040a` на `3fde63b`: пока план утверждался, в `main` влили T-012
(фикс audio underruns); это и есть текущая хорошая версия, поэтому заморожена она.

## Где лежит копия

- `site/` — распакованный задеплоенный `web/` (тот же build stamp `8aedb45fdb2c`).
- `site.tar.gz` — тот же сайт одним архивом.
- `manifest.sha256` — SHA-256 каждого файла `site/`.
- `baseline.json` — машинно-читаемые хеши и версия.
- `ACCEPTANCE-REPORT.json/.md`, `FINAL-ACCEPTANCE.md` — доказательства приёмки.

## Откат кода

```sh
cd "/Users/oleskarpov/Documents/My Gamedev/dune-web"
git fetch origin
git checkout main
git revert --no-commit <perf-merge-commit> ...   # по одному perf-мержу
git commit -m "Revert Dune performance experiments"
# push — только через PR и с разрешения владельца
```

Не делать force-push в `main`. Тег `good-20261204` и ветку `stable/20261204` не удалять.

## Откат деплоя

Pages деплоится из `main` workflow `deploy-pages.yml`. После revert-PR и мержа
Pages пересоберётся из откаченного `main`. Проверить:

```sh
curl -fsSL https://superoles-red.github.io/dune-web/ | grep 'dune-build'
shasum -a 256 /tmp/runtime.wasm   # должен совпасть с runtime_sha256 выше
```

Если workflow сломан — можно вручную пересобрать из тега:

```sh
git worktree add .local/worktrees/rollback good-20261204
cd .local/worktrees/rollback
npm ci
python3 tools/bundle_web.py
python3 tools/stamp_web.py
# build stamp должен быть 8aedb45fdb2c
```

Локальная копия `site/` позволяет поднять игру без GitHub:

```sh
cd "/Users/oleskarpov/Documents/My Gamedev/dune-web"
/usr/bin/python3 tools/serve.py --port 4190 --web "/Users/oleskarpov/Documents/My Gamedev/Порты игр/backups/dune-web-20261204/site"
```

## Откат отдельного эксперимента

Каждый перф-эксперимент — отдельная ветка `dsh/perf-*` и squash-мерж. Откат одного
эксперимента — revert его merge-коммита; откат всей серии — revert всех перф-мержей
подряд (или вернуть `main` к `good-20261204` через revert, без force-push).

## Runtime и ABI

Если менялся `tools/wasm_runtime/src/*.inc`, старый `runtime.wasm` и его хеш сохранены
в `site/runtime/runtime.wasm` / `manifest.sha256`. При откате вернуть и `runtime.wasm`,
и `runtime/wasm/{abi.json,manifest.json,game-reference.json}`; старые `runtime.wasm`
несовместимы с новым ABI-лейаутом (см. `projects/dune.md`, «Ловушки»).

## Что не трогать

- `dune-sega-web` — reference, только чтение.
- Ветку/ветки T-012 — она уже в `main`; перф-работа от неё не зависит.
- ROM, `game.wasm`, `.state.bin` — не в git.
