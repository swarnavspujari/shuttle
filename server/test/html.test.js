// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { html, raw, escapeHtml, SafeHtml } from '../src/html.js';

test('escapes & < > " \' in every interpolation', () => {
  const v = `<img src=x onerror="alert('1')">&`;
  assert.equal(html`<p title="${v}">${v}</p>`.value,
    '<p title="&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;">&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;</p>');
});

test('nested html and raw() are not escaped again; arrays join; null/undefined/false render nothing', () => {
  const inner = html`<b>${'<i>'}</b>`;
  assert.ok(inner instanceof SafeHtml);
  assert.equal(html`${inner}${raw('<br>')}${['a', html`<em>b</em>`]}${null}${undefined}${false}${0}`.value,
    '<b>&lt;i&gt;</b><br>a<em>b</em>0');
});

test('escapeHtml stringifies non-strings', () => {
  assert.equal(escapeHtml(5), '5');
  assert.equal(escapeHtml({ toString: () => '<x>' }), '&lt;x&gt;');
});

test('an object that pretends to be SafeHtml is escaped', () => {
  const fake = { value: '<script>' };
  assert.equal(html`${fake}`.value, '[object Object]');
});
