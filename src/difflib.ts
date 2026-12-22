/**
 * The part of Python's `difflib` that suggestions are built on.
 *
 * The Python version of this server suggested task types, error codes and
 * parameter names with `difflib.get_close_matches`. This is a faithful port of
 * it and of the `SequenceMatcher.ratio` it relies on, so a misspelling gets the
 * same suggestions here as it did there. Strings are compared by code point,
 * as Python does.
 *
 * @module
 */

/** Length at which `SequenceMatcher` starts treating frequent elements as junk. */
const AUTOJUNK_MIN_LENGTH = 200;

/**
 * Return the best "good enough" matches of `word` among `possibilities`.
 *
 * Mirrors `difflib.get_close_matches`: candidates scoring at least `cutoff`
 * are kept, best first, ties broken by the larger string first.
 *
 * @param word - The string to find matches for.
 * @param possibilities - Candidate strings.
 * @param n - Maximum number of matches to return.
 * @param cutoff - Minimum similarity in `[0, 1]`.
 */
export function getCloseMatches(
  word: string,
  possibilities: Iterable<string>,
  n = 3,
  cutoff = 0.6,
): string[] {
  if (n <= 0) throw new RangeError(`n must be > 0: ${n}`);
  if (!(cutoff >= 0 && cutoff <= 1))
    throw new RangeError(`cutoff must be in [0.0, 1.0]: ${cutoff}`);
  const matcher = new SequenceMatcher(word);
  const scored: Array<[number, string]> = [];
  for (const candidate of possibilities) {
    const score = matcher.ratio(candidate);
    if (score >= cutoff) scored.push([score, candidate]);
  }
  // heapq.nlargest(n, [(score, x), ...]) orders by score, then by x, both descending.
  scored.sort(([scoreA, a], [scoreB, b]) => scoreB - scoreA || compareCodePoints(b, a));
  return scored.slice(0, n).map(([, candidate]) => candidate);
}

/**
 * Similarity of two strings, as `difflib.SequenceMatcher(None, a, b).ratio()`.
 *
 * @param a - First string (`seq1`).
 * @param b - Second string (`seq2`), the one junk heuristics apply to.
 */
export function similarity(a: string, b: string): number {
  return new SequenceMatcher(b).ratio(a);
}

/** Compare two strings by code point, returning a negative, zero or positive number. */
function compareCodePoints(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/** A matching block: `a[i:i+size] == b[j:j+size]`. */
interface Match {
  i: number;
  j: number;
  size: number;
}

/**
 * `SequenceMatcher` with `isjunk=None` and `autojunk=True`, fixed on `seq2`.
 *
 * Only what `ratio()` needs is ported: the index of `seq2`, the longest-match
 * search and the matching-block recursion.
 */
class SequenceMatcher {
  readonly #b: readonly string[];
  /** For each element of `b`, the indices where it occurs, ascending. Popular elements are dropped. */
  readonly #b2j: ReadonlyMap<string, readonly number[]>;

  /** Index `seq2` the way `SequenceMatcher.__chain_b` does. */
  constructor(seq2: string) {
    this.#b = Array.from(seq2);
    const b2j = new Map<string, number[]>();
    this.#b.forEach((element, index) => {
      const indices = b2j.get(element);
      if (indices === undefined) b2j.set(element, [index]);
      else indices.push(index);
    });
    const length = this.#b.length;
    if (length >= AUTOJUNK_MIN_LENGTH) {
      const threshold = Math.floor(length / 100) + 1;
      for (const [element, indices] of [...b2j]) {
        if (indices.length > threshold) b2j.delete(element);
      }
    }
    this.#b2j = b2j;
  }

  /** Return `2 * M / T` for `seq1 = a`, as `SequenceMatcher.ratio()`. */
  ratio(seq1: string): number {
    const a = Array.from(seq1);
    const total = a.length + this.#b.length;
    if (total === 0) return 1;
    let matches = 0;
    for (const block of this.#matchingBlocks(a)) matches += block.size;
    return (2 * matches) / total;
  }

  /** Port of `get_matching_blocks`, without the final sort and merge that do not change the sum. */
  #matchingBlocks(a: readonly string[]): Match[] {
    const blocks: Match[] = [];
    const queue: Array<[number, number, number, number]> = [[0, a.length, 0, this.#b.length]];
    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
      const match = this.#findLongestMatch(a, alo, ahi, blo, bhi);
      if (match.size === 0) continue;
      blocks.push(match);
      if (alo < match.i && blo < match.j) queue.push([alo, match.i, blo, match.j]);
      if (match.i + match.size < ahi && match.j + match.size < bhi) {
        queue.push([match.i + match.size, ahi, match.j + match.size, bhi]);
      }
    }
    return blocks;
  }

  /** Port of `find_longest_match` for `a[alo:ahi]` and `b[blo:bhi]`. */
  #findLongestMatch(
    a: readonly string[],
    alo: number,
    ahi: number,
    blo: number,
    bhi: number,
  ): Match {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i += 1) {
      const next = new Map<number, number>();
      for (const j of this.#b2j.get(a[i] as string) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = next;
    }
    return this.#extend(a, { i: besti, j: bestj, size: bestsize }, alo, ahi, blo, bhi);
  }

  /**
   * Grow a match across equal elements on both ends, within the given ranges.
   *
   * This picks up elements the index dropped as popular. Without an isjunk
   * function nothing counts as junk, so Python's second pair of loops, which
   * only absorbs junk, never runs and is left out.
   */
  #extend(
    a: readonly string[],
    match: Match,
    alo: number,
    ahi: number,
    blo: number,
    bhi: number,
  ): Match {
    const b = this.#b;
    let { i, j, size } = match;
    while (i > alo && j > blo && a[i - 1] === b[j - 1]) {
      i -= 1;
      j -= 1;
      size += 1;
    }
    while (i + size < ahi && j + size < bhi && a[i + size] === b[j + size]) {
      size += 1;
    }
    return { i, j, size };
  }
}
