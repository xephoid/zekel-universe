// The phone audit (docs/audits/): the game specs that play a table, run at
// 390 x 844 with touch instead of the desktop size, plus the audit spec that
// takes the same measurements of all seven games. Not part of `test:e2e`:
// run it by name against the server being audited, e.g.
//   BASE_URL=https://zekel.games AUDIT_DIR=<folder> \
//     pnpm exec playwright test -c e2e/phone-audit.config.ts
// Only specs a guest can run are listed: nothing here needs the test outbox,
// so it works on a deployed site. Each test starts an ordinary guest table.

import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  testMatch: [
    'phone-audit.play.ts',
    'fractured-fist-phone.spec.ts',
    'adventurer-olympics-phone.spec.ts',
    'sweetlands-phone.spec.ts',
    'phone-table-fixes.spec.ts',
  ],
  outputDir: 'results-phone-audit',
  reporter: [['list'], ['json', { outputFile: process.env.AUDIT_REPORT ?? 'results-phone-audit.json' }]],
  use: {
    ...base.use,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    // An audit is not a visitor: keep it out of the site's analytics.
    launchOptions: { args: ['--host-resolver-rules=MAP us.i.posthog.com 127.0.0.1'] },
  },
});
