import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import { ImagePlaceholders } from "../src/ui/image-placeholders.ts";

// Real files are needed: paths only collapse when they exist.
const root = mkdtempSync(join(tmpdir(), "image-placeholders-"));
after(() => rmSync(root, { recursive: true, force: true }));

const folder = join(root, "My Pics");
mkdirSync(folder);
mkdirSync(join(root, "album"));
const files = {
    a: join(folder, "a b.png"),
    b: join(root, "b.jpg"),
    upper: join(root, "SHOT.PNG"),
    note: join(root, "note.txt"),
    dir: join(root, "album"),
};
for (const file of [files.a, files.b, files.upper, files.note]) writeFileSync(file, "x");

test("collapse replaces a single existing image path with a numbered placeholder", () => {
    const images = new ImagePlaceholders();
    assert.equal(images.collapse(files.a), "[Image #1]");
});

for (const ext of ["png", "jpg", "jpeg", "gif", "webp", "bmp", "PNG", "Jpeg"]) {
    test(`collapse recognizes the .${ext} extension`, () => {
        const file = join(root, `ext-${ext}.${ext}`);
        writeFileSync(file, "x");
        assert.equal(new ImagePlaceholders().collapse(file), "[Image #1]");
    });
}

test("collapse keeps an existing non-image file and a directory as written", () => {
    const images = new ImagePlaceholders();
    assert.equal(images.collapse(files.note), files.note);
    assert.equal(images.collapse(files.dir), files.dir);
});

test("collapse keeps a path that does not exist", () => {
    const missing = join(root, "missing.png");
    assert.equal(new ImagePlaceholders().collapse(missing), missing);
});

test("collapse keeps a relative path", () => {
    assert.equal(new ImagePlaceholders().collapse("b.jpg"), "b.jpg");
});

test("collapse in line form numbers each image and keeps the separators and the other files", () => {
    const images = new ImagePlaceholders();
    const actual = images.collapse(` ${files.a}\n${files.note}\n${files.b} `);
    const expected = ` [Image #1]\n${files.note}\n[Image #2] `;
    assert.equal(actual, expected);
});

test("collapse in line form accepts CRLF line breaks", () => {
    const actual = new ImagePlaceholders().collapse(`${files.a}\r\n${files.b}`);
    assert.equal(actual, "[Image #1]\r\n[Image #2]");
});

test("collapse in word form reads backslash-escaped spaces", () => {
    const escaped = files.a.replaceAll(" ", "\\ ");
    assert.equal(
        new ImagePlaceholders().collapse(`${escaped} ${files.b}`),
        "[Image #1] [Image #2]",
    );
});

test("collapse in word form reads single and double quoted paths", () => {
    const images = new ImagePlaceholders();
    const actual = images.collapse(`'${files.a}'  "${files.b}"`);
    assert.equal(actual, "[Image #1]  [Image #2]");
});

test("collapse with an unterminated quote does not treat the text as paths", () => {
    const images = new ImagePlaceholders();
    const text = `'${files.a} ${files.b}`;
    assert.equal(images.collapse(text), text);
    // No number was used up.
    assert.equal(images.collapse(files.b), "[Image #1]");
});

test("collapse reads a file:// URL with percent-encoded spaces", () => {
    const url = pathToFileURL(files.a).href;
    assert.match(url, /My%20Pics/);
    assert.equal(new ImagePlaceholders().collapse(url), "[Image #1]");
});

test("collapse reads a ~/ path relative to the home folder", () => {
    const previous = process.env.HOME;
    process.env.HOME = root;
    try {
        assert.equal(new ImagePlaceholders().collapse("~/b.jpg"), "[Image #1]");
    } finally {
        if (previous === undefined) delete process.env.HOME;
        else process.env.HOME = previous;
    }
});

test("collapse gives the same number to the same path in line and word form", () => {
    const images = new ImagePlaceholders();
    assert.equal(images.collapse(files.a), "[Image #1]");
    assert.equal(images.collapse(`${files.b}\n${files.a}`), "[Image #2]\n[Image #1]");
    assert.equal(images.collapse(files.a.replaceAll(" ", "\\ ")), "[Image #1]");
});

