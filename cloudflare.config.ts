import { bindings, defineConfig, exports } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'twiggy-genie',
    entrypoint: './src/index.js',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      SHOP: bindings.durableObject({ worker: 'twiggy-genie', exportName: 'UserShop' }),
      SESSION_SECRET: bindings.secret(),
      SESSION_RATE: bindings.rateLimit({ namespaceId: '1101', simple: { limit: 30, period: 60 } }),
      EVAL_RATE: bindings.rateLimit({ namespaceId: '1102', simple: { limit: 100, period: 60 } }),
      AI: bindings.ai(),
      ENABLE_AI: bindings.text('false'),
    },
    exports: { UserShop: exports.durableObject({ storage: 'sqlite' }) },
  },
});
