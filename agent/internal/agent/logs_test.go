package agent

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

func TestLiveLogBatchesAndFlushesOnClose(t *testing.T) {
	var mu sync.Mutex
	var chunks []string
	l := newLiveLog("job", func(_ context.Context, id, text string) error {
		mu.Lock()
		defer mu.Unlock()
		chunks = append(chunks, text)
		return nil
	}, time.Hour)
	l.Write([]byte("one\n"))
	l.Write([]byte("two\n"))
	big := strings.Repeat("é", maxChunk) // 2 bytes each: must split on rune boundaries
	l.Write([]byte(big))
	l.Close()
	mu.Lock()
	defer mu.Unlock()
	joined := strings.Join(chunks, "")
	if joined != "one\ntwo\n"+big {
		t.Fatalf("lost or reordered output (%d chunks)", len(chunks))
	}
	for _, c := range chunks {
		if len(c) > maxChunk || !utf8.ValidString(c) {
			t.Fatalf("bad chunk: len %d valid %v", len(c), utf8.ValidString(c))
		}
	}
	if !strings.HasPrefix(chunks[0], "one\ntwo\n") {
		t.Error("writes before a flush must be batched together")
	}
}
