import { defineConfig } from 'wxt';

// See decision/0007-stack-wxt-typescript-vitest.md
export default defineConfig({
  srcDir: '.',
  manifest: {
    name: 'vi-binding-ext',
    description: 'Vim modal editing for every text input on the web.',
    version: '1.0.0',
    permissions: ['storage', 'clipboardWrite'],
    host_permissions: ['<all_urls>'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: 'vi-binding-ext',
      default_icon: {
        16: 'icon/16.png',
        32: 'icon/32.png',
        48: 'icon/48.png',
      },
    },
    commands: {
      'open-scratch': {
        suggested_key: {
          default: 'Alt+Shift+E',
          mac: 'Command+Shift+E',
        },
        description: 'Open the Vim scratch editor on this page',
      },
    },
  },
  outDir: '.output',
  modules: [],
});