test("numbers continue across calls and are never reset", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.a);
    assert.equal(images.collapse(files.b), "[Image #2]");
    assert.equal(images.collapse(files.a), "[Image #1]");
});

test("collapse falls back to known paths when a word is not an existing path", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.a);
    const text = `${files.a} and ${files.b}`;
    assert.equal(images.collapse(text), `[Image #1] and ${files.b}`);
});

test("collapse with prose around a new path leaves it as written and unnumbered", () => {
    const images = new ImagePlaceholders();
    const text = `look at ${files.b}`;
    assert.equal(images.collapse(text), text);
    assert.equal(images.collapse(files.a), "[Image #1]");
});

for (const text of ["", "  \n "]) {
    test(`collapse returns ${JSON.stringify(text)} unchanged`, () => {
        assert.equal(new ImagePlaceholders().collapse(text), text);
    });
}

test("collapseKnown replaces a known path anywhere in the text", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.a);
    assert.equal(images.collapseKnown(`look at ${files.a}`), "look at [Image #1]");
});

test("collapseKnown keeps a path without a number and does not number it", () => {
    const images = new ImagePlaceholders();
    const text = `look at ${files.b}`;
    assert.equal(images.collapseKnown(text), text);
    assert.equal(images.collapse(files.a), "[Image #1]");
});

test("collapseKnown replaces a known path before sentence punctuation", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.b);
    assert.equal(images.collapseKnown(`see ${files.b}.`), "see [Image #1].");
});

const longer: Array<[string, (known: string) => string]> = [
    ["a word character before it", (known) => `x${known}`],
    ["a slash before it", (known) => `/${known}`],
    ["a word character after it", (known) => `${known}x`],
    ["a slash after it", (known) => `${known}/more`],
    ["a dot and a word character after it", (known) => `${known}.bak`],
];
for (const [name, build] of longer) {
    test(`collapseKnown keeps a known path inside a longer path with ${name}`, () => {
        const images = new ImagePlaceholders();
        images.collapse(files.b);
        const text = build(files.b);
        assert.equal(images.collapseKnown(text), text);
    });
}

test("collapseKnown prefers the longer of two known paths that share a prefix", () => {
    const short = join(root, "p.png");
    const long = join(root, "p.png copy.png");
    writeFileSync(short, "x");
    writeFileSync(long, "x");
    const images = new ImagePlaceholders();
    images.collapse(short);
    images.collapse(long);
    assert.equal(images.collapseKnown(`${long} ${short}`), "[Image #2] [Image #1]");
});

test("expand restores the paths of numbered images", () => {
    const images = new ImagePlaceholders();
    const collapsed = images.collapse(`${files.a}\n${files.b}`);
    assert.equal(images.expand(`x ${collapsed} y`), `x ${files.a}\n${files.b} y`);
});

test("expand returns the unescaped path for an escaped, quoted or file:// source", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.a.replaceAll(" ", "\\ "));
    images.collapse(`"${files.b}"`);
    images.collapse(pathToFileURL(files.upper).href);
    assert.equal(
        images.expand("[Image #1] [Image #2] [Image #3]"),
        `${files.a} ${files.b} ${files.upper}`,
    );
});

test("expand leaves a number that names no image as typed", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.a);
    assert.equal(images.expand("see [Image #9] and [Image #1]"), `see [Image #9] and ${files.a}`);
});

/** A sent message as drawn, with each image shown by its name. */
const sent = (images: ImagePlaceholders, text: string) =>
    images.paintSent(images.collapseSent(text), (label) => label);

test("collapseSent names absolute image paths anywhere in prose, existing or not", () => {
    const images = new ImagePlaceholders();
    const actual = sent(
        images,
        `see /gone/a.png, then (~/gone/b.JPeg and file:///gone/c.webp) or /gone/d.GIF.`,
    );
    assert.equal(actual, "see [Image #1], then (~/gone/b.JPeg and [Image #2]) or [Image #3].");
    assert.equal(sent(images, "/gone/e.bmp: explain"), "[Image #4]: explain");
    assert.equal(sent(images, "open ~/gone/b.jpg"), "open [Image #5]");
    assert.equal(images.label(join(homedir(), "gone/b.jpg")), "[Image #5]");
});

