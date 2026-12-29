# `dsh-web-app` UI Extension Mechanism Research (for the Dreamora Memory Center)

This document records a source-level investigation of DSH `0.4.0-rc.1` Web client plugin extensibility, defining a concrete implementation path for the minimal Memory Center UI. Every conclusion was verified against the local global install of `@deepseek-ai/dsh@0.4.0-rc.1` and official npm tarballs of the same version fetched from npmmirror (official packages ship their TypeScript `src/` in `files`) — no assumptions or guesswork.

Packages verified at `0.4.0-rc.1`: `dsh-web-app`, `dsh-client-modules`, `dsh-client-ui-slots`, `dsh-client-ui-sidebar`, `dsh-client-ui-layout`, `dsh-client-ui-settings`, `dsh-client-ui-primitives`, `dsh-client-ui-react`, `dsh-client-connection`, `dsh-host-webserver`, `dsh-client-ui-schedule`, and `dsh-deepseek-chat-import`.

## 1. Executive summary

1. **No separate UI package is needed.** `@dreamora/dsh-plugin` can be a dual-face plugin. Adding a `dsh.client` field and a `./client` export (`dist/client.js`) to its `package.json` makes `ClientModuleRegistry` automatically discover and serve the browser bundle, because it is already a Loader entry (`id: dreamora`) inserted by `cordis.patch.yml`. One package, one profile row, one `dist/` directory serves both the Node host (tools/services/HTTP routes) and the Web client (React panel).
2. **Recommended mount point: a sidebar item + full main panel.** Register `sidebar.panellist` (left-column nav icon + label) and `main` (root-scope keyed slot with a custom `MainPanelId`). Clicking the sidebar item is wired by the official sidebar shell to `layout.selectPanel(id)`, which renders our `main` key — no layout takeover required. Optional secondary placement: `settings.section` (a `list` slot inside the settings modal).
3. **Host ↔ browser communication: prefer `ctx.connection.fetch.register` (exact Fetch routes) over Typert RPC codegen.**
   - Connection's source (`dsh-client-connection/src/rpc-host.ts`) **enforces owner-only access itself** (`peer.principal.kind !== 'owner'` gets HTTP 403), on top of the `/api` carrier's Host/Origin checks and credential authentication.
   - The same Fetch handler is dispatched by both the **Web `/api` HTTP bridge** and the **Electron/shell carrier (`connection.rpc.open` shared Fetch handler)**. On the client, `globalThis.__DSH_TRANSPORT__?.fetch ?? fetch` works on both.
   - Avoids the `zod` schema generator (official `typert.host.js` outputs reach hundreds of KB and depend on `zod`) and `typert-loader` wiring. Routes can directly reuse our in-process `DreamoraDataAdmin`, `ScopeResolver`, and `readAuthorizedSource` functions.

## 2. `package.json` manifest contract and footguns

- `exports['./client']`: `clientExportOf` (`dsh-client-modules/src/index.ts`, ~lines 202–212) accepts a string `"./dist/client.js"` or `{ "types": "./dist/client.d.ts", "default": "./dist/client.js" }`. Root `"."` stays the Node host entry (`dist/index.js`); the browser never imports `"."`.
- `files` already includes `"dist"` and `"cordis.patch.yml"`, so `dist/client.js` ships in `pnpm pack` automatically.
- `dsh.client` fields (`DshClientManifest` in `dsh-client-modules/src/protocol.ts`):
  - `platform`: `"web"` (required).
  - `inject`: npm **package names** of other client plugins to wait for (e.g. `"@deepseek-ai/dsh-client-ui-sidebar"`, `"@deepseek-ai/dsh-client-ui-layout"`, `"@deepseek-ai/dsh-client-locale"`) — **NOT** Cordis service names like `'slots'`.
  - `immediately`: do not set; leave stage-1 eager loading to `ui-react`, `ui-slots`, and `ui-primitives` (`immediately: true`).
  - `external`: **ONLY** package ids of additional **dynamic graph rows** to preload (`preloadDynamicRows` in `client-modules/src/client/system.ts` looks each entry up in `graphRows` and throws if missing). **Never put `'react'` or `'react/jsx-runtime'` here**: they are module ids provided in the module table by `ui-react`, not graph-row package ids. Omit `external` entirely for our minimal client.
