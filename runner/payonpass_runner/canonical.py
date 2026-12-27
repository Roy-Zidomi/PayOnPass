"""Canonical JSON and the hashes that end up on-chain. Mirrors packages/shared/src/canonical.ts."""

import hashlib
from typing import Any

import rfc8785
from Crypto.Hash import keccak


def canonical_json(value: Any) -> bytes:
    return rfc8785.dumps(value)


def keccak256(data: bytes) -> str:
    return "0x" + keccak.new(digest_bits=256, data=data).hexdigest()


def sha256(data: bytes) -> str:
    return "0x" + hashlib.sha256(data).hexdigest()


def spec_hash(spec: Any) -> str:
    """Hash written into the job description on-chain (PRD 8.1)."""
    return keccak256(canonical_json(spec))


def result_hash(evidence: Any) -> str:
    """Hash a verifier votes for. It is also the content address of the evidence file."""
    return sha256(canonical_json(evidence))
