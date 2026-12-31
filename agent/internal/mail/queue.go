package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
	"time"
)

// Queued is a message that still waits for some of its receivers.
type Queued struct {
	ID      string    `json:"id"`
	From    string    `json:"from"`
	Created string    `json:"created"`
	Next    string    `json:"next"`
	Size    int64     `json:"size"`
	To      []Waiting `json:"to"`
	// More counts receivers left out of To.
	More int `json:"more"`
}

// Waiting is one receiver of a queued message.
type Waiting struct {
	Address string `json:"address"`
	// Status is "waiting", "delivered", "retrying" or "failed".
	Status string `json:"status"`
	Tries  int    `json:"tries"`
	// Detail is what the other server said, or why it was not reached.
	Detail string `json:"detail,omitempty"`
}

// Queue is what the panel shows about outgoing mail.
type Queue struct {
	Total    int       `json:"total"`
	Messages []Queued  `json:"messages"`
	Failures []Failure `json:"failures"`
}

const (
	shownMessages  = 100
	shownReceivers = 5
	shownFailures  = 100
	// maxQueueJSON keeps the answer under what the panel takes.
	maxQueueJSON = 100 << 10
	// maxBulk bounds one retry or delete by sender.
	maxBulk = 10_000
)

var queueID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func num(o object, key string) int64 {
	f, _ := o[key].(float64)
	return int64(f)
}

// answer is the readable part of a delivery status.
func answer(st object) string {
	host, text := str(st, "responseHostname"), str(st, "responseMessage")
	if text == "" {
		text = str(st, "errorMessage")
	}
	if text == "" {
		text = str(st, "errorType")
	}
	if code := num(st, "responseCode"); code > 0 {
		text = strings.TrimSpace(fmt.Sprintf("%d %s %s", code, str(st, "responseEnhanced"), text))
	}
	if host != "" && text != "" {
		text = host + ": " + text
	}
	return clip(text)
}

func queued(o object) Queued {
	q := Queued{ID: str(o, "id"), From: str(o, "returnPath"), Created: str(o, "createdAt"), Next: str(o, "nextRetry"),
		Size: num(o, "size"), To: []Waiting{}}
	all, _ := o["recipients"].(object)
	for addr, v := range all {
		r, _ := v.(object)
		st, _ := r["status"].(object)
		w := Waiting{Address: addr, Status: "waiting", Tries: int(num(r, "retryCount"))}
		switch str(st, "@type") {
		case "Completed":
			w.Status = "delivered"
		case "TemporaryFailure":
			w.Status, w.Detail = "retrying", answer(st)
		case "PermanentFailure":
			w.Status, w.Detail = "failed", answer(st)
		}
		q.To = append(q.To, w)
	}
	rank := map[string]int{"retrying": 0, "waiting": 1, "failed": 2, "delivered": 3}
	slices.SortFunc(q.To, func(a, b Waiting) int {
		if d := rank[a.Status] - rank[b.Status]; d != 0 {
			return d
		}
		return strings.Compare(a.Address, b.Address)
	})
	if len(q.To) > shownReceivers {
		q.More = len(q.To) - shownReceivers
		q.To = q.To[:shownReceivers]
	}
	return q
}

