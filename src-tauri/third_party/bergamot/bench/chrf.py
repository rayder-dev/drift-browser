"""chrF2 scorer.

Character n-gram F-score (Popovic 2015), n=1..6, beta=2 -- the same definition
sacrebleu implements as chrF2. Chosen over BLEU because it needs no tokenizer
(so nothing about the metric depends on how we happen to split words) and is
far more stable on 1000 sentences than BLEU is.

Aggregation is corpus-level: n-gram match/total counts are summed over the
whole corpus and the F-score computed once, rather than averaging per-sentence
scores, which is what sacrebleu does and what makes scores comparable.
"""
import sys
from collections import Counter

MAX_N = 6
BETA = 2.0


def ngrams(text: str, n: int) -> Counter:
    # Whitespace is removed first, per the chrF definition: it scores character
    # sequences, and keeping spaces would make the metric partly reward
    # matching the reference's spacing.
    s = "".join(text.split())
    return Counter(s[i : i + n] for i in range(len(s) - n + 1))


def score(hyps, refs):
    assert len(hyps) == len(refs), f"{len(hyps)} hyps vs {len(refs)} refs"
    match = [0] * (MAX_N + 1)
    hyp_total = [0] * (MAX_N + 1)
    ref_total = [0] * (MAX_N + 1)

    for hyp, ref in zip(hyps, refs):
        for n in range(1, MAX_N + 1):
            h, r = ngrams(hyp, n), ngrams(ref, n)
            hyp_total[n] += sum(h.values())
            ref_total[n] += sum(r.values())
            match[n] += sum((h & r).values())

    f_scores = []
    for n in range(1, MAX_N + 1):
        if hyp_total[n] == 0 or ref_total[n] == 0:
            continue
        p = match[n] / hyp_total[n]
        rec = match[n] / ref_total[n]
        if p + rec == 0:
            f_scores.append(0.0)
            continue
        b2 = BETA * BETA
        f_scores.append((1 + b2) * p * rec / (b2 * p + rec))
    return 100.0 * sum(f_scores) / len(f_scores) if f_scores else 0.0


def read(path):
    with open(path, encoding="utf-8") as f:
        return [l.rstrip("\n") for l in f]


if __name__ == "__main__":
    hyp_path, ref_path = sys.argv[1], sys.argv[2]
    hyps, refs = read(hyp_path), read(ref_path)
    # A run that dropped or merged lines is not comparable; say so rather than
    # silently scoring a misaligned pair.
    if len(hyps) != len(refs):
        print(f"LINE_MISMATCH hyp={len(hyps)} ref={len(refs)}")
        sys.exit(1)
    print(f"{score(hyps, refs):.2f}")
