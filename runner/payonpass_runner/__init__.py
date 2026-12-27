"""Deterministic test runner.

Everything in this package handles untrusted input: repo files, patches and test output. It never holds a
wallet key or an API key, and repo code only ever runs inside a container without a network.
"""
