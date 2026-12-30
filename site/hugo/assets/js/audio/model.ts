/**
 * Pure logic shared by play.ts, follow.ts and classes.ts: the published chapter
 * alignment shape (data/schema/v1/chapter-alignments.schema.json), choosing
 * which class to play for a line, which line is current at a time, and
 * topic deep links.
 * No DOM access, so it is unit tested directly (site/lib/audio-model.test.mjs).
 * rankRefs, playableRefs, lineInClass, playStart, spans/spanAt, nextInSeries,
 * chooseSeries and topicAt are ported to
 * Dart for the apps (packages/dart/lib/src/follow_along.dart); both run the
 * vectors in site/lib/audio-model.vectors.json, so change them together.
 */

export interface Lecture {
  id: string;
  url: string;
  title: string;
  seriesId: string;
  series: string;
  /** The series' teacher (absent in older files and for a series without one). */
  teacher?: string;
  part: string;
  durationSeconds: number | null;
  alignment: string;
  /** Auto-generated topic outline (outline.schema.json), relative to /data/v1/. */
  outline?: string;
  /** Where the class's part on this chapter starts (absent in older files): see playStart. */
  chapterStartSeconds?: number;
}

/** data/schema/v1/outline.schema.json */
export interface Topic {
  title: string;
  startSeconds: number;
  confidence: 'HIGH' | 'MEDIUM';
}

export interface Outline {
  schemaVersion: 1;
  lectureId: string;
  generatedBy: string;
  topics: Topic[];
}

/** The topic under way at time t (the last one started), or null before the first. */
export function topicAt<T extends Pick<Topic, 'startSeconds'>>(topics: readonly T[], t: number): T | null {
  let found: T | null = null;
  for (const topic of topics) {
    if (topic.startSeconds <= t) found = topic;
    else break;
  }
  return found;
}

/** The id a URL fragment names: `#` dropped, percent-decoded (as it is when the escape is malformed). */
export function hashId(hash: string): string {
  const id = hash.replace(/^#/, '');
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/**
 * A topic deep link (`<part page>?t=<T>#class-<lecture id | urlize>`): the
 * track box id from the hash (decoded, only a `class-…` id) and `t`, whole
 * seconds (fractions dropped). Null for a missing or invalid part.
 */
export function parseDeepLink(search: string, hash: string): { boxId: string | null; t: number | null } {
  const id = hashId(hash);
  const raw = new URLSearchParams(search).get('t')?.trim() ?? '';
  const n = raw === '' ? Number.NaN : Number(raw);
  return {
    boxId: id.startsWith('class-') ? id : null,
    t: Number.isFinite(n) && n >= 0 ? Math.floor(n) : null,
  };
}

/**
 * The topic a deep link with `t` (whole seconds) selects and where it plays
 * from. Links carry the topic's start floored, so the topic is the last one
 * with floor(startSeconds) <= t (the first when none is), and the seek
 * target is its exact start when t names it, else t itself. A t past the
 * last topic's start (the class's length is unknown here, so it may be past
 * the end) plays from that topic's start instead. Null without topics.
 */
export function deepLinkTarget<T extends Pick<Topic, 'startSeconds'>>(
  topics: readonly T[],
  t: number,
): { topic: T; seek: number } | null {
  let topic = topics[0];
  if (!topic) return null;
  for (const x of topics) {
    if (Math.floor(x.startSeconds) <= t) topic = x;
    else break;
  }
  const start = Math.floor(topic.startSeconds);
  const pastLast = topic === topics[topics.length - 1] && t > start;
  return { topic, seek: start === t || pastLast ? topic.startSeconds : t };
}

export interface Ref {
  /** Index into ChapterAlignments.lectures. */
  lecture: number;
  startSeconds: number;
  endSeconds: number;
  confidence: number;
}

export interface ChapterAlignments {
  schemaVersion: 1;
  chapter: string;
  lectures: Lecture[];
  lines: { lineId: string; refs: Ref[] }[];
}

export interface Preference {
  /** Series picked in the selector (saved across chapters). */
  seriesId: string | null;
  /** The class loaded in the player, if any: within a series, staying in it wins. */
  currentLecture: number | null;
}

/**
 * Candidates for playing a line, best first: the selected series (the
 * reader's saved teacher), then the class already in the player, then
 * highest confidence, then the earliest class (catalog order) and time.
 */
export function rankRefs(refs: readonly Ref[], lectures: readonly Lecture[], pref: Preference): Ref[] {
  const key = (r: Ref): number[] => [
    lectures[r.lecture]?.seriesId === pref.seriesId ? 0 : 1,
    r.lecture === pref.currentLecture ? 0 : 1,
    -r.confidence,
    r.lecture,
    r.startSeconds,
  ];
  return [...refs].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      const d = ka[i]! - kb[i]!;
      if (d !== 0) return d;
    }
    return 0;
  });
}

