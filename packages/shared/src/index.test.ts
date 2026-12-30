import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTransfer,
  collectImageMarkers,
  extractPlainText,
  findImageMarkersInText,
  latexToUnicode,
  preflightArticle,
  renderBlocksHtml,
  replaceImageMarkers,
  type TipTapDoc,
} from './index.ts';

test('latexToUnicode handles common inline notation', () => {
  assert.equal(latexToUnicode('x^2 + y^2 = z^2').text, 'x² + y² = z²');
  assert.equal(latexToUnicode('\\alpha \\le \\beta').text, 'α ≤ β');
  assert.equal(latexToUnicode('O(n \\log n)').text, 'O(n log n)');
  assert.equal(latexToUnicode('x_i').text, 'xᵢ');
  assert.equal(latexToUnicode('\\frac{a+b}{c}').text, '(a+b)/(c)');
  const sum = latexToUnicode('\\sum_{i=1}^{n} i^2');
  assert.equal(sum.converted, true);
  assert.match(sum.text, /∑/);
  const complex = latexToUnicode('\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}');
  assert.equal(complex.converted, false);
});

test('buildTransfer maps rich text, code, lists and formulas', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'A heading' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Hello ' },
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' and ' },
          { type: 'text', text: 'link', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] },
        ],
      },
      { type: 'codeBlock', attrs: { language: 'python' }, content: [{ type: 'text', text: 'print("hi")\n' }] },
      { type: 'mathBlock', attrs: { latex: 'E = mc^2' } },
      { type: 'imageBlock', attrs: { assetId: 'img-1', alt: 'A chart', caption: 'The chart' } },
      { type: 'horizontalRule' },
    ],
  };
  const transfer = buildTransfer(doc);
  assert.deepEqual(
    transfer.blocks.map((b) => b.type),
    ['heading', 'paragraph', 'list', 'code', 'mathBlock', 'image', 'divider'],
  );
  assert.equal(transfer.stats.images, 1);
  assert.equal(transfer.stats.formulas, 1);
  assert.equal(transfer.stats.codeBlocks, 1);

  const html = renderBlocksHtml(transfer.blocks, {
    imageSrc: (id) => `/img/${id}`,
    mathImage: (latex) => ({ src: `/math/${encodeURIComponent(latex)}.png`, width: 120, height: 40 }),
  });
  assert.match(html, /<h2>A heading<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<a href="https:\/\/example.com">link<\/a>/);
  assert.match(html, /<pre><code class="language-python">print\(&quot;hi&quot;\)/);
  assert.match(html, /<img src="\/img\/img-1" alt="A chart">/);
  assert.match(html, /<figcaption>The chart<\/figcaption>/);
  assert.match(html, /<img src="\/math\/E%20%3D%20mc%5E2.png" alt="E = mc\^2"/);

  const placeholderHtml = renderBlocksHtml(transfer.blocks, {
    imageSrc: (id) => `/img/${id}`,
    mathImage: (latex) => ({ src: `/math/${encodeURIComponent(latex)}.png`, width: 120, height: 40 }),
    mediaPlaceholder: (kind, index) => `${kind.toUpperCase()}TOKEN${index}`,
  });
  assert.match(placeholderHtml, /<p>FORMULATOKEN4<\/p>/);
  assert.match(placeholderHtml, /<p>IMAGETOKEN5<\/p>/);
  assert.doesNotMatch(placeholderHtml, /<img /);
  assert.doesNotMatch(placeholderHtml, /figcaption/);

  const mediumHtml = renderBlocksHtml(transfer.blocks, {
    imageSrc: (id) => `/img/${id}`,
    mathImage: (latex) => ({ src: `/math/${encodeURIComponent(latex)}.png`, width: 120, height: 40 }),
    mediumClasses: true,
    mediaPlaceholder: (kind, index) => `${kind.toUpperCase()}TOKEN${index}`,
  });
  assert.match(mediumHtml, /<h2 class="graf graf--h2">A heading<\/h2>/);
  assert.match(mediumHtml, /<p class="graf graf--p">FORMULATOKEN4<\/p>/);
  assert.match(mediumHtml, /<p class="graf graf--p">IMAGETOKEN5<\/p>/);
  assert.match(mediumHtml, /<pre class="graf graf--pre" data-code-block-mode="1" spellcheck="false" data-code-block-lang="python"><code class="markup--code markup--pre-code">/);
  assert.match(mediumHtml, /<ul class="postList graf graf--ul"><li class="graf graf--li">/);
});

