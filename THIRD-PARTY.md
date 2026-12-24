# Other people's work

b3 code is a port of T3 Code and contains parts of it: its texts, SQL, scripts, prompts, tool descriptions and recorded test sessions.

| What | Where | License |
|---|---|---|
| [T3 Code](https://github.com/pingdotgg/t3code) at `e381aa7c078` | everywhere | MIT, Copyright (c) 2026 T3 Tools Inc. |
| [Blood](https://blood-lang.org)'s packages `http`, `bsqlite` and `pty`, and the coder of its standard library | `vendor/`, some of it changed | MIT, Copyright (c) 2026 Anomaly |
| [libdeflate](https://github.com/ebiggers/libdeflate), whose search for matches is followed | `vendor/deflate` | MIT, Copyright 2016 Eric Biggers, Copyright 2024 Google LLC |
| [Playwright](https://github.com/microsoft/playwright) 1.64.1, the script it runs in pages | `pkg/server_browser/scripts_gen.blood` | [Apache 2.0](licenses/apache-2.0.txt), Copyright (c) Microsoft Corporation. Contains code derived from [Puppeteer](https://github.com/puppeteer/puppeteer), also Apache 2.0 |
| [Effect](https://github.com/Effect-TS/effect) 4.2.0 | bundled in `pkg/provider_cursor/worker_js.blood` and `pkg/workflows/runner_js.blood` | MIT, Copyright (c) 2023 Effectful Technologies Inc |
| [micromark](https://github.com/micromark/micromark), [mdast](https://github.com/syntax-tree/mdast), [remark](https://github.com/remarkjs/remark), [unified](https://github.com/unifiedjs/unified) and the small packages under them | bundled in `pkg/provider_cursor/worker_js.blood`; `pkg/chat_md` and `pkg/hast` behave like them | MIT, Copyright (c) Titus Wormer and others |
| [extend](https://github.com/justmoon/node-extend) | bundled in `pkg/provider_cursor/worker_js.blood` | MIT, Copyright (c) 2014 Stefan Thomas |
| [parse5](https://github.com/inikulin/parse5) and [entities](https://github.com/fb55/entities) | `pkg/hast` behaves like the first and has the table of the second | MIT, Copyright (c) 2013-2019 Ivan Nikulin; [BSD 2-clause](licenses/entities-bsd-2-clause.txt), Copyright (c) Felix Böhm |
| [Unicode](https://www.unicode.org) data | tables in `pkg/jstext`, `pkg/orch_output` and `vendor/bsqlite` | [Unicode License V3](licenses/unicode-v3.txt), Copyright © 1991-2026 Unicode, Inc. |
| [Lucide](https://github.com/lucide-icons/lucide) | strokes of the icons in `app/look/icon_data.blood` | ISC, Copyright (c) Lucide Contributors |
| [Inter](https://github.com/rsms/inter) 4.0 | the window's letters, `app/desktop/fonts` | [SIL Open Font License 1.1](licenses/inter-ofl-1.1.txt), Copyright (c) 2016 The Inter Project Authors |
| [Liberation Mono](https://github.com/liberationfonts/liberation-fonts) Bold | outlines of the letters on project badges, `app/look/mark_data.blood` | SIL Open Font License 1.1, Copyright (c) 2012 Red Hat, Inc. |
| [@pierre/trees](https://www.npmjs.com/package/@pierre/trees) | file icons in `app/look/lang_data.blood` | Apache-2.0, Copyright (c) The Pierre Computer Company |
| [Figtree](https://github.com/erikdkennedy/figtree) | letters of the logo | SIL Open Font License 1.1, Copyright 2022 The Figtree Project Authors |

The MIT license, for all of the above that name it, is the text in [LICENSE](LICENSE) with their copyright line in place of ours.

Not part of this repository: `@cursor/sdk`, which the server installs from npm for Cursor threads, and [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), which it builds for voice.

T3 Code, T3 Connect and T3 Tools are names of T3 Tools, Inc. b3 code is unofficial.
