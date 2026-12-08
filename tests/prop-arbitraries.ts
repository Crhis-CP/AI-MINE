// Generators for the property tests (tests/prop-*.test.ts): the machine writes the cases, a property says
// what must hold for all of them. A fixed seed keeps every run of one commit identical (no flaky failures);
// PROP_RUNS widens the search by hand. A failure prints the smallest counterexample fast-check could shrink to.
import fc from "fast-check";

export const RUNS = Number(process.env.PROP_RUNS ?? 500);
const SEED = 20261208;

export function holds<T>(arbitrary: fc.Arbitrary<T>, law: (value: T) => void, runs = RUNS): void {
  fc.assert(fc.property(arbitrary, law), { seed: SEED, numRuns: runs });
}

// ---- HTML as sources send it: allowed, renamed, dangerous and unknown tags, broken fragments. ----

const INLINE = ["a", "strong", "em", "b", "i", "span", "code"];
const BLOCK = [
  "p",
  "div",
  "section",
  "article",
  "h1",
  "h2",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "table",
  "tr",
  "td",
  "th",
  "figure",
  "figcaption",
  "picture",
  "video",
];
const INERT = ["script", "style", "noscript", "template", "iframe", "svg", "form", "button", "textarea", "title"];
const OTHER = ["img", "br", "hr", "math", "annotation", "custom-x"];
const VOID = new Set(["img", "br", "hr"]);

export const address = fc.constantFrom(
  "https://example.com/a.png",
  "http://example.com/p?x=1&y=2",
  "//cdn.example.com/i.jpg",
  "/rel/path",
  "rel.html",
  "#frag",
  "",
  " ",
  "https://例子.测试/图.png",
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  " javascript:alert(1)",
  "java\tscript:alert(1)",
  "&#106;avascript:alert(1)",
  "vbscript:x",
  "data:image/png;base64,AAAA",
  "data:text/html,<script>1</script>",
  "mailto:a@b.c",
  "ftp://x/y",
  "/api/img-proxy?u=https%3A%2F%2Fex.com%2Fi.png&exp=1&sig=a",
  "https://ex.com/api/img-proxy?u=javascript:alert(1)",
);

const attribute = fc.oneof(
  fc.tuple(fc.constantFrom("href", "src", "data-src", "data-original", "poster", "cite"), address),
  fc.tuple(fc.constantFrom("onclick", "onerror", "onload", "style", "srcdoc", "formaction"), fc.constantFrom("alert(1)", "x", "color:red")),
  fc.tuple(fc.constant("class"), fc.constantFrom("promo", "msr-promo", "promo-box x", "promotion", "language-ts", "a b", "x_promo_y")),
  fc.tuple(fc.constantFrom("alt", "title", "width", "colspan", "id", "target"), fc.constantFrom("说明", 'a"b', "<x>", "  ", "3", "&amp;", "图 1")),
);

const words = fc.oneof(
  fc.constantFrom(
    "Topics",
    "Latest in AI",
    "Subscribe now",
    "Related articles",
    "tags",
    "正文一句。",
    "Hello world.",
    "  ",
    "\n",
    "&lt;script&gt;",
    "<",
    "&",
    "A & B",
    "金刚石钻探",
  ),
  fc.string({ maxLength: 12 }),
);

const broken = fc.constantFrom(
  "<!-- c -->",
  "<![CDATA[<noscript>x</noscript>]]>",
  "<![CDATA[",
  "]]>",
  "<p",
  "</p>",
  "</div>",
  "<script>alert(1)",
  "</script>",
  "<img src=x onerror=alert(1)>",
  "<a href='javascript:x'>k</a>",
  "<noscript><p>n</p></noscript>",
  "<svg><script>1</script></svg>",
  "<math><annotation>\\LaTeX</annotation>x</math>",
);

function element(tag: string, attributes: [string, string][], children: string[]): string {
  const written = attributes.map(([name, value]) => ` ${name}="${value.replace(/"/g, "&quot;")}"`).join("");
  return VOID.has(tag) ? `<${tag}${written}>` : `<${tag}${written}>${children.join("")}</${tag}>`;
}

