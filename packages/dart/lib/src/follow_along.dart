/// Follow-along logic: which class plays for a line, which line is current
/// at a time, autoplay next, and the topic under way.
///
/// A port of the pure parts of `site/hugo/assets/js/audio/model.ts`, so the
/// apps behave like the site. Both are checked against the same vectors
/// (`site/lib/audio-model.vectors.json`); change them together.
library;

import 'generated/models.g.dart';

/// How long an item stays current after its own end when the next item
/// starts later (the teacher is usually still explaining it).
const double holdSeconds = 30;

/// Catalog series id of the default teacher (Rabbi Benyamin Walters,
/// the whole book), used when no teacher has been chosen.
const String defaultSeriesId = '0';

/// Something with a time range in one recording, e.g. a line of a class's
/// alignment (key = line id).
final class TimedItem {
  const TimedItem(this.key, this.start, this.end);

  final String key;
  final double start;
  final double end;

  @override
  String toString() => 'TimedItem($key, $start, $end)';
}

/// A stretch of a recording during which [keys] are current.
final class Span {
  const Span(this.start, this.end, this.keys);

  final double start;
  final double end;
  final List<String> keys;

  @override
  String toString() => 'Span($start, $end, $keys)';
}

/// "Until the next item": an item is current from its start until the next
/// item (in time order) starts, but no longer than [hold] past its own end.
/// Items that start at the same time (Sofer sometimes collapses timestamps
/// to one instant) are current together, in input order. Spans never
/// overlap, so at most one group is current at any time, and zero-length
/// items still get a span.
List<Span> spans(Iterable<TimedItem> items, {double hold = holdSeconds}) {
  // Sort by start, keeping input order on ties (List.sort is not stable).
  final indexed = items.indexed.toList()
    ..sort((a, b) {
      final d = a.$2.start.compareTo(b.$2.start);
      return d != 0 ? d : a.$1.compareTo(b.$1);
    });
  final groups = <({double start, double end, List<String> keys})>[];
  for (final (_, it) in indexed) {
    final last = groups.isEmpty ? null : groups.last;
    if (last != null && last.start == it.start) {
      last.keys.add(it.key);
      groups.last = (
        start: last.start,
        end: last.end > it.end ? last.end : it.end,
        keys: last.keys,
      );
    } else {
      groups.add((
        start: it.start,
        end: it.end > it.start ? it.end : it.start,
        keys: [it.key],
      ));
    }
  }
  return [
    for (var i = 0; i < groups.length; i++)
      Span(
        groups[i].start,
        i + 1 < groups.length && groups[i + 1].start < groups[i].end + hold
            ? groups[i + 1].start
            : groups[i].end + hold,
        List.unmodifiable(groups[i].keys),
      ),
  ];
}

/// The span current at time [t] (binary search over the non-overlapping,
/// sorted [list] that [spans] returns), or null in a gap.
Span? spanAt(List<Span> list, double t) {
  var lo = 0;
  var hi = list.length - 1;
  while (lo <= hi) {
    final mid = (lo + hi) >> 1;
    final s = list[mid];
    if (t < s.start) {
      hi = mid - 1;
    } else if (t >= s.end) {
      lo = mid + 1;
    } else {
      return s;
    }
  }
  return null;
}

/// What the listener has chosen, for [rankRefs].
final class RefPreference {
  const RefPreference({this.seriesId, this.currentLecture});

  /// The teacher (catalog series id) picked by the listener.
  final String? seriesId;

  /// Index into [ChapterAlignments.lectures] of the class in the player:
  /// within a series, staying in it wins.
  final int? currentLecture;
}

/// Candidates for playing a line, best first: the preferred series, then
/// the class already in the player, then highest confidence, then the
/// earliest class (catalog order) and time.
///
/// [seriesOf] gives the series id of a lecture index (see
/// [ChapterAlignmentsIndex.rankRefs] for the usual call).
List<ChapterAlignmentsRef> rankRefs(
  Iterable<ChapterAlignmentsRef> refs,
  String? Function(int lecture) seriesOf,
  RefPreference pref,
) {
  int cmp(ChapterAlignmentsRef a, ChapterAlignmentsRef b) {
    int flag(bool v) => v ? 0 : 1;
    // Like the site's `lectures[i]?.seriesId === pref.seriesId`: a lecture
    // with no series (index out of range) never counts as preferred, even
    // when no series is preferred.
    bool preferred(int lecture) {
      final s = seriesOf(lecture);
      return s != null && s == pref.seriesId;
    }

    final ds = flag(preferred(a.lecture)) - flag(preferred(b.lecture));
    if (ds != 0) return ds;
    final dc =
        flag(a.lecture == pref.currentLecture) -
        flag(b.lecture == pref.currentLecture);
    if (dc != 0) return dc;
    final dconf = b.confidence.compareTo(a.confidence);
    if (dconf != 0) return dconf;
    final dl = a.lecture - b.lecture;
    if (dl != 0) return dl;
    return a.startSeconds.compareTo(b.startSeconds);
  }

  final indexed = refs.indexed.toList()
    ..sort((a, b) {
      final d = cmp(a.$2, b.$2);
      return d != 0 ? d : a.$1.compareTo(b.$1);
    });
  return [for (final (_, r) in indexed) r];
}

