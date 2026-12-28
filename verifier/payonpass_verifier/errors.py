class NotYet(RuntimeError):
    """There is no vote to cast now. Trying again later may help."""


class StorageUnavailable(NotYet):
    """Nobody knows whether the file exists. A verifier waits instead of voting."""
