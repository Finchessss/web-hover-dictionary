"""Build compact, hash-sharded JSON files from ECDICT's CSV export."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import tempfile
import unicodedata
from contextlib import ExitStack
from pathlib import Path


BUCKET_COUNT = 256
ENTRY_FIELDS = ("word", "phonetic", "translation", "pos", "exchange")
POS_AT_LINE_START = re.compile(r"^\s*([a-z]{1,12}\.)", re.IGNORECASE)


def normalize_word(word: str) -> str:
    return (
        unicodedata.normalize("NFKC", word)
        .lower()
        .replace("’", "'")
        .replace("‘", "'")
        .strip()
    )


def fnv1a_utf8(value: str) -> int:
    result = 0x811C9DC5
    for byte in value.encode("utf-8"):
        result ^= byte
        result = (result * 0x01000193) & 0xFFFFFFFF
    return result


def derive_pos(translation: str) -> str:
    positions: list[str] = []
    for line in translation.splitlines():
        match = POS_AT_LINE_START.match(line)
        if match and match.group(1).lower() not in positions:
            positions.append(match.group(1).lower())
    return "/".join(positions)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build(source_path: Path, output_dir: Path) -> None:
    source_path = source_path.resolve(strict=True)
    output_dir.mkdir(parents=True, exist_ok=True)

    row_count = 0
    derived_pos_count = 0
    bucket_counts = [0] * BUCKET_COUNT

    with tempfile.TemporaryDirectory(prefix="ecdict-build-") as temporary:
        temporary_dir = Path(temporary)
        with ExitStack() as stack:
            writers = [
                stack.enter_context(
                    (temporary_dir / f"{index:02x}.ndjson").open(
                        "w", encoding="utf-8", newline="\n"
                    )
                )
                for index in range(BUCKET_COUNT)
            ]

            with source_path.open("r", encoding="utf-8-sig", newline="") as source:
                reader = csv.DictReader(source)
                missing = set(ENTRY_FIELDS) - set(reader.fieldnames or [])
                if missing:
                    raise ValueError(f"CSV is missing fields: {sorted(missing)}")

                for row in reader:
                    word = (row.get("word") or "").strip()
                    key = normalize_word(word)
                    if not key:
                        continue

                    translation = (row.get("translation") or "").replace("\\r\\n", "\n").replace("\\n", "\n")
                    pos = row.get("pos") or derive_pos(translation)
                    if not row.get("pos") and pos:
                        derived_pos_count += 1

                    entry = [
                        word,
                        row.get("phonetic") or "",
                        translation,
                        pos,
                        row.get("exchange") or "",
                    ]
                    bucket = fnv1a_utf8(key) & (BUCKET_COUNT - 1)
                    writers[bucket].write(
                        json.dumps([key, entry], ensure_ascii=False, separators=(",", ":"))
                        + "\n"
                    )
                    bucket_counts[bucket] += 1
                    row_count += 1

        bucket_sizes: list[int] = []
        for index in range(BUCKET_COUNT):
            data: dict[str, list[str]] = {}
            with (temporary_dir / f"{index:02x}.ndjson").open(
                "r", encoding="utf-8"
            ) as bucket_source:
                for line in bucket_source:
                    key, entry = json.loads(line)
                    if key in data:
                        raise ValueError(f"Duplicate normalized word: {key!r}")
                    data[key] = entry

            destination = output_dir / f"{index:02x}.json"
            with destination.open("w", encoding="utf-8", newline="\n") as output:
                json.dump(
                    data,
                    output,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    sort_keys=True,
                )
            bucket_sizes.append(destination.stat().st_size)

    metadata = {
        "formatVersion": 1,
        "bucketCount": BUCKET_COUNT,
        "entryLayout": list(ENTRY_FIELDS),
        "normalization": "NFKC + lowercase + curly-apostrophe folding + trim",
        "hash": "FNV-1a 32-bit over UTF-8; low 8 bits",
        "sourceFile": source_path.name,
        "sourceBytes": source_path.stat().st_size,
        "sourceSha256": sha256_file(source_path),
        "recordCount": row_count,
        "derivedPosCount": derived_pos_count,
        "bucketRecords": {
            "min": min(bucket_counts),
            "max": max(bucket_counts),
        },
        "bucketBytes": {
            "min": min(bucket_sizes),
            "max": max(bucket_sizes),
            "total": sum(bucket_sizes),
        },
    }
    with (output_dir / "meta.json").open("w", encoding="utf-8", newline="\n") as output:
        json.dump(metadata, output, ensure_ascii=False, indent=2)
        output.write("\n")

    print(json.dumps(metadata, ensure_ascii=False, indent=2))


def parse_args() -> argparse.Namespace:
    project_dir = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "source",
        type=Path,
        help="path to ecdict.csv",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=project_dir / "dictionary",
        help="directory for generated JSON shards",
    )
    return parser.parse_args()


if __name__ == "__main__":
    arguments = parse_args()
    build(arguments.source, arguments.output)
