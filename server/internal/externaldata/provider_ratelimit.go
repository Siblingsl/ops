package externaldata

import (
	"sync"
	"time"
)

// Clock 注入时钟，便于测试时间推进。
type Clock func() time.Time

// RateLimiter 最小间隔限速：距上次调用不足 interval 时拒绝；不阻塞等待。
type RateLimiter struct {
	mu       sync.Mutex
	interval time.Duration
	last     time.Time
}

// NewRateLimiter 构造限速器；interval 为两次调用之间的最小间隔。
func NewRateLimiter(interval time.Duration) *RateLimiter {
	return &RateLimiter{interval: interval}
}

// Allow 判断 now 时刻是否允许调用；返回是否放行与需等待时长（不阻塞）。
func (r *RateLimiter) Allow(now time.Time) (bool, time.Duration) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.last.IsZero() {
		r.last = now
		return true, 0
	}
	if elapsed := now.Sub(r.last); elapsed >= r.interval {
		r.last = now
		return true, 0
	} else {
		return false, r.interval - elapsed
	}
}

// CircuitBreaker 连续失败达阈值后打开；冷却期内直接拒绝，冷却后进入半开放探测。
type CircuitBreaker struct {
	mu         sync.Mutex
	threshold  int
	cooldown   time.Duration
	failures   int
	openedAt   time.Time
	halfOpened bool
}

// NewCircuitBreaker 构造熔断器；threshold 为连续失败次数，cooldown 为熔断冷却时长。
func NewCircuitBreaker(threshold int, cooldown time.Duration) *CircuitBreaker {
	return &CircuitBreaker{threshold: threshold, cooldown: cooldown}
}

// Allow 在 now 时刻判断是否放行；熔断冷却后先进入半开放，一次失败重新打开。
func (b *CircuitBreaker) Allow(now time.Time) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.openedAt.IsZero() {
		return nil
	}
	if now.Sub(b.openedAt) < b.cooldown {
		return ErrCircuitOpen
	}
	// 半开放：允许一次探测调用；下一次 Failure 立即重新打开。
	b.halfOpened = true
	b.failures = 0
	b.openedAt = time.Time{}
	return nil
}

// Success 重置失败计数与熔断状态。
func (b *CircuitBreaker) Success() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.failures = 0
	b.openedAt = time.Time{}
	b.halfOpened = false
}

// Failure 记录一次失败；达到阈值或半开放探测失败时重新熔断。
func (b *CircuitBreaker) Failure(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.failures++
	if b.failures >= b.threshold || b.halfOpened {
		b.openedAt = now
		b.halfOpened = false
	}
}
