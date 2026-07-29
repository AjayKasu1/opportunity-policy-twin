from __future__ import annotations

import hashlib
import json
import ssl
import urllib.request
from pathlib import Path

import certifi


def _digest(path: Path) -> str:
    hasher = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def download_sources(manifest_path: Path, raw_dir: Path) -> list[dict[str, object]]:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    raw_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict[str, object]] = []
    for source in manifest["sources"]:
        destination = raw_dir / source["filename"]
        expected = source["sha256"]
        if destination.exists() and _digest(destination) == expected:
            results.append({"name": source["name"], "status": "verified"})
            continue
        temporary = destination.with_suffix(destination.suffix + ".part")
        request = urllib.request.Request(
            source["url"],
            headers={"User-Agent": "OpportunityDataEngine/1.0"},
        )
        tls_context = ssl.create_default_context(cafile=certifi.where())
        with urllib.request.urlopen(
            request,
            timeout=120,
            context=tls_context,
        ) as response:
            with temporary.open("wb") as handle:
                while chunk := response.read(1024 * 1024):
                    handle.write(chunk)
        observed = _digest(temporary)
        if observed != expected:
            temporary.unlink(missing_ok=True)
            raise ValueError(
                f"checksum mismatch for {source['name']}: "
                f"expected {expected}, observed {observed}"
            )
        temporary.replace(destination)
        results.append({"name": source["name"], "status": "downloaded"})
    return results