- Browser module exports (`src/client/index.ts`): export Cordis **service names** `export const inject = ['slots', 'locale']` and `export function apply(ctx: Context) { ... }`. These service-name strings differ from the package-name `dsh.client.inject` array.

## 3. Client bundle format and `tsdown` build plan

### 3.1 Official bundle wrapper (verified in `dsh-client-ui-schedule/lib/client.js` and `dsh-client-ui-slots/lib/client.js`)

`dist/client.js` is not plain ESM. It is a side-effecting lazy CJS factory registration:

```js
window.__ModuleLoader__.load({
  id: "@dreamora/dsh-plugin", // MUST equal package.json "name"
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    // ...bundled CJS code (require("react") resolves synchronously here)...
    return module.exports;
  }
});
```

Module resolution inside `require` (`client-modules/src/client/system.ts`, `resolveModuleId`):

- Checks exact `specifier` in `factories` / `provided` / `loadCache` / `staticIds` first; otherwise retries after stripping a trailing `/client` suffix.
- `require("react")` and `require("react/jsx-runtime")` hit the `provided` entries registered by `ui-react` (an `immediately` row that runs before all non-immediate rows). **Always externalize React — never bundle a second React copy** (that breaks hooks).
- Inline styles using DSH CSS custom properties avoid any CSS loader and keep runtime externals limited to `react` and `react/jsx-runtime`.

### 3.2 `tsdown` configuration notes for this repo

