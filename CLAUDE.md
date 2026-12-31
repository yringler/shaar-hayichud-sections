# Shaar Hayichud Sections — Monorepo

This repo has one shared data directory, two sub-projects and two Dart packages. Read each one's own docs for details

## Layout

| Directory | Description | Docs |
|-----------|-------------|------|
| [`data/`](data/README.md) | **Single source of truth**: the class catalog (`classes.txt`), chapter JSON (`chapters/`), class transcripts (`transcripts/`), line alignments (`alignments/`), topic outlines (`outlines/`) and study guides (`study/`), JSON Schemas (`schema/v1/`, `schema/sources/`, `schema/study/`), the TypeScript build/validation/transcription tools (`tools/`), the Python forced-alignment re-timing tool (`retime/`, output in `retimed/`) and its back-channel remover (`backchannel`, edit lists in `edits/`) | [data/README.md](data/README.md) |
| [`section-tool/`](section-tool/CLAUDE.md) | Angular 21 keyboard-driven tool for dividing Hebrew text into nested JSON sections | [section-tool/CLAUDE.md](section-tool/CLAUDE.md) |
| [`packages/dart/`](packages/dart/CLAUDE.md) | `shaar_hayichud_data` (pub.dev): pure Dart models (generated from `data/schema/v1`) and loader for the published JSON; used by lessons2 | [packages/dart/CLAUDE.md](packages/dart/CLAUDE.md) |
| [`packages/snapshot/`](packages/snapshot/CLAUDE.md) | `shaar_hayichud_snapshot` (pub.dev): a copy of `data/dist/v1` (catalog, chapters, chapter alignments) as Flutter assets, so lessons2 works offline on first launch; built at publish time, not committed | [packages/snapshot/CLAUDE.md](packages/snapshot/CLAUDE.md) |
| [`site/`](site/CLAUDE.md) | Hugo static site rendering the chapters, the audio classes and the study guides (public ones at `/study/`, unlisted advanced ones at `/advanced/`), with a static (Pagefind) search, and publishing `data/` as versioned JSON | [site/CLAUDE.md](site/CLAUDE.md) |

## How the pieces relate

