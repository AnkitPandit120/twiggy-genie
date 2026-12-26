import { bindings, defineConfig, exports } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'twiggy-genie',
    entrypoint: './src/index.js',
    compatibilityDate: '2026-12-01',
    compatibilityFlags: ['nodejs_compat'],
    env: {
      SHOP: bindings.durableObject({ name: 'UserShop' }),
      SESSION_SECRET: bindings.secret(),
    },
    exports: { UserShop: exports.durableObject({ storage: 'sqlite' }) },
  },
});
