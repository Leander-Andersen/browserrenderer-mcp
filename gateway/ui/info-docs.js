// The documents block of the product info view.
// ProductDocs.render(docs, { brand, model }) -> an element, or null when there is nothing to show.
//   docs = [{ type, title, lang, url, size, source }], url = the local media url, source = the source's label
(function (root) {
  'use strict';
  root.ProductDocs = { render: function () { return null; } };
}(typeof window !== 'undefined' ? window : globalThis));
