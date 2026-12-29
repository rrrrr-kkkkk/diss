from collections import Counter
from math import log1p, sqrt
import re

COMMON = set((
    "a an and are as at be by can did do does for from has have how i in is it me of on or the their this to "
    "was were what when where which who will with hai hain ka kab kahan ke ki kis ko kya mein se"
).split())
CONCEPTS = (
    "cost price pricing budget spend expense", "due deadline cutoff closing",
    "launch release debut rollout", "owner lead responsible coordinator",
    "employee staff worker personnel", "holiday vacation leave pto",
    "revenue sales turnover income", "client customer buyer",
    "restore recover repair rebuild", "location address site venue",
    "maximum max limit cap ceiling", "minimum min floor",
)
ALIASES = {term: group.split()[0] for group in CONCEPTS for term in group.split()}
METHOD = "Keyword ranking rewards rare matching words. Concept ranking matches related terms. Results combine both ranks and favor passages with broader question coverage."


def words(text):
    return [word for word in re.findall(r"[^\W_]+", text.casefold()) if word not in COMMON]


def rank(question, candidates, limit):
    query = set(words(question))
    concepts = {ALIASES.get(term, term) for term in query}
    tokens = [Counter(words(item["text"] + " " + item["path"])) for item in candidates]
    frequency = Counter(term for row in tokens for term in query.intersection(row))
    lexical = {}
    semantic = {}
    coverage = {}
    for index, row in enumerate(tokens):
        overlap = query.intersection(row)
        if overlap:
            lexical[index] = sum(log1p(len(tokens) / frequency[term]) * row[term] / (1 + row[term]) for term in overlap)
        mapped = {ALIASES.get(term, term) for term in row}
        shared = concepts & mapped
        if shared:
            semantic[index] = len(shared) / sqrt(len(mapped))
            coverage[index] = len(shared) / len(concepts)
    combined = Counter()
    for scores in (lexical, semantic):
        for position, index in enumerate(sorted(scores, key=scores.get, reverse=True), 1):
            combined[index] += 1 / (20 + position)
    ordering = sorted(combined, key=lambda index: combined[index] * coverage[index], reverse=True)
    minimum_coverage = 1 if len(concepts) <= 2 else 0.5
    return [candidates[index] for index in ordering if coverage[index] >= minimum_coverage][:limit]


FACT = re.compile(r"^([^:|=]{2,100})\s*[:=]\s*(.{1,240})$")


def contradictions(sources):
    facts = {}
    conflicts = []
    for index, source in enumerate(sources, 1):
        for clause in re.split(r"\s+\|\s+|(?<=[.!?])\s+", source["text"]):
            match = FACT.fullmatch(clause.strip())
            if not match:
                continue
            subject, value = match.groups()
            key = " ".join(words(subject))
            previous = facts.setdefault(key, (value, index, source["folder_id"], source["path"]))
            if previous[0].casefold().rstrip(".") != value.casefold().rstrip(".") and previous[2:] != (source["folder_id"], source["path"]):
                conflict = {"subject": subject.strip(), "sources": [previous[1], index]}
                if conflict not in conflicts:
                    conflicts.append(conflict)
    return conflicts


BENCHMARK = [
    ("What is the rollout deadline?", "launch.md", "Launch deadline: 18 May."),
    ("Where is the workshop venue?", "workshop.md", "Workshop site: Cedar Room."),
    ("Who is the payroll coordinator?", "payroll.md", "Payroll owner: Avery Chen."),
    ("What is the maximum travel expense?", "travel.csv", "Travel budget cap: USD 750."),
    ("How can I repair the backup?", "backup.md", "Restore the backup using the archive copy."),
    ("Who won the football championship?", None, None),
]


def evaluate():
    corpus = [{"path": path, "text": text} for _, path, text in BENCHMARK if path]
    score = 0
    for question, expected, _ in BENCHMARK:
        matches = rank(question, corpus, 1)
        score += (matches[0]["path"] if matches else None) == expected
    return score, len(BENCHMARK)
