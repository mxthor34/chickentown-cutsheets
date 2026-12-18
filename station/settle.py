"""Decide when a scale reading has settled.

A commercial indicator reports its own stability flag; this class waits for a
short window of consistent stable readings before releasing a weight. It is
the software equivalent of watching the digits stop moving.
"""
import statistics
import time
from collections import deque


class StableWeightTracker:
    def __init__(self, samples=4, tolerance_g=2.0, settle_ms=700, max_age_s=10):
        self.samples = max(2, int(samples))
        self.tolerance_g = float(tolerance_g)
        self.settle_ms = float(settle_ms)
        self.max_age_s = float(max_age_s)
        self._readings = deque()
        self._settled = None  # (weight_g, monotonic_time)

    def add(self, sample):
        """Accept a WeightSample; return a settled weight or None."""
        if sample is None:
            return None
        now = time.monotonic()
        if not sample.stable:
            self._readings.clear()
            self._settled = None
            return None

        self._readings.append((now, sample.weight_g))
        while self._readings and now - self._readings[0][0] > self.max_age_s:
            self._readings.popleft()

        if len(self._readings) < self.samples:
            return None

        window = list(self._readings)[-self.samples:]
        weights = [w for _, w in window]
        if max(weights) - min(weights) > self.tolerance_g:
            self._settled = None
            return None
        if (window[-1][0] - window[0][0]) * 1000 < self.settle_ms:
            return None

        value = round(statistics.median(weights), 2)
        self._settled = (value, now)
        return value

    def current(self, max_age_s=10):
        """Last settled weight if still fresh, else None."""
        if not self._settled:
            return None
        value, at = self._settled
        if time.monotonic() - at > max_age_s:
            self._settled = None
            return None
        return value

    def reset(self):
        self._readings.clear()
        self._settled = None
