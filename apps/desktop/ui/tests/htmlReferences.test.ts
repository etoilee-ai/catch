import { expect, it } from "vitest";

import { htmlReferences } from "../src/widgets/htmlReferences";

it("names what a page refers to by place and kind, and the scripts it would run", () => {
  const references = htmlReferences(
    [
      "<link rel='Stylesheet' href='style.css'><script src='https://cdn.example/app.js'></script>",
      "<script>window.ran = true</script>",
      "<img src='shots/1.png'><img src='shots/1.png'><img src='//cdn.example/logo.png'>",
      "<img src='data:image/png;base64,AA=='><img src='file:///tmp/local.png'><img src='C:\\shots\\2.png'>",
      "<iframe src='https://example.com'></iframe><p onclick='go()'>正文</p>",
    ].join(""),
  );
  expect(references.external).toEqual({
    image: ["//cdn.example/logo.png"],
    style: [],
    script: ["https://cdn.example/app.js"],
    frame: ["https://example.com"],
  });
  expect(references.local).toEqual({
    image: ["shots/1.png", "file:///tmp/local.png", "C:\\shots\\2.png"],
    style: ["style.css"],
    script: [],
    frame: [],
  });
  expect(references.inlineScripts).toBe(1);
  expect(references.handlers).toEqual(["onclick"]);
  expect(references.blank).toBe(false);
});

it("treats a page with nothing to draw as blank, and a lone picture as content", () => {
  expect(htmlReferences("").blank).toBe(true);
  expect(htmlReferences("<!doctype html><title>t</title>").blank).toBe(true);
  expect(htmlReferences("<img src='https://invalid.example/qa272' onerror='x()'>").blank).toBe(false);
});

it("keeps potentially drawable bodies and styles in the preview", () => {
  for (const text of [
    '<body style="background:red"><div style="width:100px;height:100px;background:blue"></div>',
    '<style>body::before { content: "hello" }</style>',
    '<body bgcolor="red"></body>',
    '<body><template shadowrootmode="open"><p>Hi</p></template></body>',
    "<div></div>",
    "<button></button>",
  ])
    expect(htmlReferences(text).blank).toBe(false);
  expect(htmlReferences("<body><script>run()</script><!-- empty --></body>").blank).toBe(true);
});

it("collects responsive image URLs without splitting commas inside URLs", () => {
  const references = htmlReferences(
    [
      '<img src="shots/report.png" srcset="shots/report.png 1x, shots/report@2x.png 2x">',
      '<picture><source srcset="//cdn.example/a,b.png 400w, shots/wide.png 800w"></picture>',
      '<img srcset="data:image/png;base64,AA== 1x, shots/next.png 2x">',
      '<img srcset="shots/plain.png, shots/last.png">',
    ].join(""),
  );
  expect(references.local.image).toEqual([
    "shots/report.png",
    "shots/report@2x.png",
    "shots/wide.png",
    "shots/next.png",
    "shots/plain.png",
    "shots/last.png",
  ]);
  expect(references.external.image).toEqual(["//cdn.example/a,b.png"]);
});
