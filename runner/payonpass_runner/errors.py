"""Errors that decide what a caller may do next."""


class SpecError(ValueError):
    """The task specification is not acceptable. Retrying will not help."""


class PatchError(ValueError):
    """The patch cannot be accepted. ``reason`` is the evidence code for it."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


class EnvironmentUnavailable(Exception):
    """The environment is gone for every verifier, for example an image that was deleted (INVALID)."""

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


class InfrastructureError(RuntimeError):
    """This machine has a problem: Docker is down, or the network is. A verifier must retry, not vote."""