- Do **not** reuse `packages/dsh-plugin/tsdown.config.mjs` for the client: its `deps.onlyImport: [/^@deepseek-ai\//]` and `neverBundle` rules are Node-host-only gates.
- Add `tsdown.client.config.mjs`: `entry: { client: 'src/client/index.ts' }`, `platform: 'browser'`, `format: ['cjs']`, `fixedExtension: false`, `clean: false`, `dts: false`, `sourcemap: false`, `external: ['react', 'react/jsx-runtime']`, plus a small `renderChunk` wrapper emitting the exact `window.__ModuleLoader__.load(...)` CJS factory above (with `Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })` like official bundles).
- Update `build` script to: `tsc -p tsconfig.json --emitDeclarationOnly && tsdown && tsdown --config tsdown.client.config.mjs` (both configs `clean: false` so neither deletes the other's output).
- TypeScript separation: add `tsconfig.client.json` (`lib: ["ES2023", "DOM"]`, `jsx: "react-jsx"`, includes only `src/client/**/*`), exclude `src/client` from host `tsconfig.json` / `tsconfig.tests.json`, and append `tsc --noEmit -p tsconfig.client.json` to `typecheck`.
- Styling with verified DSH theme tokens (used by official `ui-schedule`): `--dsw-alias-bg-base`, `--dsw-alias-bg-layer-1`, `--dsw-alias-label-primary`, `--dsw-alias-label-secondary`, `--dsw-alias-label-tertiary`, `--dsw-alias-border-l1`, `--dsw-alias-border-l2`, `--dsw-alias-interactive-bg-hover`, `--dsw-radius-md`, `--dsw-alias-state-business-primary`. These adapt to light/dark themes automatically.

## 4. Verified slot names (`SlotMap` declarations)

Slot names, kinds, and scopes below were read directly from `declare module ... interface SlotMap` blocks in each package's `src/client/**/slots.ts` or `index.ts`:

| Slot | kind | scope | Owning package | Contract |
| --- | --- | --- | --- | --- |
| `sidebar.panellist` | list item with `id` | root | `@deepseek-ai/dsh-client-ui-sidebar` | Register `{ name: 'sidebar.panellist', id, order, label }` + icon component (receives `{ size, active }`). Sidebar shell handles clicks via `layout.selectPanel(id)` to the `main` entry of the same id |
| `main` | `keyed` | `root` | `@deepseek-ai/dsh-client-ui-layout` | Register `{ name: 'main', key: panelId, label }` + page component. `panelId` is `MainPanelId` (`'dreamora' as MainPanelId`, same as `ui-schedule`'s `'schedules' as MainPanelId`) |
| `settings.section` | `list` | `root` | `@deepseek-ai/dsh-client-ui-settings` | Optional section inside the settings modal |
| `shell.overlay` | `list` | `root` | `@deepseek-ai/dsh-client-ui-layout` | Global overlays / modals / toasts |

Cautions:

- `settings.launcher`, `settings.trigger`, `settings.header`, `settings.close`, `shell.bottom`, and `shell.leading` are `kind: 'single'` and occupied by the shell — do **not** override them.
- Layout service is provided under Cordis service name `'layout'` (`ui-layout/src/client/index.ts` calls `ctx.reflect.provide('layout', layout)`; exposes `selectPanel`). Use `ctx.get('layout')` or child `ctx.inject(['layout'], ...)` rather than adding `'layout'` to hard top-level `inject`.
- Register via `ctx.slots.inject('main', () => ctx.slots.register({...}, PageComp))` (matching official `ui-schedule/src/client/index.ts`) so registration binds to slot availability and auto-disposes on plugin unload/HMR.
- Reference sources: `dsh-client-ui-schedule/src/client/index.ts` (sidebar + main page, locale, inject conventions) and `dsh-deepseek-chat-import/src/client/mount.ts` + `client/upload.ts` (non-Typert HTTP fetch UI integration).

## 5. Host HTTP route contract (`ctx.connection.fetch.register`)

### 5.1 `ConnectionFetchRoute` (`dsh-client-connection/src/rpc.ts:143` and `rpc-host.ts`)

- `path: string`: **full absolute path starting with `/api/`** (`endpointFromPath('/api', route.path)` rejects anything not starting with `/api/`, and rejects empty segments or `.`/`..`). Example: `/api/dreamora/list`.
- `methods`: non-empty, duplicate-free method list (e.g. `['POST']`).
- `requestBody`: `'buffered' | 'streaming'`. `'buffered'` enforces the configured JSON body cap; GET/HEAD never carry bodies in either mode. Use `'buffered'` for JSON admin calls.
- `fetch(request: Request): Promise<Response>`: standard Fetch `Request`/`Response`; return `Response.json(...)`.

### 5.2 Security and lifecycle guarantees (verified line-by-line in `rpc-host.ts`)

1. **Owner-only**: exact routes bypass generic Gateway ACLs, so Connection itself enforces `if (peer.principal.kind !== 'owner') return new Response('forbidden', { status: 403 })` before invoking `route.fetch`. Non-owner peers (e.g. share viewers) never reach our handlers.
2. **Carrier trust & auth**: handled by the physical carrier. On Web it goes through the `/api` Host/Origin checks and Connection credential authentication; on Electron/shell it is dispatched through the shell's shared Fetch handler.
3. **Optional `connection` service & hot reload**: do not hard `inject: ['connection']` (would stall in minimal hosts without Connection). Use `ctx.inject(['connection'], (cctx) => { cctx.connection.fetch.register({...}); ... })` — `register` internally attaches disposal to `owner.effect`, so routes are removed automatically when the child fiber or plugin unloads.

### 5.3 Browser fetch helper (pattern from `dsh-deepseek-chat-import/src/client/upload.ts`)

Electron desktop loads via `file://`, so official clients prefer `globalThis.__DSH_TRANSPORT__.fetch` when present and fall back to `fetch`:

```ts
function callHost(path: string, body: unknown): Promise<Response> {
  const carrier = (globalThis as { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }).__DSH_TRANSPORT__?.fetch
    ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  return carrier(new URL(path, document.baseURI), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}
```

### 5.4 Scope and source authorization on HTTP routes (mandatory design)

- Never trust `origin` from the JSON request body. Accept `sessionId` (from browser `ctx.sessions` main-session snapshot) + `selector` (`workspace` | `global` | `project`+`repoDir`), verify host-side that `sessionId` exists and belongs to a main session (`header.origin === undefined`), and **hard-code `origin: undefined`** when calling `DreamoraDataAdmin` / `ScopeResolver`.
- Existing scope invariants still apply: workspace access requires current `resolveBySession` ownership; `project` requires canonical `repoDir` inside caller workspace main directory and pre-existing bindings on read; global still requires caller workspace resolution (`ScopeResolver`).
- Source readback in the UI **must reuse `readAuthorizedSource`** so deletion tombstones, workspace deletion, session migration, and fork-prefix revocation (`seq < inheritedEventCount`) all stay enforced. Do not add a privileged bypass that calls `sessionQuery.readEvent` without link/revocation checks.
- Import reuses `DreamoraDataAdmin.previewImport` -> `confirmImport` directly (10-minute single-use token, scope re-check on confirm, Core insert-only/tombstone-first semantics). Export uses non-overwriting `exportJsonToFile` or returns JSON content for a browser download.

## 6. Why Typert RPC was deferred (research note)

`dsh-api-remotes` README states client `ctx.remote` namespaces are **not** auto-discovered at runtime — they are fixed at build time via generated `./remote` modules mounted with `ctx.remote.$mount(...)`, paired with host `./typert` exports (large `zod` descriptor bundles) and `typert-loader` / `remoteAccess` wiring. For an alpha.1 single-user local Memory Center, `connection.fetch.register` gives the same transport reach and owner-only security with far less tooling surface. Typert can be revisited later if typed cross-package remote contracts or streaming subscriptions become necessary.

## 7. Minimal alpha.1 UI scope vs. what still needs browser verification

Minimum slice matching `development.md`'s alpha.1 UI row ("enter Memory Center without model setup; local search/edit and source display"):

- `sidebar.panellist` item + `main` page titled "Dreamora Memory / 记忆中心".
- Scope switcher (`workspace` current session / `global` / `project` + `repoDir`); list + substring/words search (Core `list`/`search`/`searchWords`).
- Detail panel with authorized source readback (`readAuthorizedSource`), body/tag edit with `revision` optimistic lock (`REVISION_CONFLICT` surfaces a refresh prompt), and delete with confirmation (tombstone).
- Data management buttons: JSON export download, file import preview -> explicit confirm, backup. **None of these become model tools.**

Items formerly requiring a real browser session (**all verified on 2026-12-29 in full `dsh-web-app` + headless Edge E2E; see item 7 below**):

1. **"Skip model setup" path (verified)**: unconfigured profiles do show onboarding overlays covering the sidebar — step 1 `预览版说明` uses `OnboardingModal` (`#root.inert = true`), while step 2 `开始使用` renders `settings.models.sign-in` (`SignInDialog`) through the plain `Modal` primitive **without setting `#root.inert`** yet with an `aria-modal="true"` mask that blocks real mouse clicks. The official skip path works with no `settings.section` fallback needed: click step-1 `继续` and step-2 header close button (`aria-label="关闭"`), entering no API key, making no sign-in requests, writing no model config; afterwards a real mouse click on sidebar Memory Center opens `main`.
2. **Sourcemap (verified)**: fetching the `.js.map` URL over the real socket returns **HTTP 200** with a valid sectioned/identity sourcemap JSON; bundle loads and runs with 0 exceptions.
3. Host version on this machine is now `0.4.0-rc.2` for both desktop app and global CLI (earlier notes mistook `0.3.0-rc.4`, the dependency version of `@deepseek-ai/dsh-subagent-codex` in the `desktop` profile, for a host stamp): browser acceptance ran strictly under a **temporary isolated `DSH_HOME`**, never modifying the user's real `web`/`desktop` profile (later re-run via the global `0.4.0-rc.2` anchor with all 19 functional checks passing).

## Implementation findings addendum (2026-12-29: code implemented and verified by composition-root `web` smoke)

The minimal Memory Center researched above is now implemented (`src/http-api.ts` + `src/client/` + `tsdown.client.config.mjs`). These findings come from real builds, unit/VM/SSR tests, and scenario `web` (20/20 checks passing) of the isolated DSH `0.4.0-rc.1` smoke suite, and correct a few early assumptions:

1. **Three tsdown 0.23.13 client-build gotchas (resolved and verified)**:
   - Top-level `external` is deprecated and throws `TypeError: 'external' is deprecated. Cannot be used with deps.neverBundle.` if combined with `deps.neverBundle`. Configure only `deps: { neverBundle: [/^react($|\/)/] }`.
   - In a `"type": "module"` package, `format: ['cjs']` + `fixedExtension: false` still emits `dist/client.cjs`. What works is `platform: 'neutral'` + `inputOptions: { platform: 'browser' }` + `outExtensions: () => ({ js: '.js' })`, emitting `dist/client.js`.
   - A tiny Rollup plugin in `renderChunk(code, chunk)` wrapping entries where `chunk.isEntry && chunk.name === 'client'` in `window.__ModuleLoader__.load({ id: "@dreamora/dsh-plugin", factory: (require) => { var module = { exports: {} }; var exports = module.exports; ... return module.exports; } })` is accepted by official `ClientModuleRegistry` (observed external requires: only `react` and `react/jsx-runtime`).
2. **`main` slot register options**: `ctx.slots.register({ name: 'main', key: 'dreamora', inject: () => ({}) }, Component)` — `main` register options take **no `label`** but require `inject`. Sidebar `sidebar.panellist` uses `{ name: 'sidebar.panellist', id: 'dreamora', order: 15, label: '记忆中心' }` (string label allowed) with an inline SVG icon component.
3. **Slot type package locations**: `Context.slots` (`SlotRegistry`, including `slots.inject(key, () => effect)` returning a disposer) is declared in `@deepseek-ai/dsh-client-ui-renderer/client` (NOT `ui-slots`), so `dsh-client-ui-renderer` is a devDependency alongside `dsh-client-ui-layout` (`main`/`MainPanelId`) and `dsh-client-ui-sidebar` (`sidebar.panellist`). Client code is type-checked separately by `tsconfig.client.json` (`jsx: react-jsx`, `moduleResolution: Bundler`, `noEmit: true`), while host `tsconfig.json` excludes `src/client`.
4. **Testing the client bundle in a Node `vm`**: `sandbox` for `vm.runInNewContext` must explicitly pass `{ window, URL, Response, Blob, setTimeout, clearTimeout }` — fresh Node VM contexts lack `URL`, causing `new URL(...)` to throw inside `createApiClient` and surface as `HTTP_ERROR`. Components are SSR-tested without a DOM via `react-dom/server` `renderToStaticMarkup` (including XSS escaping assertions).
5. **Core `searchInput` bounds HTTP `list`**: Core caps `limit` at **100** (default 20) and `query` at 1000 chars. HTTP `list` now allows `limit` 1..100 (default 50), caps `query` at 1000, and maps `store.search`'s thrown Core `MemoryError` to its real error code instead of `INTERNAL_ERROR`.
6. **Testing official `HostConnectionService` and `ClientModuleRegistry` without a WebServer (verified in composition root)**:
   - Late mount of connection service: after the plugin fiber is ACTIVE, run `ctx.plugin(connMod, {})` (**pass raw `{}`**, not `connMod.Config({})`, which pre-wraps volatile config and fails schema re-validation with `cannot contain functions`). Our plugin's `ctx.inject(['connection'])` registers all 10 routes on the real service; official `createSharedFetchHandler('/api')` with `browserPeer` / viewer `createPeer` verifies 200/403/404 in memory; disposing the plugin fiber turns all 10 routes into 404.
   - `ClientModuleRegistry` (default-exported class, loaded via `ctx.plugin(ClientModuleRegistry)`) automatically resolves `dsh.client` and `exports['./client']` (`clientPath` resolved to `dist/client.js`). Entry `url` in `graph()` is **document-relative** `'plugins/??<pkg>/client.js&rev=<hash>'` (no leading slash, double-`??` combo query); requesting `http://<host>/${url}` via `fetchBundle` returns **200** `text/javascript` combo script; in the full `dsh-web-app` real-socket run, HTTP GET of the matching `.js.map` URL also returned **200** (valid sectioned sourcemap JSON); `POST` returns **405**.
7. **Real-browser verification closed (`scripts/smoke-dsh-web-browser.mjs` / `pnpm run smoke:web-browser`, 19/19 checks passing)**: real socket forwarding from full `dsh-web-app`'s listening port to `/api` and `/plugins` (plus `.map`) with owner auth, WebSocket `/api/remote.mux` handshake 101, two-step skip into Memory Center when no model is configured (`["继续", "aria:关闭"]`), and real human-mouse React click flows for CRUD, Chinese search, verbatim source readout, optimistic-lock conflict banner, real JSON/Markdown Blob downloads to disk, file-input import preview + confirm, and two-step delete all passed in isolated headless Edge. This run also caught and fixed a real UI field-name bug: import preview and confirm banner previously read `preview.insert`/`preview.skip` and `res.result.skipped`/`conflicts` (array rendered as `[object Object]`); they now use Core's real `wouldInsert`/`unchanged` and `inserted`/`unchanged`/`conflicts.length`, with unit-test mocks fixed to match. Details: [`dsh-adapter.md`](dsh-adapter.md) section 7.