/**
 * Whether the class `selected` (index into ChapterAlignments.lectures: the
 * class in the selector / player) reads a line. Lines it doesn't read still
 * play (another class), but are marked. With no class chosen, true.
 */
export function lineInClass(refs: readonly Pick<Ref, 'lecture'>[], selected: number | null): boolean {
  return selected === null || refs.some((r) => r.lecture === selected);
}

/**
 * Candidates for "play from here" on a line, best first: when the chosen
 * class reads the line, only its ranges (a chosen class is never left for
 * another on a line it reads, whatever the teacher preference); else every
 * class's, ranked by rankRefs.
 */
export function playableRefs(
  refs: readonly Ref[],
  lectures: readonly Lecture[],
  pref: Preference,
  selected: number | null,
): Ref[] {
  const own = selected === null ? [] : refs.filter((r) => r.lecture === selected);
  return rankRefs(own.length > 0 ? own : refs, lectures, pref);
}

/**
 * A lead-in shorter than this before a class's first line on a chapter is
 * played rather than offered (playStart): "let's begin", a pause, the
 * hand-off from the previous chapter.
 */
export const INTRO_SNAP_SECONDS = 15;

export interface PlayStart {
  /** Where to play from. */
  seekSeconds: number;
  /**
   * An earlier start to offer ("From start of class" / of its part on the
   * chapter), or null: the class's part on the chapter begins this long
   * before the line that was played.
   */
  offerStartSeconds: number | null;
}

/**
 * Where "play from here" on a line starts, for `ref` (the one playableRefs
 * chose). A class's first line on a chapter (no ref of that class here
 * starts earlier) can come well after the class's part on the chapter
 * starts (`chapterStartSeconds`: an intro, a review, the hand-off from the
 * previous chapter, or lines the aligner missed). A lead-in shorter than
 * `snap` plays from the part's start; a longer one plays from the line, as
 * every other line does, and offers the part's start. Any other line, or a
 * class without chapterStartSeconds, plays from the line, nothing offered.
 */
export function playStart(
  data: Pick<ChapterAlignments, 'lectures' | 'lines'>,
  ref: Pick<Ref, 'lecture' | 'startSeconds'>,
  snap = INTRO_SNAP_SECONDS,
): PlayStart {
  const plain: PlayStart = { seekSeconds: ref.startSeconds, offerStartSeconds: null };
  const part = data.lectures[ref.lecture]?.chapterStartSeconds;
  if (part === undefined || part >= ref.startSeconds) return plain;
  for (const line of data.lines) {
    for (const r of line.refs) if (r.lecture === ref.lecture && r.startSeconds < ref.startSeconds) return plain;
  }
  return ref.startSeconds - part < snap ? { seekSeconds: part, offerStartSeconds: null } : { seekSeconds: ref.startSeconds, offerStartSeconds: part };
}

/** A stretch of a recording during which `keys` (line ids or paragraph ids) are current. */
export interface Span {
  start: number;
  end: number;
  keys: string[];
}

export interface TimedItem {
  key: string;
  start: number;
  end: number;
}

/**
 * How long an item stays current after its own end when the next item
 * starts later (the teacher is usually still explaining it).
 */
export const HOLD_SECONDS = 30;

/**
 * "Until the next item" model: an item is current from its start until the
 * next item (in time order) starts, but no longer than HOLD_SECONDS past its
 * own end. Items that start at the same time (Sofer sometimes collapses
 * timestamps to one instant) are current together. Spans never overlap, so
 * at most one group is current at any time, and zero-length items still get
 * a span.
 */
export function spans(items: readonly TimedItem[], hold = HOLD_SECONDS): Span[] {
  const sorted = [...items].sort((a, b) => a.start - b.start);
  const groups: { start: number; end: number; keys: string[] }[] = [];
  for (const it of sorted) {
    const last = groups[groups.length - 1];
    if (last && last.start === it.start) {
      last.keys.push(it.key);
      last.end = Math.max(last.end, it.end);
    } else {
      groups.push({ start: it.start, end: Math.max(it.start, it.end), keys: [it.key] });
    }
  }
  return groups.map((g, i) => {
    const next = groups[i + 1];
    const until = g.end + hold;
    return { start: g.start, end: next ? Math.min(next.start, until) : until, keys: g.keys };
  });
}

/** The span current at time t (binary search over non-overlapping spans), or null. */
export function spanAt(list: readonly Span[], t: number): Span | null {
  let lo = 0;
  let hi = list.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = list[mid]!;
    if (t < s.start) hi = mid - 1;
    else if (t >= s.end) lo = mid + 1;
    else return s;
  }
  return null;
}

