/**
 * Dreamora 记忆中心毛玻璃视觉主题（CSS 字符串通过组件内 `<style>` 注入）。
 *
 * 作用域隔离：所有规则以 `.dm-root` 开头，不污染宿主页面其他面板；
 * 不访问 document/window，可在 `vm.runInNewContext` 沙箱与 SSR `renderToStaticMarkup` 中安全执行。
 */

export const DREAMORA_CSS = `
.dm-root {
  --dm-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
}
.dm-root[data-theme="dark"] {
  --bg-base: #15171c; --bg-layer-1: #1f2128; --bg-layer-2: #282b34; --bg-layer-3: #323642;
  --label-1: #f0f2f6; --label-2: #a3aab7; --label-3: #727986;
  --line-1: rgba(255,255,255,0.07); --line-2: rgba(255,255,255,0.12); --hover: rgba(255,255,255,0.055);
  --brand: #5b84ff; --brand-hover: #4a75f5; --brand-soft: rgba(91,132,255,0.15); --brand-ring: rgba(91,132,255,0.30);
  --green: #38c986; --green-soft: rgba(56,201,134,0.14); --amber: #e8ad4c; --amber-soft: rgba(232,173,76,0.14);
  --red: #ef6a5c; --red-soft: rgba(239,106,92,0.13); --purple: #b77cff; --switch-off: #464b59;
  --glass-bg: rgba(30, 33, 42, 0.56); --glass-pop: rgba(30, 33, 43, 0.82); --glass-top: rgba(21, 23, 28, 0.68);
  --glass-stroke: rgba(255,255,255,0.10); --glass-border: rgba(255,255,255,0.075);
  --glass-shadow: inset 0 1px 0 var(--glass-stroke), 0 14px 36px -14px rgba(0,0,0,0.42);
  --dock-shadow: 0 18px 44px rgba(0,0,0,0.50), 0 0 0 1px rgba(255,255,255,0.10);
  --pill-active-bg: rgba(50, 54, 66, 0.92);
  --amb-1: rgba(91,132,255,0.21); --amb-2: rgba(52,208,214,0.13); --amb-3: rgba(186,112,255,0.15);
  color-scheme: dark;
}
.dm-root[data-theme="light"] {
  --bg-base: #f5f7fc; --bg-layer-1: #ffffff; --bg-layer-2: #eef1f7; --bg-layer-3: #e3e8f2;
  --label-1: #1b2230; --label-2: #5a6376; --label-3: #8a93a6;
  --line-1: rgba(20,30,55,0.065); --line-2: rgba(20,30,55,0.12); --hover: rgba(20,30,55,0.045);
  --brand: #2f62f6; --brand-hover: #2453df; --brand-soft: rgba(47,98,246,0.10); --brand-ring: rgba(47,98,246,0.20);
  --green: #15a365; --green-soft: rgba(21,163,101,0.11); --amber: #c28212; --amber-soft: rgba(194,130,18,0.12);
  --red: #dc4c3f; --red-soft: rgba(220,76,63,0.10); --purple: #9350e8; --switch-off: #d3d8e3;
  --glass-bg: rgba(255,255,255,0.62); --glass-pop: rgba(255,255,255,0.88); --glass-top: rgba(245,247,252,0.72);
  --glass-stroke: rgba(255,255,255,0.88); --glass-border: rgba(20,30,55,0.065);
  --glass-shadow: inset 0 1px 0 var(--glass-stroke), 0 14px 34px -16px rgba(30,48,90,0.16);
  --dock-shadow: 0 18px 40px rgba(25,40,80,0.18), 0 0 0 1px rgba(20,30,55,0.06);
  --pill-active-bg: rgba(255,255,255,0.96);
  --amb-1: rgba(91,132,255,0.18); --amb-2: rgba(52,208,214,0.14); --amb-3: rgba(186,112,255,0.13);
  color-scheme: light;
}
.dm-root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg-base); color: var(--label-1); font-family: var(--dm-font); font-size: 13px; line-height: 1.5; -webkit-font-smoothing: antialiased; overflow: hidden; }
.dm-root *, .dm-root *::before, .dm-root *::after { box-sizing: border-box; }
.dm-root button, .dm-root input, .dm-root select, .dm-root textarea { font-family: inherit; font-size: inherit; color: inherit; }
.dm-root button { cursor: pointer; }
.dm-root button:disabled { cursor: not-allowed; opacity: 0.55; }
.dm-root svg { display: inline-block; vertical-align: middle; flex-shrink: 0; }
.dm-root .mono { font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace; font-size: 12px; }
.dm-root .dm-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }

.dm-root .dm-body-wrap { position: relative; flex: 1; min-height: 0; overflow: hidden; }
.dm-root .dm-ambient { position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 0; }
.dm-root .dm-ambient .blob { position: absolute; border-radius: 50%; filter: blur(30px); }
.dm-root .blob-1 { width: 620px; height: 620px; top: -200px; left: -120px; background: radial-gradient(circle, var(--amb-1) 0%, transparent 70%); }
.dm-root .blob-2 { width: 540px; height: 540px; top: -60px; right: -80px; background: radial-gradient(circle, var(--amb-2) 0%, transparent 70%); }
.dm-root .blob-3 { width: 700px; height: 700px; top: 260px; left: 32%; background: radial-gradient(circle, var(--amb-3) 0%, transparent 70%); }
.dm-root .dm-scroll { position: relative; z-index: 1; height: 100%; overflow-y: auto; overflow-x: hidden; }
.dm-root .dm-scroll::-webkit-scrollbar { width: 8px; }
.dm-root .dm-scroll::-webkit-scrollbar-thumb { background: var(--bg-layer-3); border-radius: 4px; }
.dm-root .dm-tab-pane { height: 100%; overflow-y: auto; overflow-x: hidden; position: relative; z-index: 1; }
.dm-root .dm-tab-pane::-webkit-scrollbar { width: 8px; }
.dm-root .dm-tab-pane::-webkit-scrollbar-thumb { background: var(--bg-layer-3); border-radius: 4px; }

.dm-root .glass { background: var(--glass-bg); backdrop-filter: blur(22px) saturate(165%); -webkit-backdrop-filter: blur(22px) saturate(165%); border: 1px solid var(--glass-border); box-shadow: var(--glass-shadow); }
.dm-root .glass-pop { background: var(--glass-pop); backdrop-filter: blur(28px) saturate(185%); -webkit-backdrop-filter: blur(28px) saturate(185%); border: 1px solid var(--glass-border); box-shadow: var(--dock-shadow); }
.dm-root .dm-no-blur .glass, .dm-root .dm-no-blur .glass-pop, .dm-root .dm-no-blur .panel-top { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: var(--bg-layer-1) !important; }

@keyframes dmPageEnter { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
.dm-root .page-anim { animation: dmPageEnter 0.28s cubic-bezier(0.22,1,0.36,1); }

.dm-root .panel-top { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 10px 32px; background: var(--glass-top); backdrop-filter: blur(24px) saturate(180%); -webkit-backdrop-filter: blur(24px) saturate(180%); border-bottom: 1px solid var(--line-1); z-index: 30; position: relative; }
.dm-root .seg-track { position: relative; display: inline-flex; gap: 0; padding: 3px; border-radius: 11px; background: color-mix(in srgb, var(--bg-layer-2) 80%, transparent); border: 1px solid var(--line-1); }
.dm-root .seg-glider { position: absolute; top: 3px; left: 0; height: calc(100% - 6px); border-radius: 8px; background: var(--pill-active-bg); box-shadow: 0 2px 10px rgba(0,0,0,0.15), inset 0 1px 0 rgba(255,255,255,0.08); transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1), width 0.3s cubic-bezier(0.22, 1, 0.36, 1); pointer-events: none; z-index: 1; will-change: transform, width; }
.dm-root .seg-btn { position: relative; z-index: 2; border: none; background: transparent; color: var(--label-2); padding: 5px 14px; border-radius: 8px; font-size: 12.5px; font-weight: 550; transition: color 0.22s ease; white-space: nowrap; }
.dm-root .seg-btn:hover { color: var(--label-1); }
.dm-root .seg-btn.active { color: var(--brand); }

.dm-root .search-bar { position: relative; width: 270px; max-width: 100%; }
.dm-root .search-bar svg.search-ico { position: absolute; left: 11px; top: 50%; transform: translateY(-50%); color: var(--label-3); }
.dm-root .search-bar input { width: 100%; height: 34px; padding: 0 32px 0 33px; border-radius: 10px; background: color-mix(in srgb, var(--bg-layer-1) 78%, transparent); border: 1px solid var(--line-2); outline: none; font-size: 12px; transition: border-color 0.2s, box-shadow 0.2s; }
.dm-root .search-bar input:focus { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-ring); }
.dm-root .kbd-hint { position: absolute; right: 9px; top: 50%; transform: translateY(-50%); font-size: 10.5px; color: var(--label-3); border: 1px solid var(--line-2); padding: 0 5px; border-radius: 5px; pointer-events: none; }
.dm-root .search-clear { position: absolute; right: 7px; top: 50%; transform: translateY(-50%); border: none; background: var(--bg-layer-3); color: var(--label-2); width: 20px; height: 20px; border-radius: 50%; font-size: 12px; line-height: 1; }

.dm-root .page-wrap { padding: 24px 32px 110px; max-width: 1200px; margin: 0 auto; }
.dm-root .page-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 20px; flex-wrap: wrap; }
.dm-root .page-title { margin: 0; font-size: 21px; font-weight: 680; letter-spacing: -0.02em; display: flex; align-items: center; gap: 10px; }
.dm-root .page-sub { margin: 4px 0 0; font-size: 12.5px; color: var(--label-2); }

.dm-root .settings-layout { display: grid; grid-template-columns: 168px minmax(0, 1fr); gap: 22px; align-items: start; }
.dm-root .anchor-nav { position: sticky; top: 14px; display: flex; flex-direction: column; gap: 2px; padding: 7px; border-radius: 15px; }
.dm-root .anchor-item { display: flex; align-items: center; justify-content: space-between; width: 100%; text-align: left; border: none; background: transparent; padding: 8px 11px; border-radius: 10px; font-size: 12.5px; color: var(--label-2); transition: background 0.18s, color 0.18s; }
.dm-root .anchor-item:hover { background: var(--hover); color: var(--label-1); }
.dm-root .anchor-item.active { background: var(--brand-soft); color: var(--brand); font-weight: 600; }
.dm-root .anchor-item .cnt { font-size: 10.5px; padding: 0 6px; border-radius: 99px; background: var(--brand-soft); color: var(--brand); }

.dm-root .sections-col { min-width: 0; display: flex; flex-direction: column; gap: 20px; }
.dm-root .sec-anchor { scroll-margin-top: 66px; }
.dm-root .group-card { border-radius: 17px; overflow: hidden; }
.dm-root .group-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 14px 20px 12px; }
.dm-root .group-title { font-size: 13.5px; font-weight: 640; }

.dm-root .set-row { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 12px 20px; border-top: 1px solid var(--line-1); transition: background 0.2s; position: relative; }
.dm-root .set-row:hover { background: color-mix(in srgb, var(--bg-layer-2) 30%, transparent); }
.dm-root .set-row.unsaved { background: color-mix(in srgb, var(--brand-soft) 42%, transparent); }
.dm-root .row-info { min-width: 0; flex: 1; }
.dm-root .row-label { font-size: 13px; font-weight: 520; color: var(--label-1); display: flex; align-items: center; gap: 6px; }
.dm-root .row-err { font-size: 11.5px; color: var(--red); margin-top: 4px; display: none; }
.dm-root .row-err.show { display: block; }
.dm-root .row-control { flex-shrink: 0; display: flex; align-items: center; gap: 8px; max-width: 72%; justify-content: flex-end; flex-wrap: wrap; }
.dm-root .row-state { font-size: 11px; display: inline-flex; align-items: center; min-width: 0; }
.dm-root .row-state .ok-flash { color: var(--green); font-weight: 600; animation: dmFadeIn 0.25s ease; }
.dm-root .row-state .typing-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--amber); display: inline-block; }
@keyframes dmFadeIn { from { opacity: 0; } to { opacity: 1; } }

.dm-root .tip-icon { width: 14px; height: 14px; border-radius: 50%; border: 1px solid var(--line-2); color: var(--label-3); font-size: 9.5px; display: inline-flex; align-items: center; justify-content: center; cursor: help; font-style: normal; position: relative; flex-shrink: 0; transition: all 0.16s; vertical-align: middle; }
.dm-root .tip-icon:hover { border-color: var(--brand); color: var(--brand); z-index: 95; }
.dm-root .tip-icon .tip-bubble { display: none; position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%); width: 250px; padding: 9px 11px; border-radius: 11px; font-size: 11.5px; line-height: 1.5; font-style: normal; font-weight: 400; background: var(--glass-pop); backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px); color: var(--label-1); box-shadow: 0 10px 28px rgba(0,0,0,0.24); border: 1px solid var(--glass-border); z-index: 90; pointer-events: none; text-align: left; }
.dm-root .tip-icon:hover .tip-bubble, .dm-root .tip-icon:focus .tip-bubble { display: block; animation: dmFadeIn 0.16s ease; }

.dm-root input.dm-switch { appearance: none; -webkit-appearance: none; position: relative; width: 38px; height: 22px; border-radius: 999px; border: none; margin: 0; padding: 0; flex-shrink: 0; background: var(--switch-off); cursor: pointer; transition: background-color 0.22s ease, box-shadow 0.25s ease; vertical-align: middle; }
.dm-root input.dm-switch::after { content: ''; position: absolute; top: 2.5px; left: 2.5px; width: 17px; height: 17px; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.28); transition: transform 0.3s cubic-bezier(0.34, 1.56, 0.64, 1), width 0.15s ease; }
.dm-root input.dm-switch:active::after { width: 20px; }
.dm-root input.dm-switch:checked { background-color: var(--brand); box-shadow: 0 0 14px -2px var(--brand-ring); }
.dm-root input.dm-switch:checked::after { transform: translateX(15.5px); }
.dm-root input.dm-switch:checked:active::after { transform: translateX(12.5px); }
.dm-root input.dm-switch.dm-switch-lg { width: 44px; height: 25px; }
.dm-root input.dm-switch.dm-switch-lg::after { width: 20px; height: 20px; }
.dm-root input.dm-switch.dm-switch-lg:checked::after { transform: translateX(19px); }
.dm-root input.dm-switch:focus-visible { outline: 3px solid var(--brand-ring); outline-offset: 3px; }

.dm-root .core-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.dm-root .core-card { border-radius: 17px; padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; transition: border-color 0.25s, box-shadow 0.25s; }
.dm-root .core-card.enabled-glow { border-color: color-mix(in srgb, var(--brand) 26%, transparent); }
.dm-root .core-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.dm-root .core-title { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 640; }
.dm-root .core-icon { width: 32px; height: 32px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; background: var(--brand-soft); color: var(--brand); }
.dm-root .core-icon.recall { background: var(--green-soft); color: var(--green); }
.dm-root .core-desc { font-size: 12.5px; color: var(--label-2); margin: 0; }
.dm-root .core-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }

.dm-root .status-chip { font-size: 11px; font-weight: 550; padding: 3px 9px; border-radius: 99px; display: inline-flex; align-items: center; gap: 5px; transition: background-color 0.25s, color 0.25s; }
.dm-root .status-chip.green { background: var(--green-soft); color: var(--green); }
.dm-root .status-chip.amber { background: var(--amber-soft); color: var(--amber); }
.dm-root .status-chip.blue { background: var(--brand-soft); color: var(--brand); }
.dm-root .status-chip.gray { background: color-mix(in srgb, var(--bg-layer-3) 70%, transparent); color: var(--label-2); }
.dm-root .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; display: inline-block; }

.dm-root .inp { height: 33px; padding: 0 11px; border-radius: 9px; background: color-mix(in srgb, var(--bg-base) 78%, transparent); border: 1px solid var(--line-2); color: var(--label-1); font-size: 12.5px; outline: none; transition: border-color 0.16s, box-shadow 0.16s; width: 240px; max-width: 100%; }
.dm-root .inp:hover { border-color: color-mix(in srgb, var(--line-2) 180%, transparent); }
.dm-root .inp:focus { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-ring); }
.dm-root .inp::placeholder { color: var(--label-3); }
.dm-root .inp.err { border-color: var(--red); }
.dm-root .inp-num { width: 104px; text-align: right; font-variant-numeric: tabular-nums; }
.dm-root select.inp { padding-right: 26px; }

.dm-root .btn { height: 32px; padding: 0 12px; border-radius: 9px; border: 1px solid var(--line-2); background: color-mix(in srgb, var(--bg-layer-1) 75%, transparent); color: var(--label-1); font-size: 12px; font-weight: 500; display: inline-flex; align-items: center; justify-content: center; gap: 6px; transition: background 0.16s, border-color 0.16s, transform 0.12s; white-space: nowrap; }
.dm-root .btn:hover { background: var(--hover); }
.dm-root .btn:active { transform: scale(0.95); }
.dm-root .btn-primary { background: var(--brand); border-color: transparent; color: #fff; font-weight: 550; box-shadow: 0 4px 14px -4px var(--brand-ring); }
.dm-root .btn-primary:hover { background: var(--brand-hover); border-color: transparent; }
.dm-root .btn-ghost { border-color: transparent; background: transparent; color: var(--label-2); }
.dm-root .btn-ghost:hover { background: var(--hover); color: var(--label-1); }
.dm-root .btn-sm { height: 27px; padding: 0 10px; font-size: 11.5px; border-radius: 7px; }

.dm-root .subgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 0 16px 16px; }
.dm-root .subcard { border-radius: 14px; background: color-mix(in srgb, var(--bg-base) 52%, transparent); border: 1px solid var(--line-1); display: flex; flex-direction: column; }
.dm-root .subcard-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 15px; border-bottom: 1px solid var(--line-1); }
.dm-root .subcard-title { font-size: 13px; font-weight: 620; display: flex; align-items: center; gap: 7px; }
.dm-root .subcard-body { padding: 13px 15px; display: flex; flex-direction: column; gap: 12px; flex: 1; }
.dm-root .mini-field { display: flex; flex-direction: column; }
.dm-root .mini-field label { display: flex; justify-content: space-between; align-items: center; font-size: 12px; font-weight: 530; margin-bottom: 6px; }
.dm-root .mini-field label span.opt { font-weight: 400; font-size: 11px; color: var(--label-3); }
.dm-root .input-row { display: flex; gap: 7px; align-items: center; min-width: 0; }
.dm-root .input-row .inp { flex: 1; min-width: 0; width: 100%; }
.dm-root .input-row > .btn { flex-shrink: 0; }
.dm-root .probe-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: auto; padding-top: 4px; }
.dm-root .result-pill { font-size: 11.5px; font-weight: 520; padding: 4px 10px; border-radius: 99px; display: inline-flex; align-items: center; gap: 5px; background: var(--green-soft); color: var(--green); animation: dmFadeIn 0.25s ease; }
.dm-root .result-pill.err { background: var(--red-soft); color: var(--red); }
.dm-root .result-pill.loading { background: color-mix(in srgb, var(--bg-layer-3) 70%, transparent); color: var(--label-2); }

.dm-root .secret-saved-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 11px; border-radius: 10px; background: var(--green-soft); font-size: 12px; animation: dmFadeIn 0.2s ease; flex-wrap: wrap; }
.dm-root .secret-wrap { position: relative; flex: 1; display: flex; align-items: center; min-width: 0; }
.dm-root .secret-wrap .inp { width: 100%; padding-right: 34px; }
.dm-root .eye-btn { position: absolute; right: 5px; top: 50%; transform: translateY(-50%); border: none; background: transparent; color: var(--label-3); padding: 4px; border-radius: 5px; display: flex; font-size: 12px; }
.dm-root .eye-btn:hover { background: var(--hover); color: var(--label-1); }

.dm-root .chip-box { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; min-width: 280px; max-width: 100%; padding: 5px 9px; border-radius: 10px; background: color-mix(in srgb, var(--bg-base) 78%, transparent); border: 1px solid var(--line-2); transition: border-color 0.16s, box-shadow 0.16s; }
.dm-root .chip-box:focus-within { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-ring); }
.dm-root .chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 6px; background: var(--brand-soft); color: var(--brand); font-size: 12px; font-weight: 500; animation: dmChipIn 0.22s cubic-bezier(0.22,1,0.36,1); }
@keyframes dmChipIn { from { opacity: 0; transform: scale(0.85); } to { opacity: 1; transform: scale(1); } }
.dm-root .chip.neutral { background: var(--bg-layer-2); color: var(--label-1); }
.dm-root .chip-x { border: none; background: transparent; padding: 0 1px; color: inherit; opacity: 0.7; font-size: 13px; line-height: 1; }
.dm-root .chip-x:hover { opacity: 1; }
.dm-root .chip-input { border: none; outline: none; background: transparent; font-size: 12px; padding: 3px 2px; flex: 1; min-width: 90px; color: var(--label-1); }

.dm-root .acc-head { width: 100%; border: none; background: transparent; text-align: left; padding: 14px 20px; display: flex; align-items: center; justify-content: space-between; font-weight: 640; font-size: 13.5px; color: var(--label-1); transition: background 0.16s; }
.dm-root .acc-head:hover { background: var(--hover); }
.dm-root .chev { transition: transform 0.32s cubic-bezier(0.22,1,0.36,1); color: var(--label-3); }
.dm-root .chev.open { transform: rotate(180deg); }
.dm-root .acc-collapse { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1); }
.dm-root .acc-collapse.open { grid-template-rows: 1fr; border-top: 1px solid var(--line-1); }
.dm-root .acc-inner { overflow: hidden; min-height: 0; }
.dm-root .acc-collapse.fine-box.open { border-top: none; }

.dm-root .fine-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px; }
.dm-root .fine-card { border-radius: 16px; padding: 17px 19px; display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.dm-root .fine-card-head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 640; gap: 8px; }
.dm-root .funnel-track { display: flex; height: 10px; border-radius: 99px; overflow: hidden; background: var(--bg-layer-3); }
.dm-root .funnel-seg { height: 100%; transition: width 0.4s cubic-bezier(0.22,1,0.36,1); }
.dm-root .funnel-legend { display: grid; grid-template-columns: 1fr 1fr; gap: 7px 14px; }
.dm-root .funnel-item { display: flex; align-items: center; justify-content: space-between; font-size: 11.5px; gap: 6px; }
.dm-root .funnel-item .lbl { display: inline-flex; align-items: center; gap: 6px; color: var(--label-2); overflow: hidden; white-space: nowrap; }
.dm-root .funnel-dot { width: 7px; height: 7px; border-radius: 2px; flex-shrink: 0; display: inline-block; }
.dm-root .funnel-item strong { font-weight: 600; font-variant-numeric: tabular-nums; }
.dm-root .meter-item { display: flex; flex-direction: column; gap: 5px; }
.dm-root .meter-top { display: flex; justify-content: space-between; font-size: 12px; }
.dm-root .meter-top span:first-child { color: var(--label-2); }
.dm-root .meter-top strong { font-variant-numeric: tabular-nums; }
.dm-root .fine-sec-title { font-size: 11px; font-weight: 620; color: var(--label-3); letter-spacing: 0.03em; margin-top: 2px; }
.dm-root .chip-list { display: flex; flex-wrap: wrap; gap: 6px; }
.dm-root .code-chip { font-size: 11px; padding: 3px 8px; border-radius: 6px; background: color-mix(in srgb, var(--bg-layer-3) 75%, transparent); font-family: ui-monospace, Consolas, monospace; color: var(--label-1); word-break: break-all; }
.dm-root .feed-list { max-height: 230px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
.dm-root .feed-list::-webkit-scrollbar { width: 6px; }
.dm-root .feed-list::-webkit-scrollbar-thumb { background: var(--bg-layer-3); border-radius: 4px; }
@keyframes dmFeedIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
.dm-root .feed-item { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-radius: 9px; background: color-mix(in srgb, var(--bg-base) 62%, transparent); font-size: 12px; animation: dmFeedIn 0.25s ease; flex-wrap: wrap; }
.dm-root .feed-time { color: var(--label-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.dm-root .feed-tag { font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 5px; background: var(--brand-soft); color: var(--brand); }
.dm-root .feed-tag.warn { background: var(--amber-soft); color: var(--amber); }
.dm-root .feed-tag.ok { background: var(--green-soft); color: var(--green); }
.dm-root .toggle-inline { display: flex; align-items: center; gap: 8px; padding: 5px 10px 5px 12px; border-radius: 99px; background: color-mix(in srgb, var(--bg-base) 50%, transparent); border: 1px solid var(--line-1); }
.dm-root .toggle-inline span.lbl { font-size: 12px; font-weight: 520; color: var(--label-2); user-select: none; cursor: pointer; }

.dm-root .chain-grid { display: grid; grid-template-columns: 1.05fr 1fr 1.1fr; gap: 14px; margin-bottom: 14px; }
.dm-root .pipe-steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 5px; }
.dm-root .pipe-step { text-align: center; font-size: 11px; padding: 5px 2px; border-radius: 8px; white-space: nowrap; background: color-mix(in srgb, var(--bg-base) 65%, transparent); color: var(--label-3); border: 1px solid transparent; transition: all 0.3s ease; }
.dm-root .pipe-step.active { background: var(--brand-soft); color: var(--brand); border-color: color-mix(in srgb, var(--brand) 35%, transparent); font-weight: 600; box-shadow: 0 0 14px -6px var(--brand-ring); }
.dm-root .pipe-step.done { color: var(--green); background: var(--green-soft); }
.dm-root .hist-box { position: relative; height: 92px; border-bottom: 1px solid var(--line-2); margin-top: 14px; }
.dm-root .hist-bars { position: absolute; inset: 0; display: flex; align-items: flex-end; gap: 4px; }
.dm-root .hist-bar { flex: 1; border-radius: 4px 4px 0 0; background: linear-gradient(180deg, var(--brand), color-mix(in srgb, var(--brand) 55%, transparent)); transition: height 0.35s cubic-bezier(0.22,1,0.36,1); min-height: 3px; }
.dm-root .hist-bar.warm { background: linear-gradient(180deg, var(--amber), color-mix(in srgb, var(--amber) 50%, transparent)); }
.dm-root .hist-bar.over { background: var(--red); box-shadow: 0 0 10px -2px var(--red); }
.dm-root .hist-bar.empty { background: var(--bg-layer-3); opacity: 0.5; }
.dm-root .hist-limit { position: absolute; left: 0; right: 0; border-top: 1.5px dashed var(--red); pointer-events: none; z-index: 2; }
.dm-root .hist-limit-lbl { position: absolute; right: 0; top: -14px; font-size: 10px; color: var(--red); font-weight: 600; }
.dm-root .tool-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; }
.dm-root .tool-mini { border-radius: 12px; padding: 11px 12px; background: color-mix(in srgb, var(--bg-base) 55%, transparent); border: 1px solid var(--line-1); text-align: left; transition: border-color 0.2s, background 0.2s; }
.dm-root .tool-mini:hover { border-color: var(--brand); }
.dm-root .tool-name { font-size: 11.5px; font-weight: 620; font-family: ui-monospace, Consolas, monospace; color: var(--label-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dm-root .tool-num { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; margin: 4px 0 2px; }
.dm-root .tool-sub { font-size: 10.5px; color: var(--label-3); }
.dm-root .tool-log-row { display: grid; grid-template-columns: 68px 140px 96px 1fr; gap: 10px; align-items: center; padding: 7px 10px; border-radius: 8px; font-size: 12px; background: color-mix(in srgb, var(--bg-base) 58%, transparent); animation: dmFeedIn 0.25s ease; }
.dm-root .tool-log-row .tl-time { color: var(--label-3); font-size: 11px; }
.dm-root .tag-cloud { display: flex; flex-wrap: wrap; gap: 8px; }
.dm-root .tag-cloud-chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid color-mix(in srgb, var(--brand) 18%, transparent); background: var(--brand-soft); color: var(--label-1); border-radius: 99px; padding: 5px 12px; font-size: 12px; transition: transform 0.14s, border-color 0.2s, background 0.2s; }
.dm-root .tag-cloud-chip:hover { border-color: var(--brand); background: color-mix(in srgb, var(--brand) 20%, transparent); }
.dm-root .tag-cloud-chip:active { transform: scale(0.95); }
.dm-root .tag-cloud-chip b { color: var(--brand); font-size: 11px; font-variant-numeric: tabular-nums; }
.dm-root .burn-bars { display: flex; align-items: flex-end; gap: 5px; height: 64px; padding-top: 6px; }
.dm-root .burn-bar { flex: 1; border-radius: 4px 4px 2px 2px; background: linear-gradient(180deg, var(--purple), color-mix(in srgb, var(--purple) 40%, transparent)); transition: height 0.4s ease; min-height: 3px; opacity: 0.88; }
.dm-root .acc-pad { padding: 16px 20px 18px; }
.dm-root .num-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px 14px; }
.dm-root .num-cell label { display: block; font-size: 11.5px; color: var(--label-2); margin-bottom: 6px; }
.dm-root .num-cell .inp { width: 100%; }
.dm-root textarea.inp { height: auto; min-height: 64px; padding: 8px 11px; resize: vertical; line-height: 1.5; }

.dm-root .ov-hero { border-radius: 20px; padding: 24px 26px; position: relative; overflow: hidden; margin-bottom: 18px; }
.dm-root .ov-hero-glow { position: absolute; right: -40px; top: -60px; width: 320px; height: 220px; background: radial-gradient(ellipse, var(--green-soft) 0%, transparent 70%); pointer-events: none; }
.dm-root .ov-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; position: relative; }
.dm-root .ov-state-title { display: flex; align-items: center; gap: 14px; }
.dm-root .pulse-orb { width: 42px; height: 42px; border-radius: 50%; background: var(--green-soft); display: flex; align-items: center; justify-content: center; position: relative; }
.dm-root .pulse-orb::before { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--green); opacity: 0.28; animation: dmPulseRing 2.4s cubic-bezier(0.22,1,0.36,1) infinite; }
.dm-root .pulse-orb .inner { width: 14px; height: 14px; border-radius: 50%; background: var(--green); box-shadow: 0 0 12px var(--green); position: relative; z-index: 1; }
.dm-root .pulse-orb.amber { background: var(--amber-soft); }
.dm-root .pulse-orb.amber::before { background: var(--amber); }
.dm-root .pulse-orb.amber .inner { background: var(--amber); box-shadow: 0 0 12px var(--amber); }
@keyframes dmPulseRing { 0% { transform: scale(1); opacity: 0.32; } 70% { transform: scale(1.9); opacity: 0; } 100% { transform: scale(1.9); opacity: 0; } }
.dm-root .ov-big-status { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; }
.dm-root .ov-big-sub { font-size: 12.5px; color: var(--label-2); margin-top: 3px; }

.dm-root .kpi-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 18px; }
.dm-root .kpi-card { border-radius: 16px; padding: 16px 18px 12px; display: flex; flex-direction: column; gap: 4px; position: relative; overflow: hidden; }
.dm-root .kpi-label { font-size: 12px; color: var(--label-2); display: flex; align-items: center; justify-content: space-between; }
.dm-root .kpi-val { font-size: 28px; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.dm-root .kpi-foot { font-size: 11px; color: var(--label-3); }
.dm-root .spark { width: 100%; height: 32px; margin-top: 4px; overflow: visible; }
.dm-root .spark path.line { fill: none; stroke: var(--brand); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }

.dm-root .ov-cols { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; margin-bottom: 18px; }
.dm-root .stat-card { border-radius: 16px; padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
.dm-root .stat-card-head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 640; }
.dm-root .stat-row { display: flex; align-items: center; justify-content: space-between; font-size: 12px; padding: 5px 0; border-top: 1px solid var(--line-1); gap: 8px; }
.dm-root .stat-row > span:first-child { color: var(--label-2); }
.dm-root .stat-row strong { font-weight: 600; font-variant-numeric: tabular-nums; }
.dm-root .bar-track { height: 6px; border-radius: 99px; background: color-mix(in srgb, var(--bg-layer-3) 80%, transparent); overflow: hidden; }
.dm-root .bar-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--brand), #7aa2ff); transition: width 0.4s cubic-bezier(0.22,1,0.36,1); }

.dm-root .storage-bar { border-radius: 16px; padding: 14px 18px; display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.dm-root .storage-item { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--label-2); flex-wrap: wrap; }

.dm-root .status-dock { position: sticky; bottom: 20px; height: 0; z-index: 90; display: block; pointer-events: none; }
.dm-root .status-pill { position: absolute; bottom: 20px; right: 32px; display: flex; align-items: center; gap: 10px; padding: 9px 14px; border-radius: 999px; font-size: 12.5px; font-weight: 550; opacity: 0; transform: translateY(16px) scale(0.96); pointer-events: none; transition: opacity 0.24s ease, transform 0.3s cubic-bezier(0.22,1,0.36,1); max-width: calc(100% - 40px); white-space: nowrap; }
.dm-root .status-pill.show { opacity: 1; transform: none; pointer-events: auto; }
.dm-root .status-pill.ok { border-color: color-mix(in srgb, var(--green) 32%, transparent); color: var(--green); }
.dm-root .status-pill.err { border-color: color-mix(in srgb, var(--red) 35%, transparent); color: var(--red); }
.dm-root .status-pill.manual { border-radius: 16px; padding: 8px 9px 8px 16px; color: var(--label-1); gap: 12px; }
.dm-root .spinner { width: 13px; height: 13px; border-radius: 50%; border: 2px solid var(--brand-ring); border-top-color: var(--brand); animation: dmSpin 0.7s linear infinite; display: inline-block; flex-shrink: 0; }
@keyframes dmSpin { to { transform: rotate(360deg); } }

.dm-root .modal-backdrop { position: fixed; inset: 0; z-index: 500; background: rgba(10,12,18,0.32); backdrop-filter: blur(8px) saturate(120%); -webkit-backdrop-filter: blur(8px) saturate(120%); display: flex; align-items: center; justify-content: center; padding: 20px; animation: dmFadeIn 0.2s ease; }
.dm-root .modal-card { width: 420px; max-width: 100%; border-radius: 20px; padding: 24px; animation: dmModalIn 0.28s cubic-bezier(0.22,1,0.36,1); }
@keyframes dmModalIn { from { opacity: 0; transform: translateY(14px) scale(0.95); } to { opacity: 1; transform: none; } }
.dm-root .modal-title { font-size: 16px; font-weight: 680; margin: 0 0 10px; }
.dm-root .modal-text { font-size: 13px; color: var(--label-2); line-height: 1.65; margin: 0 0 20px; }
.dm-root .hidden-by-search { display: none !important; }

@media (prefers-reduced-motion: reduce) {
  .dm-root *, .dm-root *::before, .dm-root *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
}
@media (max-width: 1180px) {
  .dm-root .kpi-grid { grid-template-columns: repeat(2, 1fr); }
  .dm-root .ov-cols, .dm-root .chain-grid { grid-template-columns: 1fr; }
  .dm-root .tool-grid { grid-template-columns: repeat(3, 1fr); }
}
@media (max-width: 960px) {
  .dm-root .core-grid, .dm-root .subgrid, .dm-root .fine-grid { grid-template-columns: 1fr; }
  .dm-root .num-grid { grid-template-columns: repeat(2, 1fr); }
}
@media (max-width: 820px) {
  .dm-root .panel-top { padding: 9px 14px; flex-wrap: wrap; }
  .dm-root .page-wrap { padding: 16px 14px 120px; }
  .dm-root .settings-layout { display: block; }
  .dm-root .anchor-nav { position: static; flex-direction: row; overflow-x: auto; margin-bottom: 14px; padding: 5px; }
  .dm-root .anchor-item { white-space: nowrap; width: auto; }
  .dm-root .set-row { flex-wrap: wrap; gap: 10px; padding: 12px 15px; }
  .dm-root .row-control { max-width: 100%; width: 100%; justify-content: flex-start; }
  .dm-root .chip-box { min-width: 0; width: 100%; }
  .dm-root .tool-grid { grid-template-columns: repeat(2, 1fr); }
  .dm-root .tool-log-row { grid-template-columns: 62px 1fr; }
  .dm-root .status-pill { right: 14px; left: 14px; justify-content: center; flex-wrap: wrap; white-space: normal; }
}
`

