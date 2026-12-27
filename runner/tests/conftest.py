import pytest

from samples import SampleTask


@pytest.fixture
def cart() -> SampleTask:
    return SampleTask("cart-discount")