/** Timed items (line ids) of one class in a chapter alignment. */
export function lectureItems(data: ChapterAlignments, lecture: number): TimedItem[] {
  const out: TimedItem[] = [];
  for (const line of data.lines) {
    for (const r of line.refs) {
      if (r.lecture === lecture) out.push({ key: line.lineId, start: r.startSeconds, end: r.endSeconds });
    }
  }
  return out;
}

/**
 * Autoplay next: the class after `lecture` in its own series (catalog
 * order, the next option in the Class selector), or null after the series'
 * last class on the chapter.
 */
export function nextInSeries(lectures: readonly Pick<Lecture, 'seriesId'>[], lecture: number): number | null {
  const seriesId = lectures[lecture]?.seriesId;
  if (seriesId === undefined) return null;
  for (let i = lecture + 1; i < lectures.length; i++) if (lectures[i]!.seriesId === seriesId) return i;
  return null;
}

/** Series that discuss this chapter, in catalog order of their first class, with their teacher. */
export function chapterSeries(data: ChapterAlignments): { id: string; title: string; teacher?: string }[] {
  const out: { id: string; title: string; teacher?: string }[] = [];
  for (const l of data.lectures) {
    if (out.some((s) => s.id === l.seriesId)) continue;
    out.push(l.teacher === undefined ? { id: l.seriesId, title: l.series } : { id: l.seriesId, title: l.series, teacher: l.teacher });
  }
  return out;
}

/** Catalog series id of the default teacher (Rabbi Benyamin Walters). */
export const DEFAULT_SERIES_ID = '0';

/**
 * The teacher a chapter page plays: the saved series when it has classes on
 * the chapter, else the first series here by the saved series' teacher
 * (`savedTeacher`: several series can share a teacher, and to the listener
 * they are the same one), else the default teacher, else the first series
 * here. `fellBack` is true only when a saved choice could not be honoured
 * by its own teacher (the page says so).
 */
export function chooseSeries<S extends { id: string; teacher?: string }>(
  here: readonly S[],
  savedId: string | null,
  savedTeacher: string | null = null,
): { series: S | null; fellBack: boolean } {
  const saved = savedId === null ? undefined : here.find((s) => s.id === savedId);
  if (saved) return { series: saved, fellBack: false };
  const sameTeacher = savedId === null || savedTeacher === null ? undefined : here.find((s) => s.teacher === savedTeacher);
  if (sameTeacher) return { series: sameTeacher, fellBack: false };
  const series = here.find((s) => s.id === DEFAULT_SERIES_ID) ?? here[0] ?? null;
  return { series, fellBack: savedId !== null };
}

/**
 * The `?teacher=` value of a series in links: its title with everything but
 * ASCII letters and digits dropped ("Rabbi Markel Series (Advanced)" ->
 * "RabbiMarkelSeriesAdvanced"). Hugo templates build the same value
 * (class-track.html, study/single.html).
 */
export function teacherKey(title: string): string {
  return title.replace(/[^A-Za-z0-9]+/g, '');
}

/**
 * The series a `?teacher=` value names among `here`: its catalog id, its
 * teacherKey (case-insensitive), or the only series whose key starts with
 * the value ("RabbiMarkel"). Undefined when none or several match.
 */
export function resolveTeacher<S extends { id: string; title: string }>(
  here: readonly S[],
  value: string | null,
): S | undefined {
  const q = teacherKey(value ?? '').toLowerCase();
  if (!q) return undefined;
  const byId = here.find((s) => s.id === value?.trim());
  if (byId) return byId;
  const key = (s: S) => teacherKey(s.title).toLowerCase();
  const exact = here.find((s) => key(s) === q);
  if (exact) return exact;
  const prefixed = here.filter((s) => key(s).startsWith(q));
  if (prefixed.length > 0) return prefixed.length === 1 ? prefixed[0] : undefined;
  // A link made before a series' title was shortened ("Rabbi Benyamin Walters
  // Original Class", now "Rabbi Benyamin Walters").
  const shortened = here.filter((s) => key(s) !== '' && q.startsWith(key(s)));
  return shortened.length === 1 ? shortened[0] : undefined;
}

/**
 * scrollTop that brings a child (offset `top`, height `height`, both
 * relative to the scroll region's content) into a region `viewport` tall
 * scrolled to `scrollTop`, or null when it is already fully visible. Puts
 * it a third of the way down, so what follows shows below it.
 */
export function scrollToShow(scrollTop: number, viewport: number, top: number, height: number): number | null {
  if (top >= scrollTop && top + height <= scrollTop + viewport) return null;
  return Math.max(0, Math.round(top - Math.max(0, (viewport - height) / 3)));
}

/** 75 -> "1:15", 3725 -> "1:02:05". */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
