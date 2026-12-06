package auth

import (
	"sync"
	"time"
)

// RateLimiter implements a per-key sliding-window failure limiter.
type RateLimiter struct {
	mu       sync.Mutex
	maxCount int
	window   time.Duration
	hits     map[string][]time.Time
}

func NewRateLimiter(maxPerWindow int, window time.Duration) *RateLimiter {
	if maxPerWindow <= 0 {
		maxPerWindow = 5
	}
	if window <= 0 {
		window = time.Minute
	}
	return &RateLimiter{
		maxCount: maxPerWindow,
		window:   window,
		hits:     make(map[string][]time.Time),
	}
}

func (rl *RateLimiter) Allow(key string) (bool, time.Duration) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-rl.window)
	list := rl.pruneLocked(key, cutoff)
	if len(list) >= rl.maxCount {
		retryAfter := list[0].Add(rl.window).Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return false, retryAfter
	}
	return true, 0
}

func (rl *RateLimiter) RecordFailure(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	cutoff := now.Add(-rl.window)
	list := rl.pruneLocked(key, cutoff)
	rl.hits[key] = append(list, now)

	// Opportunistic cleanup to keep map bounded.
	if len(rl.hits) > 1024 {
		for k := range rl.hits {
			rl.pruneLocked(k, cutoff)
		}
	}
}

func (rl *RateLimiter) Reset(key string) {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	delete(rl.hits, key)
}

func (rl *RateLimiter) pruneLocked(key string, cutoff time.Time) []time.Time {
	orig := rl.hits[key]
	if len(orig) == 0 {
		return nil
	}
	kept := orig[:0]
	for _, ts := range orig {
		if ts.After(cutoff) {
			kept = append(kept, ts)
		}
	}
	if len(kept) == 0 {
		delete(rl.hits, key)
		return nil
	}
	rl.hits[key] = kept
	return kept
}
