// Any-word fallback for knowledge search. Measured on the labelled agent-memory
// benchmark in test/fixtures/memory-search (see docs/memory-search-evaluation.md):
// natural questions rarely contain every word of a record, so the all-words search
// finds a correct record ~5% of the time; this fallback reaches ~65% with few
// answers to questions that have none.

/** Common question words that carry no topic. Only used to pick content words. */
const STOPWORDS = new Set(("a an the and or but if of to in on at by for with from into onto about as is are was were be been being do does did done " +
  "how what when where which who whom why whose can could should would will shall may might must we our us you your i me my it its they them " +
  "their this that these those there here any some all each every no not than then so too very just also again ever still there's what's how's " +
  "have has had having get got make made use used using need needs want wants know one ones").split(/\s+/));

/** Lower-cased distinct content words (letters, digits, underscore; length > 1, no stopwords). */
export function contentWords(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])].filter(word => word.length > 1 && !STOPWORDS.has(word));
}

/** Minimum share of the question's content words a record must contain to be returned. */
export const ANY_WORD_MIN_COVERAGE = 0.34;
/** Candidates ranked by BM25 before the coverage filter. */
export const ANY_WORD_CANDIDATES = 50;
/** BM25 column weights for knowledge_fts(key, title, summary, content). */
export const ANY_WORD_BM25 = "bm25(knowledge_fts, 1.0, 4.0, 2.0, 1.0)";

/** FTS5 query matching any of the words, each quoted so input never becomes FTS grammar. */
export function anyWordQuery(words: string[]): string {
  return words.map(word => `"${word.replace(/"/g, '""')}"`).join(" OR ");
}

/**
 * True when every term is a file path or file name (has "/" or "\\", or ends in an extension).
 * Such lookups stay exact: splitting a path into "src", "player", "ts" would match unrelated files.
 */
export function pathOnlyQuery(query: string): boolean {
  const raw = query.trim().split(/\s+/).filter(Boolean);
  return raw.length > 0 && raw.every(term => /[\/\\]/.test(term) || /\.[A-Za-z0-9]{1,8}$/.test(term));
}

/** Share of `words` that appear among the content words of `text`. */
export function wordCoverage(words: string[], text: string): number {
  if (!words.length) return 0;
  const have = new Set(contentWords(text));
  return words.filter(word => have.has(word)).length / words.length;
}
