package agent

import (
	"context"
	"sync"
	"time"
	"unicode/utf8"
)

// maxChunk stays under the panel's 64 KiB limit per log request.
const maxChunk = 60 * 1024

// sender posts one chunk of a job's log.
type sender func(ctx context.Context, jobID, text string) error

// liveLog batches output and sends it about once a second, so a chatty
// build costs one request per second, not one per line.
type liveLog struct {
	jobID string
	send  sender
	every time.Duration

	mu     sync.Mutex
	buf    []byte
	done   chan struct{}
	closed sync.Once
	wg     sync.WaitGroup
}

func newLiveLog(jobID string, send sender, every time.Duration) *liveLog {
	l := &liveLog{jobID: jobID, send: send, every: every, done: make(chan struct{})}
	l.wg.Add(1)
	go l.loop()
	return l
}

func (l *liveLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	l.buf = append(l.buf, p...)
	l.mu.Unlock()
	return len(p), nil
}

func (l *liveLog) loop() {
	defer l.wg.Done()
	t := time.NewTicker(l.every)
	defer t.Stop()
	for {
		select {
		case <-t.C:
			l.flush()
		case <-l.done:
			l.flush()
			return
		}
	}
}

func (l *liveLog) flush() {
	l.mu.Lock()
	data := l.buf
	l.buf = nil
	l.mu.Unlock()
	for len(data) > 0 {
		n := min(len(data), maxChunk)
		// Do not split a UTF-8 character across requests.
		for n < len(data) && n > 0 && !utf8.RuneStart(data[n]) {
			n--
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		// Best effort: a lost chunk only affects the live view.
		_ = l.send(ctx, l.jobID, string(data[:n]))
		cancel()
		data = data[n:]
	}
}

// Close sends what is left and stops the timer.
func (l *liveLog) Close() error {
	l.closed.Do(func() { close(l.done) })
	l.wg.Wait()
	return nil
}