test('preflight reports missing title, alt text and approximate inline math', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Let ' },
          { type: 'mathInline', attrs: { latex: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' } },
          { type: 'text', text: ' be the total.' },
        ],
      },
      { type: 'imageBlock', attrs: { assetId: 'a1', alt: '', caption: 'Figure' } },
    ],
  };
  const result = preflightArticle({ title: '', subtitle: '', tags: [], content: doc });
  assert.equal(result.ready, false);
  const codes = result.issues.map((issue) => issue.code);
  assert.ok(codes.includes('title-missing'));
  assert.ok(codes.includes('image-alt'));
  assert.ok(codes.includes('inline-math-approx'));
});

test('image markers are found in paragraphs, trimmed, and ignore code blocks', () => {
  const markers = findImageMarkersInText('before ({[  a red fox in snow  ]}) mid ({[second]}) after ({[   ]})');
  assert.deepEqual(
    markers.map((marker) => ({ description: marker.description, raw: marker.raw })),
    [
      { description: 'a red fox in snow', raw: '({[  a red fox in snow  ]})' },
      { description: 'second', raw: '({[second]})' },
    ],
  );

  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Before ({[ a lighthouse at dusk ]}) and ' },
          { type: 'text', text: '({[ another scene ]})', marks: [{ type: 'italic' }] },
        ],
      },
      { type: 'codeBlock', content: [{ type: 'text', text: '({[ not an image ]})' }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '({[ heading marker ]})' }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'No markers here.' }] },
    ],
  };
  const collected = collectImageMarkers(doc);
  assert.deepEqual(
    collected.map((marker) => ({
      paragraphIndex: marker.paragraphIndex,
      markerIndex: marker.markerIndex,
      description: marker.description,
    })),
    [
      { paragraphIndex: 0, markerIndex: 0, description: 'a lighthouse at dusk' },
      { paragraphIndex: 0, markerIndex: 1, description: 'another scene' },
    ],
  );
});

test('replaceImageMarkers splits paragraphs, keeps inline marks and leaves failed markers', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Intro ' },
          { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' before ({[ first scene ]}) between ({[ second scene ]}) tail' },
        ],
      },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Keep me' }] },
    ],
  };
  const replaced = replaceImageMarkers(doc, [
    { paragraphIndex: 0, markerIndex: 0, assetId: 'asset-1', alt: 'first scene' },
    { paragraphIndex: 0, markerIndex: 1, assetId: 'asset-2', alt: 'second scene', caption: 'A caption' },
  ]);
  assert.deepEqual(
    (replaced.content ?? []).map((node) => node.type),
    ['paragraph', 'imageBlock', 'paragraph', 'imageBlock', 'paragraph', 'heading'],
  );
  const firstParagraph = replaced.content![0]!;
  assert.equal(extractPlainText({ type: 'doc', content: [firstParagraph] }), 'Intro bold before');
  assert.deepEqual(firstParagraph.content?.map((node) => node.text), ['Intro ', 'bold', ' before']);
  assert.deepEqual(firstParagraph.content?.[1]?.marks, [{ type: 'bold' }]);

  const firstImage = replaced.content![1]!;
  assert.deepEqual(firstImage.attrs, { assetId: 'asset-1', alt: 'first scene', caption: '' });
  const middle = replaced.content![2]!;
  assert.equal(extractPlainText({ type: 'doc', content: [middle] }), 'between');
  const secondImage = replaced.content![3]!;
  assert.deepEqual(secondImage.attrs, { assetId: 'asset-2', alt: 'second scene', caption: 'A caption' });
  const last = replaced.content![4]!;
  assert.equal(extractPlainText({ type: 'doc', content: [last] }), 'tail');

  // A failed second marker stays in the text after the first image is placed.
  const partial = replaceImageMarkers(doc, [
    { paragraphIndex: 0, markerIndex: 0, assetId: 'asset-1', alt: 'first scene' },
  ]);
  assert.deepEqual(
    (partial.content ?? []).map((node) => node.type),
    ['paragraph', 'imageBlock', 'paragraph', 'heading'],
  );
  assert.equal(
    extractPlainText({ type: 'doc', content: [partial.content![2]!] }),
    'between ({[ second scene ]}) tail',
  );
});

test('replaceImageMarkers turns a marker-only paragraph into just the image', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '  ({[ only image ]})  ' }] }],
  };
  const replaced = replaceImageMarkers(doc, [
    { paragraphIndex: 0, markerIndex: 0, assetId: 'asset-9', alt: 'only image' },
  ]);
  assert.equal(replaced.content?.length, 1);
  assert.equal(replaced.content?.[0]?.type, 'imageBlock');
  assert.equal(replaced.content?.[0]?.attrs?.assetId, 'asset-9');
});

test('plain text and word counts ignore markup', () => {
  const doc: TipTapDoc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title words' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'one ' },
          { type: 'text', text: 'two', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' three' },
        ],
      },
    ],
  };
  const text = extractPlainText(doc);
  assert.match(text, /Title words/);
  assert.match(text, /one two three/);
});
