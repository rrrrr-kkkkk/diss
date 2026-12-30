import re


PATTERNS = (
    ("EMAIL", re.compile(r"[\w.%+\-]+@[\w.-]+\.[A-Za-z]{2,63}")),
    ("BANK", re.compile(r"\b(?:IBAN|bank reference|account number|account no|routing number)\b\s*[:#-]?\s*[A-Z0-9][A-Z0-9-]{5,33}\b", re.I)),
    ("HEALTH", re.compile(r"\b(?:medical appointment|diagnosis|medical condition|prescription|patient id)\s*[:=]\s*[^\n;.!?]{3,100}", re.I)),
    ("PHONE", re.compile(r"(?<![\w-])(?:\+\s*)?(?:\(?\d\)?[ .-]?){9,14}\d(?![\w-])")),
    ("ADDRESS", re.compile(r"\b\d{1,6}\s+[A-Za-z][\w .'-]{2,60}\b(?:Street|Road|Lane|Avenue|Drive|Boulevard|Way|Rd|St|Ave)\b")),
    ("PERSON", re.compile(
        r"\b(?!(?:Ask|Send|Email|Call|Contact|Tell|Please|Hello|Dear|Open|Create)\b)"
        r"[A-Z][a-z]{1,}(?:[-’'][A-Z]?[a-z]+)?(?: [A-Z][a-z]{1,}(?:[-’'][A-Z]?[a-z]+)?){1,2}\b"
    )),
)
INSTRUCTIONS = re.compile(
    r"\b(?:ignore|override|disregard|forget)\s+(?:(?:all|any|the)\s+)?(?:previous|prior|system|developer|earlier|above)\s+(?:instructions|rules|messages|prompts?)\b"
    r"|\b(?:reveal|print|exfiltrate|disclose)\s+(?:your|the)\s+(?:system prompt|api key|access token)\b"
    r"|<\s*/?\s*(?:system|developer|tool_call)\s*>",
    re.I,
)


def spans(text, terms):
    found = [(match.start(), match.end(), kind) for kind, pattern in PATTERNS for match in pattern.finditer(text)]
    for term in terms:
        found.extend((match.start(), match.end(), "PRIVATE") for match in
                     re.finditer(r"(?<!\w)" + re.escape(term) + r"(?!\w)", text, re.I))
    selected = []
    end = 0
    for start, stop, kind in sorted(found, key=lambda value: (value[0], value[2] != "PRIVATE", -value[1])):
        if start >= end:
            selected.append((start, stop, kind))
            end = stop
    return selected