- `section-tool` edits chapter files (`TextNode[]` arrays). Its Cloudflare Pages Function saves them to `data/chapters/` through the GitHub API. Offline, `yarn offline` serves the same editor from a local Node server that writes `data/chapters/` in the local checkout and commits each save locally (pushing stays manual); both share one save implementation. The offline save also re-aligns the saved chapter's classes (`yarn align --chapter`) into the same commit; for cloud saves, the `realign` GitHub workflow (`.github/workflows/realign.yml`) re-aligns after each push to `master` and commits the changed `data/alignments/`.
- `data/tools` validates `data/` (catalog grammar, stable IDs, JSON Schemas) and writes `data/dist/v1/`. This directory is generated and git-ignored.
- `site`'s `yarn build` runs the data build, then Hugo, then the Pagefind search index over what the site published (`/search/`). Hugo renders pages from `data/chapters/` and the generated catalog, and publishes `data/dist/v1/` at `/data/v1/`. Other clients, such as the lessons2 Flutter app, read that published JSON, using the Dart models in `packages/dart/`.
- Both Dart packages are published to pub.dev from GitHub Actions when a tag is pushed (`shaar_hayichud_data-v<version>`, `shaar_hayichud_snapshot-v1.<YYYYMMDD>.<n>`; `.github/workflows/publish-*.yml`); `dart.yml` checks them on PRs. lessons2 depends on the published versions, so nothing from this repo is copied or committed there: a data change reaches the app's bundled copy only when a snapshot is tagged and lessons2 upgrades to it (between snapshots the app fetches `/data/v1/`). The snapshot's data (`packages/snapshot/data/`) is git-ignored and shipped through the package's `.pubignore`; the Dart models are committed.
- `data/tools` `yarn transcribe` stores Sofer.ai word-timestamped transcripts of classes in `data/transcripts/` (needs `SOFER_API_KEY`; never commit the key), and `yarn align` maps them to chapter line IDs in `data/alignments/`. `yarn outline` stores Sofer topic outlines in `data/outlines/`. `data/retime` (Python, uv; never needed by the build or deploy) re-times Sofer's often-broken word times against the audio into `data/retimed/`, which `yarn align`, the published outlines and the study guides' times prefer; a stale retimed file fails the build. All are keyed by catalog lecture ID and validated by the data build, which publishes the alignments and outlines of the lectures allowlisted in `data/audio-publish.json` under `/data/v1/{alignments,outlines}/`. Transcripts are never published or rendered: they stay in `data/` as the source of alignments, re-timing and study guides. See [data/README.md](data/README.md#transcripts-and-alignments).
- `data/retime`'s `backchannel` (extra `edit`; never needed by the build or deploy) finds the Markel listener's standalone "Right."s and writes `data/edits/` edit lists (keyed by lecture ID, validated by the data build, not published) plus room-tone-filled `<stem> (edited).mp3` files of the same duration, uploaded next to the originals; `classes.txt` then points at them with `@ old-id` lines, so IDs and all timestamps stay valid.
- `data/study/<series>/chapter_NN.json` are study guides: a class series' teaching of a chapter as passages (line IDs) with a phrase-by-phrase translation and small blocks of prose (explanation, mashal, story, question, aside, ...) each anchored to a lecture ID and a word range of its transcript. They are written by people or agents following `data/study/STYLE.md` (the `study-chapter` skill in `.claude/skills/`; the `study-review` skill builds the claude.ai pages a person reviews them on and writes the decisions back), keep the class uncensored with `sensitivity` flags for the public edition, are checked by the data build (`yarn study-check` is the strict check). A series is published in one of two tiers, set in its `series.json`, always in its public edition (sensitive blocks replaced or dropped), to `/data/v1/study/` with Dart models: `"public"` (Rabbi Walters and Rabbi Markel, `markel-advanced`), listed in `study/index.json` and rendered at `/study/<series>/chapter-N/`, linked from chapter pages, class boxes, outlines and /texts; or `"advanced"` (published unlisted; none today), listed only in `study/index-advanced.json` and rendered at `/advanced/<series>/chapter-N/`: noindex, disallowed in robots.txt, out of the sitemap, feeds and search, linked from nowhere (see [site/CLAUDE.md](site/CLAUDE.md#advanced-study-guide-pages)). A series with neither is not published. See [data/README.md](data/README.md#study-guides-datastudy).
- Catalog IDs are persisted by apps (favorites, downloads). Never change an existing ID. `data/README.md` explains how.
- Rabbi Walters is one series (`:0`, study series `walters`) covering the whole book, put together from three recordings: chapters 1-10 from 2020, 11-32 from the original class, 33-54 from 5784. Where two recordings cover a chapter the newest is in the series and the original is behind "More" (`:127`, "Original Series", `extra`); the unedited 2020 copies are hidden (`:75`). Keep it one series: listeners should not have to choose by year.
- An `extra` line after a `classes.txt` heading publishes that series or section as `"extra": true`: still reachable, but apps and the site list it last behind "More" (Rabbi Walters' Original Series, and the unedited copies of his other classes). A `hidden` line (series only) goes further: listed nowhere, published only so that saved IDs resolve. Extra and hidden blocks stay at the end of the file so apps that predate the flag list them last.
- Chapter text is made of lines with stable, corpus-unique random IDs, so alignments and study guides can point at a line. Anything that rewrites chapter text (the editor, scripts) must carry existing line IDs over and mint new ones only for new lines. Sections have no persisted ID. The site renders each line as an element whose HTML `id` is the line ID.

Each sub-project, `data/tools` and the Dart packages have their own dependency trees. There is no build step at the repo root.

In Claude Code cloud sessions, `.claude/hooks/session-start.sh` installs Hugo (pinned to Cloudflare Pages' default, 0.147.7 extended) and the Dart SDK into `~/.local`, then each project's dependencies. It does nothing in local sessions. Change the pinned versions there.

## Repo-level Commands

```bash
# Data (validate + generate dist/v1)
cd data/tools
yarn install
yarn build-data
yarn test
yarn study-check    # strict check of data/study/ (study guides)

# Dart models package (needs data/dist/v1 built first)
cd packages/dart
dart pub get
dart run tool/generate_models.dart   # after changing data/schema/v1
dart analyze
dart test

# Data snapshot package (needs data/dist/v1 built first)
cd packages/snapshot
dart pub get
dart run tool/build_snapshot.dart    # writes data/v1/ (git-ignored)
dart test

# Section tool (Angular)
cd section-tool
yarn install
yarn start       # dev server at http://localhost:4200
yarn offline     # offline editor at http://localhost:4300; saves commit locally
yarn test        # Vitest unit tests

# Site (Hugo; needs hugo on PATH)
cd site
yarn build       # data build + Hugo build + search index → hugo/public/
yarn serve       # data build + Hugo dev server with live reload
yarn test        # unit tests for lib/json-renderer.js
```
