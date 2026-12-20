import { startContent } from '../src/content/main.js';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    startContent();
  },
});
