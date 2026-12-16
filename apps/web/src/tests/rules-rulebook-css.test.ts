// @vitest-environment jsdom
// Neither Guts nor Gears' table screen and its rulebook share the class names
// `ngr-scroll` and `ngr-token`, and every stylesheet is loaded on every page.
// On the rules page the table's rules must not cut the map and the charts
// short, or move the icons inside the pieces.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../..');
const GLUE = path.join(WEB, 'node_modules/@zekel/neither-guts-nor-gears/dist/glue');
const APP = path.join(WEB, 'src/app.css');
const RULEBOOK = path.join(GLUE, 'rulebook/rulebook.css');
const TABLE = path.join(GLUE, 'table/screens/round.css');

function load(files: string[]) {
  for (const file of files) {
    const style = document.createElement('style');
    style.textContent = readFileSync(file, 'utf8');
    document.head.append(style);
  }
}
const styleOf = (selector: string) => getComputedStyle(document.querySelector(selector)!);

describe("the rulebook beside the table's stylesheet", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <div class="rules-book"><div class="ngr-scroll"></div><span class="ngr-token"></span></div>
      <div id="table"><div class="ngr-scroll"></div></div>`;
  });
  afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = ''; });

  // The build decides the order of the stylesheets, so it must hold in any.
  for (const [name, files] of [
    ['table last', [APP, RULEBOOK, TABLE]],
    ['table first', [TABLE, RULEBOOK, APP]],
  ] as const) {
    it(`draws whole, with centred icons (${name})`, () => {
      load([...files]);
      expect(styleOf('.rules-book .ngr-scroll').maxHeight).toBe('none');
      expect(styleOf('.rules-book .ngr-token').padding).toMatch(/^0(px)?$/);
      // The table's own list keeps its limit.
      expect(styleOf('#table .ngr-scroll').maxHeight).toBe('420px');
    });
  }
});