function tree(tags: string[], leaves: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return fc.letrec<{ node: string }>((tie) => ({
    node: fc.oneof(
      { depthSize: "small" },
      leaves,
      fc
        .tuple(fc.constantFrom(...tags), fc.array(attribute, { maxLength: 3 }), fc.array(tie("node"), { maxLength: 4 }))
        .map(([tag, attributes, children]) => element(tag, attributes, children)),
    ),
  })).node;
}

/** Every address on every attribute that carries one, so each scheme meets each rule often. */
const link = fc.tuple(address, words).map(([href, text]) => element("a", [["href", href]], [text]));
const carrier = fc
  .tuple(fc.constantFrom<[string, string]>(["img", "src"], ["img", "data-src"], ["video", "poster"], ["video", "src"], ["blockquote", "cite"]), address)
  .map(([[tag, name], value]) => element(tag, [[name, value]], ["x"]));
/** Every kept tag with an attribute it must lose. */
const armed = fc
  .tuple(
    fc.constantFrom("a", "img", "video", "blockquote", "code", "pre", "td", "span", "p", "li", "figure"),
    fc.constantFrom("onclick", "onerror", "onload", "style", "srcdoc", "formaction", "id", "class", "target", "data-x"),
  )
  .map(([tag, name]) =>
    element(tag, [[name, "x"], ...(tag === "img" || tag === "video" ? ([["src", "https://example.com/m"]] as [string, string][]) : [])], ["x"]),
  );

/** Anything a page may hold, in any nesting. */
export const anyHtml = fc
  .array(tree([...INLINE, ...BLOCK, ...INERT, ...OTHER], fc.oneof(words, broken, link, carrier, armed)), { maxLength: 6 })
  .map((parts) => parts.join(""));

/** Paragraphs, headings and quotes whose content is text, inline tags, links and pictures: the nesting HTML allows (no link inside a link). */
export const tidyHtml = fc
  .array(
    fc
      .tuple(
        fc.constantFrom("p", "div", "h2", "blockquote"),
        fc.array(tree(["strong", "em", "b", "i", "span", "code", "img", "br"], fc.oneof(words, link)), { minLength: 1, maxLength: 4 }),
      )
      .map(([tag, children]) => element(tag, [], children)),
    { maxLength: 5 },
  )
  .map((parts) => parts.join(""));

// ---- Addresses of articles: every spelling of one page. ----

const host = fc.constantFrom(
  "example.com",
  "WWW.Example.COM",
  "www.example.com",
  "news.example.org",
  "sub.例子.测试",
  "example.com:443",
  "example.com:80",
  "example.com:8080",
  "wwwx.example.com",
);
const segment = fc.oneof(
  fc.constantFrom("a", "A", "news", "2026", "%E9%87%91", "index.html", "a;b", "a=b"),
  fc.string({ minLength: 1, maxLength: 6 }).map(encodeURIComponent),
);
const parameter = fc.constantFrom("id", "page", "utm_source", "UTM_Medium", "from", "ref", "source", "spm", "fbclid", "a", "b", "q", "scene", "From");
const value = fc.oneof(fc.constantFrom("1", "", "x y", "a&b", "中文", "%20", "+"), fc.string({ maxLength: 5 }));

export const articleUrl = fc
  .record({
    scheme: fc.constantFrom("http", "https", "HTTP", "Https"),
    host,
    path: fc.array(segment, { maxLength: 4 }),
    slash: fc.boolean(),
    query: fc.uniqueArray(fc.tuple(parameter, value), { maxLength: 5, selector: ([name]) => name.toLowerCase() }),
    fragment: fc.constantFrom("", "#", "#top", "#a=b"),
  })
  .map(
    ({ scheme, host, path, slash, query, fragment }) =>
      `${scheme}://${host}/${path.join("/")}${slash ? "/" : ""}${query.length ? `?${query.map(([name, text]) => `${encodeURIComponent(name)}=${encodeURIComponent(text)}`).join("&")}` : ""}${fragment}`,
  );

export const ipv4 = fc.tuple(
  fc.integer({ min: 0, max: 255 }),
  fc.integer({ min: 0, max: 255 }),
  fc.integer({ min: 0, max: 255 }),
  fc.integer({ min: 0, max: 255 }),
);