// Queue lists messages that wait and the latest that were refused.
func (m *Manager) Queue(ctx context.Context) (*Queue, error) {
	a, _, err := m.open()
	if err != nil {
		return nil, err
	}
	var q struct {
		IDs   []string `json:"ids"`
		Total int      `json:"total"`
	}
	if err := a.call(ctx, "x:QueuedMessage/query", object{"calculateTotal": true, "limit": shownMessages}, &q); err != nil {
		return nil, err
	}
	out := &Queue{Total: q.Total, Messages: []Queued{}, Failures: m.failures()}
	if len(out.Failures) > shownFailures {
		out.Failures = out.Failures[:shownFailures]
	}
	if len(q.IDs) > 0 {
		list, err := a.get(ctx, "QueuedMessage", q.IDs, "returnPath", "createdAt", "nextRetry", "size", "recipients")
		if err != nil {
			return nil, err
		}
		for _, o := range list {
			out.Messages = append(out.Messages, queued(o))
		}
	}
	slices.SortFunc(out.Messages, func(a, b Queued) int { return strings.Compare(b.Created, a.Created) })
	for {
		raw, err := json.Marshal(out)
		if err != nil {
			return nil, err
		}
		if len(raw) <= maxQueueJSON {
			return out, nil
		}
		if len(out.Messages) > len(out.Failures) {
			out.Messages = out.Messages[:len(out.Messages)*3/4]
		} else {
			out.Failures = out.Failures[:len(out.Failures)*3/4]
		}
	}
}

// QueueChange tries messages again now, or deletes them.
type QueueChange struct {
	// Action is "retry" or "delete".
	Action string   `json:"action"`
	IDs    []string `json:"ids,omitempty"`
	// Sender picks everything from one address instead.
	Sender string `json:"sender,omitempty"`
}

// ChangeQueue applies a change and says how many messages it touched.
// Messages that left the queue meanwhile are not an error.
func (m *Manager) ChangeQueue(ctx context.Context, c QueueChange, log io.Writer) (map[string]any, error) {
	if c.Action != "retry" && c.Action != "delete" {
		return nil, errors.New("unknown action")
	}
	if (len(c.IDs) == 0) == (c.Sender == "") || len(c.IDs) > shownMessages {
		return nil, errors.New("name some messages or a sender")
	}
	for _, id := range c.IDs {
		if !queueID.MatchString(id) {
			return nil, fmt.Errorf("invalid message %q", id)
		}
	}
	if c.Sender != "" && (!strings.Contains(c.Sender, "@") || !validSender(c.Sender)) {
		return nil, fmt.Errorf("invalid sender %q", c.Sender)
	}
	a, _, err := m.open()
	if err != nil {
		return nil, err
	}
	ids := c.IDs
	if c.Sender != "" {
		if ids, err = m.queuedFrom(ctx, a, c.Sender); err != nil {
			return nil, err
		}
	}
	n := 0
	for part := range slices.Chunk(ids, 100) {
		var r struct {
			Updated   map[string]any `json:"updated"`
			Destroyed []string       `json:"destroyed"`
		}
		args := object{"destroy": part}
		if c.Action == "retry" {
			up := object{}
			for _, id := range part {
				up[id] = object{"nextRetry": time.Now().UTC().Format(time.RFC3339)}
			}
			args = object{"update": up}
		}
		if err := a.call(ctx, "x:QueuedMessage/set", args, &r); err != nil {
			return nil, err
		}
		n += len(r.Updated) + len(r.Destroyed)
	}
	verb := "Trying again now: "
	if c.Action == "delete" {
		verb = "Deleted: "
	}
	fmt.Fprintf(log, "%s%s\n", verb, plural(n, "message"))
	return map[string]any{"changed": n}, nil
}

func (m *Manager) queuedFrom(ctx context.Context, a *api, sender string) ([]string, error) {
	var ids []string
	for pos := 0; pos < maxBulk; pos += 250 {
		var q struct {
			IDs []string `json:"ids"`
		}
		if err := a.call(ctx, "x:QueuedMessage/query", object{"position": pos, "limit": 250,
			"filter": object{"returnPath": sender}}, &q); err != nil {
			return nil, err
		}
		if len(q.IDs) == 0 {
			break
		}
		// The filter may match part of an address: check each one.
		list, err := a.get(ctx, "QueuedMessage", q.IDs, "returnPath")
		if err != nil {
			return nil, err
		}
		for _, o := range list {
			if strings.EqualFold(str(o, "returnPath"), sender) {
				ids = append(ids, str(o, "id"))
			}
		}
		if len(q.IDs) < 250 {
			break
		}
	}
	return ids, nil
}
