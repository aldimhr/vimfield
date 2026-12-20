import { installPageHelper } from '../src/main-world/page-helper.js';

// Runs in the page's MAIN world (ADR-0005): only React edit plumbing today.
export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installPageHelper();
  },
});