/** 读取宿主背景亮度判断深浅色（仅在浏览器内调用，SSR/沙箱安全返回 dark）。 */
export function detectHostTheme(): 'dark' | 'light' {
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof window.getComputedStyle !== 'function') return 'dark'
  try {
    const bg = window.getComputedStyle(document.documentElement).getPropertyValue('--dsw-alias-bg-base').trim()
    const m = bg.match(/^#([0-9a-f]{6})$/i)
    if (m !== null) {
      const hex = m[1]!
      const r = parseInt(hex.slice(0, 2), 16) / 255
      const g = parseInt(hex.slice(2, 4), 16) / 255
      const b = parseInt(hex.slice(4, 6), 16) / 255
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
      return lum > 0.5 ? 'light' : 'dark'
    }
    if (bg.startsWith('rgb')) {
      const parts = bg.match(/\d+(\.\d+)?/g)?.map(Number) ?? []
      if (parts.length >= 3) {
        const lum = (0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!) / 255
        return lum > 0.5 ? 'light' : 'dark'
      }
    }
    if (window.matchMedia !== undefined) {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
    }
  } catch {
    // 忽略读取异常，回落 dark
  }
  return 'dark'
}

export function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(text).then(() => true, () => fallbackCopy(text))
  }
  return Promise.resolve(fallbackCopy(text))
}

function fallbackCopy(text: string): boolean {
  try {
    if (typeof document === 'undefined') return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
