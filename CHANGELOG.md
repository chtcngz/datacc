# Changelog

All notable changes to **datacc** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.27.1](https://github.com/chtcngz/datacc/compare/v0.27.0...v0.27.1) (2027-01-02)


### Bug Fixes

* **web:** a click on a table only selects it, its arrow shows the columns ([#106](https://github.com/chtcngz/datacc/issues/106)) ([80b44ea](https://github.com/chtcngz/datacc/commit/80b44ea3a89d86161e798a7ecbd70c644c73cd5c))

## [0.27.0](https://github.com/chtcngz/datacc/compare/v0.26.0...v0.27.0) (2027-01-01)


### Features

* **web:** requests from a service's OpenAPI document ([#104](https://github.com/chtcngz/datacc/issues/104)) ([3ccfbb9](https://github.com/chtcngz/datacc/commit/3ccfbb981181db7a10800d9ed3e2a15e068216c8))

## [0.26.0](https://github.com/chtcngz/datacc/compare/v0.25.0...v0.26.0) (2026-12-31)


### Features

* **web:** lay the API client out as in Postman ([#102](https://github.com/chtcngz/datacc/issues/102)) ([424ff3e](https://github.com/chtcngz/datacc/commit/424ff3ebf8bfe15b03b2965ea973036b00b5f6ad))

## [0.25.0](https://github.com/chtcngz/datacc/compare/v0.24.0...v0.25.0) (2026-12-30)


### Features

* **web:** take a query from the program that shows datacc ([#100](https://github.com/chtcngz/datacc/issues/100)) ([15716a7](https://github.com/chtcngz/datacc/commit/15716a772a3a1b360d6f33dd28909c044d1210d0))

## [0.24.0](https://github.com/chtcngz/datacc/compare/v0.23.0...v0.24.0) (2026-12-29)


### Features

* **web:** DataGrip's text sizes, the fonts inside, a size for the code editors ([#98](https://github.com/chtcngz/datacc/issues/98)) ([0ce43eb](https://github.com/chtcngz/datacc/commit/0ce43eb8d0e553ca6a03b2358f3de8d760814608))

## [0.23.0](https://github.com/chtcngz/datacc/compare/v0.22.0...v0.23.0) (2026-12-28)


### Features

* connect through an SSH tunnel ([#90](https://github.com/chtcngz/datacc/issues/90)) ([9536fb9](https://github.com/chtcngz/datacc/commit/9536fb96d88833b6917322b71e7bd13cbb64cfc8))
* **postgres:** running queries, locks and sizes, with a way to stop them ([#91](https://github.com/chtcngz/datacc/issues/91)) ([53cc6f0](https://github.com/chtcngz/datacc/commit/53cc6f0b0ca49abff1376e8e9669028373f7163e))
* **redis:** new streams, and commands watched live ([#88](https://github.com/chtcngz/datacc/issues/88)) ([d495eeb](https://github.com/chtcngz/datacc/commit/d495eebd47c546a29427bdfa41592abb3059f6ab))
* search everywhere finds Redis keys, Kafka topics and NATS streams ([#89](https://github.com/chtcngz/datacc/issues/89)) ([490b4e8](https://github.com/chtcngz/datacc/commit/490b4e85fb16f5cf57c036678081301a1885a74f))


### Bug Fixes

* a refused SSH password is told as such, the Redis bar fits a narrow panel ([#96](https://github.com/chtcngz/datacc/issues/96)) ([58f42f4](https://github.com/chtcngz/datacc/commit/58f42f4f1e25d31b065d048e22610ee6c529a623))
* **kafka:** a broker that comes back is read by itself ([#97](https://github.com/chtcngz/datacc/issues/97)) ([82e0ba1](https://github.com/chtcngz/datacc/commit/82e0ba1936b44c4f7f0fb7417736850a1ec6f960))
* **postgres:** the table tree loads while a table is locked ([#93](https://github.com/chtcngz/datacc/issues/93)) ([f2b8c2a](https://github.com/chtcngz/datacc/commit/f2b8c2a057f5e8d5647f9eba776ff343d3b9e18a))
* **ssh:** a connection asked for while the tunnel ends does not hang ([#94](https://github.com/chtcngz/datacc/issues/94)) ([66873db](https://github.com/chtcngz/datacc/commit/66873db0d20ea0f7eb8b7d4e3b9dacde50f2c4b3))
* **web:** an engine's screen stays as it is while another one is looked at ([#95](https://github.com/chtcngz/datacc/issues/95)) ([d170628](https://github.com/chtcngz/datacc/commit/d17062872b62305b3adcf5f21555bed3df8554b6))

## [0.22.0](https://github.com/chtcngz/datacc/compare/v0.21.1...v0.22.0) (2026-12-28)


### Features

* **ui:** more room for the data: NATS in one strip, one-line grid toolbar ([#83](https://github.com/chtcngz/datacc/issues/83)) ([4e9da34](https://github.com/chtcngz/datacc/commit/4e9da3459bbcab35a312e247bebd8f3565396c14))
* **ui:** rework every screen: named rail, object-first NATS, clearer grid toolbar ([#81](https://github.com/chtcngz/datacc/issues/81)) ([5b6c127](https://github.com/chtcngz/datacc/commit/5b6c127cd92cf78089bd143bfbaaa9652575fef5))

## [0.21.1](https://github.com/chtcngz/datacc/compare/v0.21.0...v0.21.1) (2026-12-28)


### Bug Fixes

* the Kafka screen tells the truth while a broker is down, an early cancel keeps the transaction ([#78](https://github.com/chtcngz/datacc/issues/78)) ([340fc01](https://github.com/chtcngz/datacc/commit/340fc016bc473d41c89fc4dc9e21e66f3e304e5b))
* **web:** hints name a Mac's own keys, ⌘ in place of Ctrl ([#80](https://github.com/chtcngz/datacc/issues/80)) ([68a462f](https://github.com/chtcngz/datacc/commit/68a462f18d6365ee8f4a1b210b86ba16d622b1bf))

## [0.21.0](https://github.com/chtcngz/datacc/compare/v0.20.0...v0.21.0) (2026-12-27)


### Features

* a clearer Kafka screen, newest records first ([#74](https://github.com/chtcngz/datacc/issues/74)) ([4d96ce0](https://github.com/chtcngz/datacc/commit/4d96ce03aaa6ee6ab770b53ec3c558b239378ba8))
* IntelliJ's column selection, carets and line keys in the editors ([#73](https://github.com/chtcngz/datacc/issues/73)) ([844452e](https://github.com/chtcngz/datacc/commit/844452e959d44fca2c32ce7787836c4dde5ee0d0))
* **web:** five more dark palettes, chosen in Rıhtım ([#77](https://github.com/chtcngz/datacc/issues/77)) ([a65b6e1](https://github.com/chtcngz/datacc/commit/a65b6e127bb84c0d211ad26b15a155ef4d2701e6))


### Bug Fixes

* Ctrl+Alt+Shift+J selects all the same words on Windows ([#76](https://github.com/chtcngz/datacc/issues/76)) ([735ef10](https://github.com/chtcngz/datacc/commit/735ef10b026c85b4cb081280e2bbf64890a1363d))
* **web:** softer dark colors, the open tab and its editor are one surface ([#75](https://github.com/chtcngz/datacc/issues/75)) ([a094411](https://github.com/chtcngz/datacc/commit/a09441139043992349e8c75842fac1ec708b9c7a))
* write generated SQL without needless quotes and color names as names ([#71](https://github.com/chtcngz/datacc/issues/71)) ([c2094e9](https://github.com/chtcngz/datacc/commit/c2094e9865bb27ba2d1d15ef98b6de2aa15094e1))

## [0.20.0](https://github.com/chtcngz/datacc/compare/v0.19.0...v0.20.0) (2026-12-27)


### Features

* a wrong WHERE keeps the table, Redis searches find, NATS names from a list ([#70](https://github.com/chtcngz/datacc/issues/70)) ([d17b929](https://github.com/chtcngz/datacc/commit/d17b929bc5a67de9f431c8ac4df182e61e911c54))
* pages for the results of a query in the console ([#69](https://github.com/chtcngz/datacc/issues/69)) ([ffa5075](https://github.com/chtcngz/datacc/commit/ffa50757417a1472c504c9fd86a1be43a8b1eef6))


### Bug Fixes

* buttons that delete have a soft red on every screen ([#67](https://github.com/chtcngz/datacc/issues/67)) ([40bdf4d](https://github.com/chtcngz/datacc/commit/40bdf4d9279a28256788ff4e763eea0f80137e55))
* the NATS page no longer draws an amber line under its tabs ([#68](https://github.com/chtcngz/datacc/issues/68)) ([c3e3646](https://github.com/chtcngz/datacc/commit/c3e3646329add2cd38f27d52db80ecb7007e90d4))
* the pager and toolbar of the data grid no longer cover rows and fields ([#65](https://github.com/chtcngz/datacc/issues/65)) ([ff361ac](https://github.com/chtcngz/datacc/commit/ff361ac9beff9f58153f07a8fb88cd0d8f85f39b))

## [0.19.0](https://github.com/chtcngz/datacc/compare/v0.18.0...v0.19.0) (2026-12-26)


### Features

* copy, paste and export of the data grid as in DataGrip, with Excel files ([#62](https://github.com/chtcngz/datacc/issues/62)) ([8ffd639](https://github.com/chtcngz/datacc/commit/8ffd639b11f258c40e1de92831e91dc0dcf1e92d))


### Bug Fixes

* stricter defaults for requests and saved passwords, and a newer PostgreSQL driver ([#64](https://github.com/chtcngz/datacc/issues/64)) ([aed1278](https://github.com/chtcngz/datacc/commit/aed12783fe827ba8c3dcc500ab27e3b4e98bc6fd))

## [0.18.0](https://github.com/chtcngz/datacc/compare/v0.17.0...v0.18.0) (2026-12-26)


### Features

* datacc as a program of its own, in the browser or its own window ([#59](https://github.com/chtcngz/datacc/issues/59)) ([a494f9c](https://github.com/chtcngz/datacc/commit/a494f9c62f2dc399342c21b27dd1814a3286df66))

## [0.17.0](https://github.com/chtcngz/datacc/compare/v0.16.0...v0.17.0) (2026-12-26)


### Features

* JSON opens by depth, colored and copyable everywhere; softer value text ([#55](https://github.com/chtcngz/datacc/issues/55)) ([0b40fc0](https://github.com/chtcngz/datacc/commit/0b40fc0e4ebe3eba844ad497b8459f5d2e7fb9fd))


### Bug Fixes

* a click on another engine goes to that service's page in Rıhtım ([#58](https://github.com/chtcngz/datacc/issues/58)) ([a46462c](https://github.com/chtcngz/datacc/commit/a46462cf622c45e5f7ae555e5655c4ae938bf53e))
* closing a SQL console no longer makes the next one's number grow ([#56](https://github.com/chtcngz/datacc/issues/56)) ([1ed6688](https://github.com/chtcngz/datacc/commit/1ed6688f026dc52069e7eed8fe03b1729f4a6503))

## [0.16.0](https://github.com/chtcngz/datacc/compare/v0.15.0...v0.16.0) (2026-12-26)


### Features

* **ui:** modernize all modules with DataGrip-inspired quiet chrome and visual polish ([eb37889](https://github.com/chtcngz/datacc/commit/eb378893a29cdf574a7d8a5220aaa59623ff7cae))


### Bug Fixes

* Shift twice opens one search, not Rıhtım's too ([#54](https://github.com/chtcngz/datacc/issues/54)) ([bf45bfb](https://github.com/chtcngz/datacc/commit/bf45bfb82e1a8afe19606ecbfd6c204cb99bfb46))

## [0.15.0](https://github.com/chtcngz/datacc/compare/v0.14.0...v0.15.0) (2026-12-25)


### Features

* a small API client: requests, collections, environments and history ([#50](https://github.com/chtcngz/datacc/issues/50)) ([baeff1b](https://github.com/chtcngz/datacc/commit/baeff1beb27d6132440c1417c34d13de6365e9e0))
* Kafka: messages, consumer groups, cluster and Schema Registry ([#47](https://github.com/chtcngz/datacc/issues/47)) ([fa02dfd](https://github.com/chtcngz/datacc/commit/fa02dfdffdbdd726700118866d8f4aa69de28e23))
* NATS: streams, messages, KV, objects and safe changes ([#49](https://github.com/chtcngz/datacc/issues/49)) ([95bc7c6](https://github.com/chtcngz/datacc/commit/95bc7c69bdcf28aa2d3f6d0cb28ceee77168fdc8))
* work with the page around it: saved files, found .creds files, shared requests ([#51](https://github.com/chtcngz/datacc/issues/51)) ([db42a88](https://github.com/chtcngz/datacc/commit/db42a882b14113e2eccc95c0aa77b994c2b83040))


### Bug Fixes

* the API client's Import button is not cut off in a narrow window ([#52](https://github.com/chtcngz/datacc/issues/52)) ([06fbed2](https://github.com/chtcngz/datacc/commit/06fbed2077c14437345849e72c96cd5f4bc8a85b))

## [0.14.0](https://github.com/chtcngz/datacc/compare/v0.13.2...v0.14.0) (2026-12-24)


### Features

* **web:** give datacc the ccaps look, lime accent on near-black ([#44](https://github.com/chtcngz/datacc/issues/44)) ([a02d8ea](https://github.com/chtcngz/datacc/commit/a02d8eabfb4359599df7d23f9ec6e9f7aa6e1fc7))


### Bug Fixes

* **web:** a softer lime accent in the dark theme ([#46](https://github.com/chtcngz/datacc/issues/46)) ([c6dde16](https://github.com/chtcngz/datacc/commit/c6dde162cf0ce0f8b3df7ed5201b84d490da6537))

## [0.13.2](https://github.com/chtcngz/datacc/compare/v0.13.1...v0.13.2) (2026-12-24)


### Bug Fixes

* **docker:** the arm64 image holds an arm64 binary ([#42](https://github.com/chtcngz/datacc/issues/42)) ([f8e91d3](https://github.com/chtcngz/datacc/commit/f8e91d3d000772016203731a21a9ca363f3281e3))

## [0.13.1](https://github.com/chtcngz/datacc/compare/v0.13.0...v0.13.1) (2026-12-24)


### Bug Fixes

* **redis:** keep a hash field's own TTL when its value is edited ([#40](https://github.com/chtcngz/datacc/issues/40)) ([e8c4bd5](https://github.com/chtcngz/datacc/commit/e8c4bd5eda68e5a6e22fe4749470f4a1f011751e))

## [0.13.0](https://github.com/chtcngz/datacc/compare/v0.12.0...v0.13.0) (2026-12-23)


### Features

* DEFAULT_ENGINE names the screen to open with ([#38](https://github.com/chtcngz/datacc/issues/38)) ([8967749](https://github.com/chtcngz/datacc/commit/8967749b39c9e3f915ca5c0fd8939b203fc8ad92))

## [0.12.0](https://github.com/chtcngz/datacc/compare/v0.11.0...v0.12.0) (2026-12-23)


### Features

* a screen for the slow commands of Redis ([#34](https://github.com/chtcngz/datacc/issues/34)) ([ea795d9](https://github.com/chtcngz/datacc/commit/ea795d9b9bb8e5e8a511e38a1acb8fe152557583))
* listen to Redis Pub/Sub on a connection of its own ([#37](https://github.com/chtcngz/datacc/issues/37)) ([364bb30](https://github.com/chtcngz/datacc/commit/364bb30ee80127d1cee3f64e4049677141734640))
* Redis connections with a custom CA and client certificate ([#35](https://github.com/chtcngz/datacc/issues/35)) ([94f6f3f](https://github.com/chtcngz/datacc/commit/94f6f3f7a3ec28a8a0a5bc02c029fc433b259adb))
* show what takes the memory of a Redis database ([#36](https://github.com/chtcngz/datacc/issues/36)) ([ebf8108](https://github.com/chtcngz/datacc/commit/ebf810889cac55b8b29f2123d6872953383a7c5e))


### Bug Fixes

* saving a Redis key no longer overwrites other people's changes ([#32](https://github.com/chtcngz/datacc/issues/32)) ([d479ce4](https://github.com/chtcngz/datacc/commit/d479ce43028117f80ace07946b8e038bb1f9b53f))

## [0.11.0](https://github.com/chtcngz/datacc/compare/v0.10.0...v0.11.0) (2026-12-22)


### Features

* add a live database mode ([#23](https://github.com/chtcngz/datacc/issues/23)) ([8c50a7f](https://github.com/chtcngz/datacc/commit/8c50a7f490714b4ae9a42460a0d71665f9482a02))
* give way when a query slows others down ([#26](https://github.com/chtcngz/datacc/issues/26)) ([b703fbc](https://github.com/chtcngz/datacc/commit/b703fbc73c3d23985a49732e36131ed8681bde1c))
* keep queries from being a burden on the database ([#21](https://github.com/chtcngz/datacc/issues/21)) ([14a899e](https://github.com/chtcngz/datacc/commit/14a899eb4c9f8169213ef8dd78b16da4a7627579))


### Bug Fixes

* a cut-off export no longer looks complete ([#24](https://github.com/chtcngz/datacc/issues/24)) ([9060485](https://github.com/chtcngz/datacc/commit/906048588bee56041dcf2acb665a4309a115a18d))
* many short queries give way to others too ([#29](https://github.com/chtcngz/datacc/issues/29)) ([5c476d4](https://github.com/chtcngz/datacc/commit/5c476d446e30b006d0fe0f5097318b77035a58c9))
* pages no longer repeat or skip rows, and windows keep their own tabs ([#27](https://github.com/chtcngz/datacc/issues/27)) ([307456b](https://github.com/chtcngz/datacc/commit/307456b971952fc33309fd1563e4ecb3d08835d9))
* queries start one by one on a full server ([#31](https://github.com/chtcngz/datacc/issues/31)) ([1e05bef](https://github.com/chtcngz/datacc/commit/1e05beface5dd3c419cfb3b574fc7adda11d1892))
* Redis windows no longer share their database and connection ([#25](https://github.com/chtcngz/datacc/issues/25)) ([f211223](https://github.com/chtcngz/datacc/commit/f211223c293fd74f5ee67a2998bc9db402c049f6))
* wide results and large diagrams no longer make the page stutter ([#28](https://github.com/chtcngz/datacc/issues/28)) ([4895877](https://github.com/chtcngz/datacc/commit/4895877d89ec7a48622e5e7b9dcc04c87175009a))

## [0.10.0](https://github.com/chtcngz/datacc/compare/v0.9.0...v0.10.0) (2026-12-22)


### Features

* chart of a result ([#19](https://github.com/chtcngz/datacc/issues/19)) ([d761228](https://github.com/chtcngz/datacc/commit/d7612284fe1efbf0082e7974638b6679c7414bd7))
* compare the structure and data of tables ([#18](https://github.com/chtcngz/datacc/issues/18)) ([ddd1b79](https://github.com/chtcngz/datacc/commit/ddd1b797346e1a5b7ce5ceb5c6ff18499f9e56a0))
* diagram of tables and foreign keys ([#17](https://github.com/chtcngz/datacc/issues/17)) ([ecc215e](https://github.com/chtcngz/datacc/commit/ecc215e00f850e1818360406f6a62fea98935744))
* edit join results, transposed and record views ([#16](https://github.com/chtcngz/datacc/issues/16)) ([598fb70](https://github.com/chtcngz/datacc/commit/598fb704aedabd1007b94daa193195a4dd939f28))
* functions, types and triggers in the tree, structure dialogs, query parameters ([#14](https://github.com/chtcngz/datacc/issues/14)) ([8b9ffec](https://github.com/chtcngz/datacc/commit/8b9ffec2ad79f0ca8590115796690b5114603283))
* **grid:** sort by several columns, move and pin columns, totals of the selection ([#11](https://github.com/chtcngz/datacc/issues/11)) ([99e0c69](https://github.com/chtcngz/datacc/commit/99e0c69565fd9ce9adfef5606bc9356ae247eb79))
* import CSV, TSV and JSON files into a table ([#15](https://github.com/chtcngz/datacc/issues/15)) ([5e815fd](https://github.com/chtcngz/datacc/commit/5e815fd5c4e619bc136b3a7a5a6c22c16c49f392))
* **ui:** search everywhere, pinned tabs, quick documentation, tree menus and folding ([#13](https://github.com/chtcngz/datacc/issues/13)) ([b8c6219](https://github.com/chtcngz/datacc/commit/b8c621906613c1c6f706346230e96d43546277e3))

## [0.9.0](https://github.com/chtcngz/datacc/compare/v0.8.0...v0.9.0) (2026-12-22)


### Features

* **console:** results per statement, manual transactions, find and replace, kept tabs ([#9](https://github.com/chtcngz/datacc/issues/9)) ([13f542f](https://github.com/chtcngz/datacc/commit/13f542fa819e7fd094166e05f3a861ff16350bb9))
* **grid:** foreign key navigation, filter by cell, typing over a cell ([#10](https://github.com/chtcngz/datacc/issues/10)) ([87e94fb](https://github.com/chtcngz/datacc/commit/87e94fbe2f925f3add87e25c507b71a8ff7f2961))


### Bug Fixes

* keep unsaved edits, open transactions and later errors from getting lost ([#7](https://github.com/chtcngz/datacc/issues/7)) ([4923ed2](https://github.com/chtcngz/datacc/commit/4923ed25611b31fb87b9701917d7a0bdf6e6f319))

## [0.8.0](https://github.com/chtcngz/datacc/compare/v0.7.0...v0.8.0) (2026-12-22)


### Features

* browse and switch between all databases of a connection ([#3](https://github.com/chtcngz/datacc/issues/3)) ([1d67e28](https://github.com/chtcngz/datacc/commit/1d67e28d4bfc79184f0adda1d2cf4f2889e2a555))
* **explorer:** open tree rows with a single click ([#4](https://github.com/chtcngz/datacc/issues/4)) ([893b65b](https://github.com/chtcngz/datacc/commit/893b65b3b56f4031a51bb7f7d71c6d29accdf7b1))
* **grid:** DataGrip-style selection and export of the selected rows ([#6](https://github.com/chtcngz/datacc/issues/6)) ([a21000f](https://github.com/chtcngz/datacc/commit/a21000f7941145e1c86470a4f14b2396c5f7d4d0))

## [0.7.0](https://github.com/chtcngz/datacc/compare/v0.6.0...v0.7.0) (2026-12-21)


### Features

* **redis:** DataGrip UI overhaul, regex bulk delete (SCAN+UNLINK), and Redis Properties modal ([fe54ded](https://github.com/chtcngz/datacc/commit/fe54deda326ddf21fbaf53a4c6cf6e8f920f80f7))

## [0.6.0](https://github.com/chtcngz/datacc/compare/v0.5.0...v0.6.0) (2026-12-21)


### Features

* 1:1 DataGrip UI, Data Sources Properties modal, copy-paste DBs, and native multi-arch Docker build ([d570f46](https://github.com/chtcngz/datacc/commit/d570f46c9031a8246cdc7aaf1c66d81e20b966be))

## [0.5.0] - 2026-12-21

### Changed
- **BREAKING:** Renamed project, Go module, binary, Docker image, and repository from `ccdb`/`dbcc` to **`datacc`** (`getccapps/datacc`, `github.com/chtcngz/datacc`).
- Overhauled `README.md` with Docker quick-start scenarios, Kubernetes sidecar example, Nginx subpath/iframe embedding guide, and shields.io badges.

### Added
- Complete SVG & PNG brand logo kit (`assets/brand/`), browser favicon (`./favicon.svg`), and `DataccLogoIcon` UI mark.
- Runtime version injection via `VERSION`, `-version` CLI flag, `/api/health` `version` field, and OCI image version label.
- Automated semantic versioning with `release-please` and multi-arch (`linux/amd64`, `linux/arm64`) Docker Hub auto-publishing workflow (`.github/workflows/release.yml`).
- MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `.gitattributes`, and GitHub issue templates.

## [0.4.0] - 2026-12-21

### Added
- **PostgreSQL:** `GET /api/table/ddl` (`CREATE TABLE`/`VIEW`/constraint/index DDL viewer), visual `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` execution plan tree, in-memory Query History, and server-side grid pagination (`LIMIT`/`OFFSET`).
- **Redis:** Inline key rename (`RENAMENX`), Stream `XADD`/`XDEL` editor actions, `GET /api/redis/info` live stats modal, and runtime second-engine connection dialog.
- Initial `README.md`, `docker-compose.yml`, and CI workflow (`.github/workflows/ci.yml`).

## [0.3.0] - 2026-12-21

### Added
- **Redis IDE (`internal/redis`):** Zero-dependency pure-Go RESP2 client (TLS, ACL username/password, logical DB selector).
- Safe `SCAN`-based key explorer (tree & flat views), glob pattern filter, cursor pagination, and type/TTL badges.
- Editors for all 6 Redis data types (`STRING`, `HASH`, `LIST`, `SET`, `ZSET`, `STREAM`) with `KEEPTTL` preservation on string updates.
- Interactive Redis CLI console and vertical-rail PostgreSQL/Redis engine switcher.

## [0.2.5] - 2026-12-21

### Added
- **PostgreSQL DataGrip-Lite IDE:** Islands Dark & Light themes, Schema Explorer, multi-tab CodeMirror 6 SQL Console, virtualized TanStack data grid, direct in-cell editing, Value Editor, atomic PK-based transactions (`409 ROW_CONFLICT` guard), query cancellation (`499 QUERY_CANCELLED`), and streaming CSV/JSON exports.
- Row & table SQL generators (`INSERT`, `UPDATE`, `DELETE`, `JSON`, `SELECT columns`).
- Subpath-tolerant routing (`/explorer/<id>/`), cookie-less `AUTH_TOKEN`, iframe compatibility, `SIGTERM` graceful shutdown, and `< 20 MB` `FROM scratch` Docker image.
