from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.preprocessing import normalize

from .models import VariableSpec


TOKEN_PATTERN = re.compile(r"[a-z0-9]+")
ALIASES = {
    "kfr": "upward mobility adult income rank household family earnings",
    "jail": "incarceration incarcerated prison jail rate",
    "p25": "grew up poor low income parents parental percentile 25",
    "black": "Black African American",
    "hisp": "Hispanic Latino",
    "white": "White",
    "male": "men boys male",
    "female": "women girls female",
    "pooled": "all people pooled population",
}


@dataclass(frozen=True)
class MetadataDocument:
    document_id: str
    title: str
    text: str
    variable: dict[str, object]


def documents_from_registry(specs: Iterable[VariableSpec]) -> list[MetadataDocument]:
    documents: list[MetadataDocument] = []
    for spec in specs:
        if spec.kind != "estimate" or not spec.paired_standard_error:
            continue
        aliases = " ".join(
            ALIASES.get(token, "")
            for token in (
                str(spec.outcome),
                str(spec.race),
                str(spec.sex),
                f"p{spec.parent_percentile}",
            )
        )
        text = " ".join(
            part
            for part in (
                spec.variable_name,
                spec.outcome_label,
                spec.description,
                aliases,
                f"race {spec.race}",
                f"sex {spec.sex}",
                f"parent percentile {spec.parent_percentile}",
                "standard error cell count provenance",
            )
            if part
        )
        documents.append(
            MetadataDocument(
                document_id=spec.variable_name,
                title=spec.outcome_label or spec.variable_name,
                text=text,
                variable=spec.to_dict(),
            )
        )
    return documents


def _tokens(text: str) -> list[str]:
    return TOKEN_PATTERN.findall(text.lower())


class HybridRetriever:
    """BM25 plus a local latent-semantic dense index, fused with RRF."""

    def __init__(self, documents: list[MetadataDocument]) -> None:
        if not documents:
            raise ValueError("retriever requires at least one document")
        self.documents = documents
        self.tokenized = [_tokens(document.text) for document in documents]
        self.term_frequencies = [Counter(tokens) for tokens in self.tokenized]
        self.average_length = sum(map(len, self.tokenized)) / len(self.tokenized)
        document_frequency: Counter[str] = Counter()
        for tokens in self.tokenized:
            document_frequency.update(set(tokens))
        self.inverse_document_frequency = {
            term: math.log(
                1 + (len(documents) - frequency + 0.5) / (frequency + 0.5)
            )
            for term, frequency in document_frequency.items()
        }
        self.vectorizer = TfidfVectorizer(
            lowercase=True,
            ngram_range=(1, 2),
            sublinear_tf=True,
            min_df=1,
        )
        tfidf = self.vectorizer.fit_transform(
            [document.text for document in documents]
        )
        components = max(
            1,
            min(16, tfidf.shape[0] - 1, tfidf.shape[1] - 1),
        )
        self.svd = TruncatedSVD(n_components=components, random_state=20260728)
        self.dense_documents = normalize(self.svd.fit_transform(tfidf))

    def _bm25(self, query: str) -> list[float]:
        query_terms = _tokens(query)
        scores: list[float] = []
        k1 = 1.5
        b = 0.75
        for tokens, frequencies in zip(self.tokenized, self.term_frequencies):
            score = 0.0
            length_ratio = len(tokens) / max(self.average_length, 1)
            for term in query_terms:
                frequency = frequencies.get(term, 0)
                if not frequency:
                    continue
                numerator = frequency * (k1 + 1)
                denominator = frequency + k1 * (1 - b + b * length_ratio)
                score += (
                    self.inverse_document_frequency.get(term, 0)
                    * numerator
                    / denominator
                )
            scores.append(score)
        return scores

    def _dense(self, query: str) -> list[float]:
        query_tfidf = self.vectorizer.transform([query])
        dense_query = normalize(self.svd.transform(query_tfidf))[0]
        return (self.dense_documents @ dense_query).tolist()

    def search(self, query: str, *, limit: int = 5) -> list[dict[str, object]]:
        bm25_scores = self._bm25(query)
        dense_scores = self._dense(query)
        bm25_rank = sorted(
            range(len(self.documents)),
            key=lambda index: (-bm25_scores[index], self.documents[index].document_id),
        )
        dense_rank = sorted(
            range(len(self.documents)),
            key=lambda index: (-dense_scores[index], self.documents[index].document_id),
        )
        fused: Counter[int] = Counter()
        for ranking in (bm25_rank, dense_rank):
            for rank, index in enumerate(ranking, start=1):
                fused[index] += 1 / (60 + rank)
        ranked = sorted(
            fused,
            key=lambda index: (-fused[index], self.documents[index].document_id),
        )
        return [
            {
                "documentId": self.documents[index].document_id,
                "title": self.documents[index].title,
                "description": self.documents[index].variable.get("description"),
                "variable": self.documents[index].variable,
                "scores": {
                    "rrf": round(fused[index], 6),
                    "bm25": round(bm25_scores[index], 6),
                    "dense": round(dense_scores[index], 6),
                },
            }
            for index in ranked[:limit]
        ]

    def export_dense_index(self, output: Path) -> None:
        output.parent.mkdir(parents=True, exist_ok=True)
        table = pa.table(
            {
                "document_id": [
                    document.document_id for document in self.documents
                ],
                "embedding": [
                    vector.astype(np.float32).tolist()
                    for vector in self.dense_documents
                ],
                "method": [
                    "tfidf_truncated_svd_v1" for _ in self.documents
                ],
            }
        )
        pq.write_table(table, output, compression="zstd")