test("collapseSent reads quoted paths and escaped spaces", () => {
    const actual = sent(
        new ImagePlaceholders(),
        `a "/gone/a.png" b '/gone/b.jpg' c /gone/My\\ Pics/c.gif`,
    );
    assert.equal(actual, "a [Image #1] b [Image #2] c [Image #3]");
});

for (const [name, text, expected] of [
    [
        "quoted paths with spaces in prose",
        `a "/gone/My Pics/a.png" b '/gone/My Pics/b.jpg' c`,
        "a [Image #1] b [Image #2] c",
    ],
    ["a double quoted line with spaces", `"/gone/My Pics/a.png"`, "[Image #1]"],
    ["a single quoted line with spaces", `'/gone/My Pics/a.png'`, "[Image #1]"],
    ["a path touched by Chinese text", "看看/gone/a.png这个图", "看看[Image #1]这个图"],
    ["a path before Chinese punctuation", "/gone/a.png，不对", "[Image #1]，不对"],
    [
        "only the first of two paths joined by a comma",
        "/gone/b.png,/gone/c.png",
        "[Image #1],/gone/c.png",
    ],
] as const) {
    test(`collapseSent names ${name}`, () => {
        assert.equal(sent(new ImagePlaceholders(), text), expected);
    });
}

test("collapseSent takes unescaped spaces only in a line that is one existing image", () => {
    const images = new ImagePlaceholders();
    assert.equal(sent(images, `  ${files.a}  `), "[Image #1]");
    for (const text of [join(root, "No Such", "x y.png"), `look at ${files.a}`]) {
        assert.equal(sent(new ImagePlaceholders(), text), text);
    }
});

for (const [name, text] of [
    ["a relative path", "see shots/a.png and ./b.png"],
    ["a non-image path", "see /gone/a.txt and /gone/a.pngx"],
    ["a longer file name that only contains .png", "see /gone/a.png.bak"],
    ["two paths run together", "see /gone/x.png/gone/y.png"],
    ["a typed placeholder", "see [Image #9]"],
    ["a Markdown link target", "[x](/gone/a.png)"],
    ["a path alone in inline code", "open `/gone/a.png` now"],
    ["a path after a command in inline code", "run `cat /gone/a.png` now"],
] as const) {
    test(`collapseSent keeps ${name} as written`, () => {
        assert.equal(sent(new ImagePlaceholders(), text), text);
    });
}

for (const fence of ["```", "~~~"]) {
    test(`collapseSent keeps paths inside a ${fence} block and names those after it`, () => {
        const block = `${fence}sh\ncat /gone/a.png\n/gone/b.png\n${fence}`;
        const actual = sent(new ImagePlaceholders(), `${block}\n/gone/c.png`);
        assert.equal(actual, `${block}\n[Image #1]`);
    });
}

test("collapseSent joins images on adjacent lines and keeps other line breaks", () => {
    const actual = sent(
        new ImagePlaceholders(),
        "/gone/a.png\n/gone/b.png\n/gone/c.png\n\n/gone/d.png\nwhy?",
    );
    assert.equal(actual, "[Image #1] [Image #2] [Image #3]\n\n[Image #4]\nwhy?");
});

test("collapseSent shares numbers with the input box, and clear starts them over", () => {
    const images = new ImagePlaceholders();
    images.collapse(files.b);
    assert.equal(sent(images, `/gone/a.png vs ${files.b}`), "[Image #2] vs [Image #1]");
    assert.equal(images.label(files.b), "[Image #1]");
    assert.equal(images.label("/gone/never.png"), undefined);

    images.clear();

    assert.equal(images.label(files.b), undefined);
    assert.equal(images.collapse(files.a), "[Image #1]");
});

// `statSync` throws ENAMETOOLONG for such text instead of finding nothing.
test("text too long to be a path, such as a pasted command, stays ordinary text", () => {
    const command = `/goal ${"word ".repeat(1_000)}`;
    assert.equal(new ImagePlaceholders().collapse(command), command);

    const actual = sent(new ImagePlaceholders(), `${command}/gone/a.png`);
    assert.equal(actual, `${command}[Image #1]`);
});
