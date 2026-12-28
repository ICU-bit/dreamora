import { defineConfig } from 'tsdown'

/**
 * Bundle the private workspace dependency @dreamora/core into a single self-contained
 * dist/index.js so packed tarballs / external DSH profiles never resolve `workspace:*`.
 * All @deepseek-ai/* packages stay external so they are provided by the DSH host
 * (PluginPackages / peerDependencies) and share single module instances with the host.
 * Declarations come from `tsc --emitDeclarationOnly` (clean: false, dts: false), so `dist/`
 * only holds .d.ts plus the single bundled index.js.
 */
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node26',
  outDir: 'dist',
  fixedExtension: false,
  clean: false,
  dts: false,
  sourcemap: true,
  treeshake: true,
  deps: {
    neverBundle: [/^@deepseek-ai\//],
    alwaysBundle: ['@dreamora/core'],
    onlyImport: [/^@deepseek-ai\//],
  },
})
