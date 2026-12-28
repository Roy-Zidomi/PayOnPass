"""Reads task files from public storage by their hash."""

import httpx


class StorageUnavailable(RuntimeError):
    """Nobody knows whether the file exists. Asking again later may help."""


class PublicStorage:
    def __init__(self, url: str) -> None:
        self._http = httpx.Client(base_url=url.rstrip("/") + "/", timeout=60, follow_redirects=False)

    def close(self) -> None:
        self._http.close()

    def artifact(self, sha256: str) -> bytes | None:
        return self._read(f"artifacts/{sha256.removeprefix('0x')}")

    def spec(self, spec_hash: str) -> bytes | None:
        return self._read(f"specs/{spec_hash.removeprefix('0x')}")

    def _read(self, path: str) -> bytes | None:
        """``None`` only if the storage says that the file does not exist."""
        try:
            response = self._http.get(path)
        except httpx.HTTPError as error:
            raise StorageUnavailable(str(error) or type(error).__name__) from error
        if response.status_code == 404:
            return None
        if response.status_code != 200:
            raise StorageUnavailable(f"status {response.status_code}")
        return response.content
