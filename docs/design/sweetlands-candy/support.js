// Draws the .dc.html boards in this folder in a plain browser.
//
// The boards are written for a design canvas, whose own runtime is not ours to
// publish. This file is a small replacement written for this project (Apache
// 2.0, like the rest of the repository). It handles only what these boards use:
//
//   {{ a.b }}                      a value from renderVals(), in text or an attribute
//   <sc-if value="{{ a }}">        draws its content when the value is true
//   <sc-for list="{{ a }}" as="x"> draws its content once per item
//   onClick="{{ a }}"              calls the function
//   <helmet>                       content for the page's <head>
//   class Component extends DCLogic, with props, state and setState()
//
// Anything else it does not know (such as dc-import) stops with a message on
// the page, so a board never looks finished when part of it is missing.
(() => {
  'use strict';

  const HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;
  const ONE_HOLE = /^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/;
  const PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
  const handlers = new WeakMap();

  // Put the rest of the page inside a <template>, which the browser reads but
  // does not run or show, so the raw board never flashes up. (The console may
  // still list missing files named "{{ p.img }}" and the like: the browser
  // looks ahead for pictures before this runs. The board is not affected.)
  document.write('<template id="dc-page">');

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
    }
    setState(change) {
      const next = typeof change === 'function' ? change(this.state, this.props) : change;
      this.state = Object.assign({}, this.state, next);
      this.redraw();
    }
    redraw() {}
    renderVals() {
      return {};
    }
  }

  function lookUp(path, scope) {
    if (!PATH.test(path)) throw new Error(`support.js cannot read {{ ${path} }}`);
    return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), scope);
  }

  // A lone {{ a }} keeps its type (a list, a function); mixed text is a string.
  function valueOf(text, scope) {
    const one = ONE_HOLE.exec(text);
    if (one) return lookUp(one[1], scope);
    return text.replace(HOLE, (_, path) => asText(lookUp(path, scope)));
  }

  function asText(value) {
    return value == null || typeof value === 'boolean' ? '' : String(value);
  }

  function drawChildren(template, scope, parent) {
    for (const node of template.childNodes) draw(node, scope, parent);
  }

  function draw(node, scope, parent) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(asText(valueOf(node.data, scope)));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.localName;
    if (tag === 'helmet') return;
    if (tag === 'sc-if') {
      if (valueOf(node.getAttribute('value') || '', scope)) drawChildren(node, scope, parent);
      return;
    }
    if (tag === 'sc-for') {
      const list = valueOf(node.getAttribute('list') || '', scope) || [];
      const name = node.getAttribute('as') || 'item';
      for (const item of list) drawChildren(node, Object.assign({}, scope, { [name]: item }), parent);
      return;
    }
    if (tag.includes('-')) throw new Error(`support.js does not know <${tag}>`);

    const element = document.createElementNS(node.namespaceURI, tag);
    for (const { name, value: text } of node.attributes) {
      const value = valueOf(text, scope);
      if (/^on/i.test(name)) {
        if (name.toLowerCase() !== 'onclick') throw new Error(`support.js does not know ${name}`);
        if (typeof value === 'function') handlers.set(element, value);
      } else if (value == null || (typeof value === 'boolean' && !name.startsWith('aria-'))) {
        if (value === true) element.setAttribute(name, '');
      } else {
        element.setAttribute(name, String(value));
      }
    }
    drawChildren(node, scope, element);
    parent.append(element);
  }

  // Change the page to match the new drawing but keep the elements that are
  // still there, so the board can slide and a focused button stays focused.
  function match(current, wanted) {
    const before = [...current.childNodes];
    const after = [...wanted.childNodes];
    after.forEach((next, i) => {
      const now = before[i];
      if (!now) {
        current.append(next);
      } else if (now.nodeName !== next.nodeName) {
        now.replaceWith(next);
      } else if (next.nodeType === Node.TEXT_NODE) {
        if (now.data !== next.data) now.data = next.data;
      } else {
        for (const { name } of [...now.attributes]) if (!next.hasAttribute(name)) now.removeAttribute(name);
        for (const { name, value } of next.attributes) {
          if (now.getAttribute(name) !== value) now.setAttribute(name, value);
        }
        if (handlers.has(next)) handlers.set(now, handlers.get(next));
        else handlers.delete(now);
        match(now, next);
      }
    });
    before.slice(after.length).forEach((node) => node.remove());
  }

  function start() {
    const page = document.getElementById('dc-page').content;
    const template = page.querySelector('x-dc');
    const script = page.querySelector('script[data-dc-script]');
    if (!template || !script) throw new Error('support.js found no board on this page');

    for (const helmet of template.querySelectorAll('helmet')) document.head.append(...helmet.childNodes);

    const props = {};
    for (const [name, spec] of Object.entries(JSON.parse(script.dataset.props || '{}'))) {
      if (!name.startsWith('$') && spec && 'default' in spec) props[name] = spec.default;
    }
    const Component = new Function('DCLogic', `${script.textContent}\nreturn Component;`)(DCLogic);
    const board = new Component(props);

    const root = document.createElement('div');
    root.addEventListener('click', (event) => {
      for (let el = event.target; el && el !== root; el = el.parentNode) {
        if (handlers.has(el)) return void handlers.get(el)(event);
      }
    });

    const redraw = () => {
      const drawing = document.createElement('div');
      drawChildren(template, board.renderVals(), drawing);
      match(root, drawing);
    };
    board.redraw = () => {
      try {
        redraw();
      } catch (error) {
        fail(error);
      }
    };
    redraw();
    document.body.append(root);
  }

  function fail(error) {
    const message = document.createElement('pre');
    message.setAttribute('role', 'alert');
    message.textContent = `This board could not be drawn.\n${error.message}`;
    document.body.prepend(message);
    console.error(error);
  }

  document.addEventListener('DOMContentLoaded', () => {
    try {
      start();
    } catch (error) {
      fail(error);
    }
  });
})();
