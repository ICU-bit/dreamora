import { defineConfig } from 'tsdown'

/**
 * Browser client bundle for `dsh.client` (package.json ./client export).
 * Must stay SEPARATE from tsdown.config.mjs (host gate forbids react in node bundle).
 *
 * Output format matches official DSH client plugins (`@deepseek-ai/dsh-client-ui-slots/lib/client.js`):
 *   window.__ModuleLoader__.load({ id: "@dreamora/dsh-plugin", factory: (require) => { ... return module.exports } })
 * `react` and `react/jsx-runtime` stay external and resolve through DSH `ui-react`'s module table.
 */
export default defineConfig({
  entry: { client: 'src/client/index.ts' },
  format: ['cjs'],
  platform: 'neutral',
  inputOptions: { platform: 'browser' },
  target: 'es2022',
  outDir: 'dist',
  fixedExtension: false,
  outExtensions: () => ({ js: '.js' }),
  clean: false,
  dts: false,
  sourcemap: false,
  treeshake: true,
  deps: {
    neverBundle: [/^react($|\/)/],
  },
  plugins: [
    {
      name: 'dreamora-module-loader-wrapper',
      renderChunk(code, chunk) {
        if (!chunk.isEntry || chunk.name !== 'client') return null
        const body = code.trim()
        return {
          code: [
            'window.__ModuleLoader__.load({',
            '  id: "@dreamora/dsh-plugin",',
            '  factory: (require) => {',
            '    var module = { exports: {} };',
            '    var exports = module.exports;',
            body,
            '    return module.exports;',
            '  }',
            '});',
            '',
          ].join('\n'),
          map: null,
        }
      },
    },
  ],
})