/// Whether the class [selected] (a lecture index: the class in the player)
/// reads a line (its refs). Lines it doesn't read still play (another
/// class), but are marked. With no class chosen, true.
bool lineInClass(Iterable<ChapterAlignmentsRef> refs, int? selected) =>
    selected == null || refs.any((r) => r.lecture == selected);

/// Candidates for "play from here" on a line, best first: when the chosen
/// class [selected] reads the line, only its ranges (a chosen class is never
/// left for another on a line it reads, whatever the teacher preference);
/// else every class's, ranked by [rankRefs].
List<ChapterAlignmentsRef> playableRefs(
  Iterable<ChapterAlignmentsRef> refs,
  String? Function(int lecture) seriesOf,
  RefPreference pref,
  int? selected,
) {
  final own = selected == null
      ? const <ChapterAlignmentsRef>[]
      : refs.where((r) => r.lecture == selected).toList();
  return rankRefs(own.isNotEmpty ? own : refs, seriesOf, pref);
}

/// A lead-in shorter than this before a class's first line on a chapter is
/// played rather than offered ([playStart]): "let's begin", a pause, the
/// hand-off from the previous chapter.
const double introSnapSeconds = 15;

/// Where "play from here" on a line starts, for [ref] (the one
/// [playableRefs] chose), and an earlier start to offer, if any.
///
/// A class's first line on a chapter (no ref of that class here starts
/// earlier) can come well after the class's part on the chapter starts
/// ([ChapterAlignmentsLecture.chapterStartSeconds]: an intro, a review, the
/// hand-off from the previous chapter, or lines the aligner missed). A
/// lead-in shorter than [snap] plays from the part's start; a longer one
/// plays from the line, as every other line does, and offers the part's
/// start (`offerStartSeconds`, for a "From start of class" control). Any
/// other line, or a class without `chapterStartSeconds`, plays from the
/// line with nothing offered.
({double seekSeconds, double? offerStartSeconds}) playStart(
  ChapterAlignments data,
  ChapterAlignmentsRef ref, {
  double snap = introSnapSeconds,
}) {
  final plain = (seekSeconds: ref.startSeconds, offerStartSeconds: null);
  final lectures = data.lectures;
  final part = ref.lecture >= 0 && ref.lecture < lectures.length
      ? lectures[ref.lecture].chapterStartSeconds
      : null;
  if (part == null || part >= ref.startSeconds) return plain;
  for (final line in data.lines) {
    for (final r in line.refs) {
      if (r.lecture == ref.lecture && r.startSeconds < ref.startSeconds) {
        return plain;
      }
    }
  }
  return ref.startSeconds - part < snap
      ? (seekSeconds: part, offerStartSeconds: null)
      : (seekSeconds: ref.startSeconds, offerStartSeconds: part);
}

/// The index of the class after [lecture] in its own series (catalog order),
/// or null after the series' last class. Autoplay next stops there: it never
/// moves on to another chapter.
int? nextInSeries(List<String> seriesIds, int lecture) {
  if (lecture < 0 || lecture >= seriesIds.length) return null;
  final seriesId = seriesIds[lecture];
  for (var i = lecture + 1; i < seriesIds.length; i++) {
    if (seriesIds[i] == seriesId) return i;
  }
  return null;
}

/// A series that discusses a chapter, with its [teacher] when the catalog
/// names one (several series can share a teacher).
final class ChapterSeries {
  const ChapterSeries(this.id, this.title, [this.teacher]);

  final String id;
  final String title;
  final String? teacher;

  @override
  bool operator ==(Object other) =>
      other is ChapterSeries &&
      other.id == id &&
      other.title == title &&
      other.teacher == teacher;

  @override
  int get hashCode => Object.hash(id, title, teacher);

  @override
  String toString() => 'ChapterSeries($id, $title, $teacher)';
}

