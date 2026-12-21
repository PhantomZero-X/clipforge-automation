from __future__ import annotations

from dataclasses import asdict, dataclass, field


@dataclass
class Word:
    word: str
    start: float
    end: float
    probability: float = 1.0

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Segment:
    start: float
    end: float
    text: str
    words: list[Word] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "text": self.text,
            "words": [w.to_dict() for w in self.words],
        }


@dataclass
class Transcript:
    language: str
    duration: float
    segments: list[Segment]
    model: str

    @property
    def words(self) -> list[Word]:
        return [word for segment in self.segments for word in segment.words]

    @property
    def text(self) -> str:
        return " ".join(segment.text.strip() for segment in self.segments).strip()

    def to_dict(self) -> dict:
        return {
            "language": self.language,
            "duration": round(self.duration, 3),
            "model": self.model,
            "text": self.text,
            "segments": [s.to_dict() for s in self.segments],
        }


@dataclass
class ClipCandidate:
    start: float
    end: float
    score: int
    reasons: list[str]
    transcript_excerpt: str
    features: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        return {
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "duration": round(self.end - self.start, 3),
            "score": self.score,
            "reasons": self.reasons,
            "transcript_excerpt": self.transcript_excerpt,
            "features": self.features,
        }
