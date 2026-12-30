import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { catalogLectures, type Catalog } from './catalog.js';
import { build, DATA_DIR, defaultPaths } from './pipeline.js';

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

describe('build (real data/)', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'dist-'));
  const result = build({ ...defaultPaths(), distDir: out });

  it('the checked-in classes.txt and chapters are valid', () => {
    assert.deepEqual(result.errors, []);
  });

  it('writes the versioned layout', () => {
    for (const f of [
      'v1/index.json',
      'v1/catalog.json',
      'v1/chapters/index.json',
      'v1/chapters/chapter_01.json',
      'v1/alignments/index.json',
      'v1/outlines/index.json',
      'v1/study/index.json',
      'v1/study/index-advanced.json',
      'v1/schema/catalog.schema.json',
    ]) {
      assert.ok(existsSync(path.join(out, f)), f);
    }
    // Transcripts are not published, and the study-beta export is gone.
    for (const f of ['v1/transcripts', 'study-beta']) assert.ok(!existsSync(path.join(out, f)), f);
    const top = readJson(path.join(out, 'v1/index.json')) as { items: { id: string; path: string }[] };
    assert.deepEqual(
      top.items.map((i) => i.id),
      ['catalog', 'chapters', 'alignments', 'chapter-alignments', 'outlines', 'study'],
    );
    assert.equal(result.studyFiles?.advanced, (readJson(path.join(out, 'v1/study/index-advanced.json')) as { series: { chapters: unknown[] }[] }).series.reduce((n, s) => n + s.chapters.length, 0));
    for (const f of ['v1/alignments/index.json', 'v1/alignments/chapters/index.json', 'v1/outlines/index.json']) {
      const index = readJson(path.join(out, f)) as { items: { path: string }[] };
      // Paths are URL paths: the file has the decoded name.
      for (const item of index.items) {
        assert.ok(existsSync(path.join(out, 'v1', ...item.path.split('/').map(decodeURIComponent))), item.path);
      }
    }
  });

  it('keeps the ids lessons2 clients persist (lecture id = filename, section id = ":N")', () => {
    const catalog = readJson(path.join(out, 'v1/catalog.json')) as Catalog;
    assert.deepEqual(
      catalog.series.map((s) => [s.id, s.title, s.hidden ? 'hidden' : s.extra ? 'extra' : 'listed']),
      [
        ['0', 'Rabbi Benyamin Walters', 'listed'],
        ['37', 'Rabbi Markel Series (Advanced)', 'listed'],
        ['102', 'Rabbi Benyamin Walters Other Classes - Edited', 'listed'],
        // Recordings the series above have a newer or edited copy of: last for apps that predate the flags.
        ['75', 'Rabbi Benyamin Walters New Class (2020)', 'hidden'],
        ['73', 'Rabbi Benyamin Walters Other Classes', 'extra'],
        ['127', 'Rabbi Benyamin Walters (original recordings of chapters 1, 2 and 10)', 'hidden'],
      ],
    );
    // The three Walters recordings are one series, a class of the whole book:
    // one heading per chapter, in order, with the ids they always had.
    const walters = catalog.series[0]!.items.flatMap((p) => (p.type === 'section' ? p.items : [])).filter((i) => i.type === 'section');
    const chapters = walters.filter((s) => /^Chapter \d+$/.test(s.title));
    assert.deepEqual(chapters.map((s) => s.title), Array.from({ length: 54 }, (_, i) => `Chapter ${i + 1}`));
    assert.deepEqual([chapters[0]!.id, chapters[9]!.id, chapters[10]!.id, chapters[53]!.id], ['91', '101', '5', '126']);
    const lectures = [...catalogLectures(catalog.series)];
    // Lectures whose file was renamed on the CDN keep their old id via an `@ id` line.
    const renamed = new Map([["84 - The Rebbe's Shaar Hayichud.mp3", '84 - The Rebbes Shaar Hayichud.mp3']]);
    // Markel lectures point at their back-channel-edited sibling and keep the original's id.
    const unedited = (f: string) => f.replace(/ \(edited\)\.mp3$/, '.mp3');
    // The edited 2020 and 5784 copies keep the originals' filenames in their own folder, so their id is folder/filename.
    const expectedId = (l: (typeof lectures)[number]) =>
      /^Walters (2020|5784) Edited/.test(l.folder) ? `${l.folder}/${l.filename}` : (renamed.get(l.filename) ?? unedited(l.filename));
    assert.ok(lectures.every((l) => l.id === expectedId(l)));
    assert.ok(lectures.some((l) => l.id === '84 - The Rebbes Shaar Hayichud.mp3'));
    const edited063 = lectures.find((l) => l.id === '063 Ch5 part4.mp3')!;
    assert.equal(edited063.filename, '063 Ch5 part4 (edited).mp3');
    const first2020 = lectures.find((l) => l.id === 'Shaar HaYichud 001.m4a')!;
    assert.equal(first2020.folder, 'Walters Shaar HaYichud Recordings 2020');
    const firstEdited = lectures.find((l) => l.id === 'Walters 2020 Edited/Shaar HaYichud/Ch 01/Shaar HaYichud 001.m4a')!;
    assert.equal(firstEdited.filename, 'Shaar HaYichud 001.m4a');
    assert.equal(lectures.filter((l) => l.id === '003 Tape016-Side2-Ch10.mp3').length, 1);
  });
});

describe('build (invalid input)', () => {
  it('writes nothing when classes.txt has errors', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'data-'));
    cpSync(path.join(DATA_DIR, 'schema'), path.join(dir, 'schema'), { recursive: true });
    cpSync(path.join(DATA_DIR, 'chapters'), path.join(dir, 'chapters'), { recursive: true });
    writeFileSync(path.join(dir, 'classes.txt'), '# S:1\na.mp3\n');
    const paths = defaultPaths(dir);
    const result = build(paths);
    assert.deepEqual(result.errors, ['classes.txt:2: file "a.mp3" has no CDN folder (add a \'>\' line above it)']);
    assert.equal(existsSync(paths.distDir), false);
  });

  it('writes nothing when a line id is used twice across chapters', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'data-'));
    for (const d of ['schema', 'chapters']) cpSync(path.join(DATA_DIR, d), path.join(dir, d), { recursive: true });
    cpSync(path.join(DATA_DIR, 'classes.txt'), path.join(dir, 'classes.txt'));
    type Node = { children: ({ id: string; text: string } | Node)[] };
    const file = (n: string) => path.join(dir, 'chapters', `chapter_${n}.json`);
    const ch1 = readJson(file('01')) as Node[];
    const ch2 = readJson(file('02')) as Node[];
    const firstId = (ch1[0]!.children[0] as { id: string }).id;
    (ch2[0]!.children[0] as { id: string }).id = firstId;
    writeFileSync(file('02'), JSON.stringify(ch2));
    const paths = defaultPaths(dir);
    const result = build(paths);
    assert.deepEqual(result.errors, [
      `chapters/chapter_02.json: /0/children/0 line id "${firstId}" is already used at chapter_01.json /0/children/0`,
    ]);
    assert.equal(existsSync(paths.distDir), false);
  });
});
