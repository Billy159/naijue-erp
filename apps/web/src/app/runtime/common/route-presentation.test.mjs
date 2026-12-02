import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createRoutePresentationOwner, routePresentationModes } from './route-presentation.ts';
test('single shell owner keeps root/body modes invariant across route history', () => { const dom = new JSDOM('<body class="other"><main id="page"></main></body>'), page = dom.window.document.querySelector('main'), owner = createRoutePresentationOwner(page); for (const route of ['inventory', 'products', 'sales/new', 'transfer', 'settings/stores']) {
    owner.activate(route);
    const expected = dom.window.document.body.className;
    owner.activate('products');
    owner.activate(route);
    assert.equal(dom.window.document.body.className, expected);
    assert.equal(page.dataset.replicaModes, routePresentationModes(route).join(' '));
} owner.dispose(); assert.equal(dom.window.document.body.className, 'other'); assert.equal(page.dataset.replicaModes, undefined); dom.window.close(); });
