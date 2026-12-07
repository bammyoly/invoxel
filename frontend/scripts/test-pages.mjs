/**
 * Renders the marketing pages to HTML and checks they produce real content.
 *
 *   node scripts/test-pages.mjs
 *
 * A production build only proves the modules resolve — it says nothing about
 * whether a component throws when it renders. This runs the actual components
 * through react-dom/server, which is the closest thing to loading them in a
 * browser without one.
 */
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

import Home from '../src/pages/marketing/Home.jsx';
import Protocol from '../src/pages/marketing/Protocol.jsx';
import Docs from '../src/pages/marketing/Docs.jsx';
import Faq from '../src/pages/marketing/Faq.jsx';

let failures = 0;
const say = (s) => console.log(`\n── ${s}`);
function check(label, cond, detail = '') {
  if (cond) console.log(`   ✓ ${label}${detail ? ` — ${detail}` : ''}`);
  else { failures++; console.error(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`); }
}

function render(Page, path = '/') {
  return renderToString(
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(Page))
  );
}

/**
 * Strip tags so assertions look at what a reader sees, and decode the handful
 * of entities that survive. Without the decode, "Burner & API keys" can never
 * be matched against its own markup.
 */
const text = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ');

const PAGES = [
  {
    name: 'Home',
    Page: Home,
    path: '/',
    expect: [
      'Stablecoin invoicing on QDay Aevum',
      'Send the invoice.',
      'They don’t need',
      'On chain right now',
      'The problem',
      'One invoice, two sides',
      'How an invoice settles',
      'Built for software too',
      'Built on Aevum, not next to it',
    ],
    links: ['/app/create', '/app/pay', '/protocol', '/docs'],
  },
  {
    name: 'Protocol',
    Page: Protocol,
    path: '/protocol',
    expect: [
      'What the technology is actually solving',
      'The transfer is the easy part',
      'Why the gasless rail cannot be gamed',
      'Bounded authority for unattended software',
      'Known limits',
    ],
    links: ['/app/dashboard', '/docs'],
  },
  {
    // The docs are a book: one chapter is rendered at a time, so the assertions
    // cover the first spread plus the chapter index rather than the whole book.
    name: 'Docs',
    Page: Docs,
    path: '/docs',
    expect: [
      'Everything you need to build on INVOXEL',
      'Chapter 01 of 12',
      'Quickstart',
      'docker compose up -d postgres',
    ],
    // Every chapter is reachable from the index on the left page.
    chapters: [
      'Quickstart', 'Concepts', 'Architecture', 'Settlement rails', 'Contracts',
      'Security model', 'Backend & data', 'Burner & API keys', 'Claude MCP',
      'Telegram', 'HTTP API', 'Network',
    ],
    // Deliberately no in-page links to the Protocol or the app: both live in
    // the always-visible top navigation, and repeating them here was noise.
    links: [],
  },
  {
    name: 'FAQ',
    Page: Faq,
    path: '/faq',
    expect: [
      'Questions people actually ask',
      'Getting started',
      'Automation and security',
      'gasless rail',
    ],
    links: ['/docs', '/app/dashboard'],
  },
];

console.log('INVOXEL — marketing pages\n');

for (const { name, Page, path, expect, links, chapters } of PAGES) {
  say(`${name} (${path})`);

  let html;
  try {
    html = render(Page, path);
  } catch (e) {
    check('renders without throwing', false, e.message);
    continue;
  }

  check('renders without throwing', html.length > 1000, `${html.length} bytes`);

  // Substantive rather than a shell. The wordmark lives in the layout chrome,
  // which this renders without, so assert on the page's own output instead.
  check('has a page heading', /<h1[\s>]/.test(html));
  check('has real body copy', text(html).length > 1200, `${text(html).length} chars of text`);

  const body = text(html);
  for (const phrase of expect) {
    check(`contains “${phrase}”`, body.includes(phrase));
  }

  for (const href of links) {
    check(`links to ${href}`, html.includes(`href="${href}"`));
  }

  if (chapters) {
    for (const ch of chapters) {
      check(`book index lists “${ch}”`, body.includes(ch));
    }
  }

  // Sanity: no undriven template leftovers or undefined leaking into markup.
  check('no stray placeholders', !/undefined|\[object Object\]|NaN/.test(body));
}

say('Consistency');
{
  const rendered = PAGES.map((p) => text(render(p.Page, p.path)));
  // Every marketing page should end with a route into the app.
  // The docs lead with the book and rely on the sticky top nav for onward
  // navigation, so this excludes it rather than forcing a duplicate button.
  // Either phrasing counts — the landing page leads with "Issue an invoice"
  // because that is the action its visitor came to take.
  check(
    'every page except docs offers a path into the app',
    rendered
      .filter((_, i) => PAGES[i].name !== 'Docs')
      .every((body) => /Open the app|Open app|Issue an invoice/i.test(body))
  );
  check(
    'every page references the docs or protocol',
    rendered.every((body) => /docs|documentation|protocol/i.test(body))
  );
}

console.log(
  failures === 0 ? '\nAll page checks passed.\n' : `\n${failures} check(s) FAILED.\n`
);
if (failures) process.exitCode = 1;