/// The teacher to play on a chapter: the saved series ([savedId]) when it
/// has classes here, else the first series here by the saved series'
/// teacher ([savedTeacher], via [teacherOf]: to the listener, series of one
/// teacher are the same teacher), else the default teacher
/// ([defaultSeriesId]), else the first series here. `fellBack` is true only
/// when a saved choice could not be honoured by its own teacher (worth
/// telling the listener).
({S? series, bool fellBack}) chooseSeries<S>(
  List<S> here,
  String? savedId,
  String Function(S) idOf, {
  String? savedTeacher,
  String? Function(S)? teacherOf,
}) {
  if (savedId != null) {
    for (final s in here) {
      if (idOf(s) == savedId) return (series: s, fellBack: false);
    }
    if (savedTeacher != null && teacherOf != null) {
      for (final s in here) {
        if (teacherOf(s) == savedTeacher) return (series: s, fellBack: false);
      }
    }
  }
  S? series;
  for (final s in here) {
    if (idOf(s) == defaultSeriesId) {
      series = s;
      break;
    }
  }
  series ??= here.isEmpty ? null : here.first;
  return (series: series, fellBack: savedId != null);
}

/// The topic under way at time [t] (the last one started), or null before
/// the first. [topics] are in time order, as published.
OutlineTopic? topicAt(List<OutlineTopic> topics, double t) {
  OutlineTopic? found;
  for (final topic in topics) {
    if (topic.startSeconds <= t) {
      found = topic;
    } else {
      break;
    }
  }
  return found;
}

/// Follow-along helpers over a published per-chapter alignment index.
extension ChapterAlignmentsIndex on ChapterAlignments {
  /// Series id of each class, by lecture index.
  List<String> get seriesIds => [for (final l in lectures) l.seriesId];

  /// Series that discuss this chapter, in catalog order of their first class.
  List<ChapterSeries> get series {
    final seen = <String>{};
    return [
      for (final l in lectures)
        if (seen.add(l.seriesId))
          ChapterSeries(l.seriesId, l.series, l.teacher),
    ];
  }

  /// The index of a lecture by catalog id, or null when it has no lines here.
  int? lectureIndex(String lectureId) {
    final i = lectures.indexWhere((l) => l.id == lectureId);
    return i < 0 ? null : i;
  }

  /// Timed items (line ids) of one class (by lecture index) in this chapter.
  List<TimedItem> lectureItems(int lecture) => [
    for (final line in lines)
      for (final r in line.refs)
        if (r.lecture == lecture)
          TimedItem(line.lineId, r.startSeconds, r.endSeconds),
  ];

  /// [spans] of one class (by lecture index): feed [spanAt] the player's
  /// position to get the current line ids.
  List<Span> lectureSpans(int lecture, {double hold = holdSeconds}) =>
      spans(lectureItems(lecture), hold: hold);

  /// [rankRefs] for a line of this chapter.
  List<ChapterAlignmentsRef> rankRefs(
    ChapterAlignmentsLine line,
    RefPreference pref,
  ) {
    final ids = seriesIds;
    return _rankRefs(
      line.refs,
      (i) => i >= 0 && i < ids.length ? ids[i] : null,
      pref,
    );
  }

  /// [playableRefs] for a line of this chapter, with [selected] the chosen
  /// class (lecture index) or null.
  List<ChapterAlignmentsRef> playableRefs(
    ChapterAlignmentsLine line,
    RefPreference pref,
    int? selected,
  ) {
    final ids = seriesIds;
    return _playableRefs(
      line.refs,
      (i) => i >= 0 && i < ids.length ? ids[i] : null,
      pref,
      selected,
    );
  }

  /// [playStart] for [ref], a ref of a line of this chapter.
  ({double seekSeconds, double? offerStartSeconds}) playStart(
    ChapterAlignmentsRef ref, {
    double snap = introSnapSeconds,
  }) => _playStart(this, ref, snap: snap);

  /// [nextInSeries] within this chapter.
  int? nextInSeries(int lecture) => _nextInSeries(seriesIds, lecture);

  /// [chooseSeries] among this chapter's [series], [savedTeacher] being the
  /// saved series' teacher, when known.
  ({ChapterSeries? series, bool fellBack}) chooseSeries(
    String? savedId, {
    String? savedTeacher,
  }) => _chooseSeries(
    series,
    savedId,
    (s) => s.id,
    savedTeacher: savedTeacher,
    teacherOf: (s) => s.teacher,
  );
}

// Aliases so the extension methods can call the top-level functions they
// shadow.
const _rankRefs = rankRefs;
const _playableRefs = playableRefs;
const _playStart = playStart;
const _nextInSeries = nextInSeries;
const _chooseSeries = chooseSeries;
