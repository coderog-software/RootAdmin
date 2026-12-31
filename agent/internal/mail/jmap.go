package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// object is one engine object, as the engine's JSON API sends it.
type object = map[string]any

// api talks to the mail engine's management API on loopback.
type api struct {
	url, user, secret string
	// account is whose objects to work on, for kinds every mailbox has.
	account string
	client  *http.Client
}

// of returns the same API for one mailbox's own objects, such as its rules.
func (a *api) of(account string) *api {
	b := *a
	b.account = account
	return &b
}

func newAPI(addr, user, secret string) *api {
	return &api{
		url:    "http://" + addr + "/jmap/",
		user:   user,
		secret: secret,
		client: &http.Client{
			Timeout:   30 * time.Second,
			Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true},
		},
	}
}

const maxAnswer = 32 << 20

// call runs one method and decodes its answer into out.
func (a *api) call(ctx context.Context, method string, args object, out any) error {
	if a.account != "" {
		args["accountId"] = a.account
	}
	body, err := json.Marshal(object{
		"using":       []string{"urn:ietf:params:jmap:core", "urn:ietf:params:jmap:sieve", "urn:stalwart:jmap"},
		"methodCalls": []any{[]any{method, args, "0"}},
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.SetBasicAuth(a.user, a.secret)
	res, err := a.client.Do(req)
	if err != nil {
		return fmt.Errorf("mail engine unreachable: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxAnswer))
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("mail engine: %s %s: %s", method, res.Status, clip(string(raw)))
	}
	var answer struct {
		MethodResponses []json.RawMessage `json:"methodResponses"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil || len(answer.MethodResponses) == 0 {
		return fmt.Errorf("mail engine: %s: unexpected answer", method)
	}
	var parts []json.RawMessage
	if err := json.Unmarshal(answer.MethodResponses[0], &parts); err != nil || len(parts) < 2 {
		return fmt.Errorf("mail engine: %s: unexpected answer", method)
	}
	var name string
	_ = json.Unmarshal(parts[0], &name)
	if name == "error" {
		return fmt.Errorf("mail engine: %s: %s", method, clip(string(parts[1])))
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(parts[1], out)
}

// find returns the objects of a type that match a filter, all of them.
func (a *api) find(ctx context.Context, kind string, filter object, props ...string) ([]object, error) {
	const page = 250
	var all []object
	for pos := 0; ; pos += page {
		var q struct {
			IDs []string `json:"ids"`
		}
		args := object{"position": pos, "limit": page}
		if len(filter) > 0 {
			args["filter"] = filter
		}
		if err := a.call(ctx, "x:"+kind+"/query", args, &q); err != nil {
			return nil, err
		}
		if len(q.IDs) == 0 {
			return all, nil
		}
		list, err := a.get(ctx, kind, q.IDs, props...)
		if err != nil {
			return nil, err
		}
		all = append(all, list...)
		if len(q.IDs) < page {
			return all, nil
		}
	}
}

// get reads objects by id; nil ids reads all (small collections only).
func (a *api) get(ctx context.Context, kind string, ids []string, props ...string) ([]object, error) {
	var g struct {
		List []object `json:"list"`
	}
	args := object{"ids": ids}
	if len(props) > 0 {
		args["properties"] = append(props, "id")
	}
	err := a.call(ctx, "x:"+kind+"/get", args, &g)
	return g.List, err
}

func (a *api) singleton(ctx context.Context, kind string) (object, error) {
	l, err := a.get(ctx, kind, []string{"singleton"})
	if err != nil {
		return nil, err
	}
	if len(l) == 0 {
		return nil, fmt.Errorf("mail engine: no %s settings", kind)
	}
	return l[0], nil
}

type setAnswer struct {
	Created      map[string]object `json:"created"`
	NotCreated   map[string]object `json:"notCreated"`
	NotUpdated   map[string]object `json:"notUpdated"`
	NotDestroyed map[string]object `json:"notDestroyed"`
}

func refusal(kind string, m map[string]object) error {
	for _, e := range m {
		if e["type"] == "primaryKeyViolation" {
			return errTaken
		}
		b, _ := json.Marshal(e)
		return fmt.Errorf("mail engine refused the %s: %s", kind, clip(string(b)))
	}
	return nil
}

// errTaken: the engine already has an object with that name or address.
var errTaken = errors.New("the address is already in use on this server")

func (a *api) create(ctx context.Context, kind string, o object) (string, error) {
	var r setAnswer
	if err := a.call(ctx, "x:"+kind+"/set", object{"create": object{"n": o}}, &r); err != nil {
		return "", err
	}
	if err := refusal(kind, r.NotCreated); err != nil {
		return "", err
	}
	id, _ := r.Created["n"]["id"].(string)
	if id == "" {
		return "", fmt.Errorf("mail engine: %s was not created", kind)
	}
	return id, nil
}

func (a *api) update(ctx context.Context, kind, id string, patch object) error {
	var r setAnswer
	if err := a.call(ctx, "x:"+kind+"/set", object{"update": object{id: patch}}, &r); err != nil {
		return err
	}
	return refusal(kind, r.NotUpdated)
}

func (a *api) destroy(ctx context.Context, kind, id string) error {
	var r setAnswer
	if err := a.call(ctx, "x:"+kind+"/set", object{"destroy": []string{id}}, &r); err != nil {
		return err
	}
	return refusal(kind, r.NotDestroyed)
}

func str(o object, key string) string { s, _ := o[key].(string); return s }

// same reports whether the engine's object already has these values. Only
// the keys in want count, at every level: the engine adds its own defaults.
func same(have, want any) bool {
	h, hok := have.(map[string]any)
	w, wok := want.(map[string]any)
	if hok && wok {
		for k, v := range w {
			if !same(h[k], v) {
				return false
			}
		}
		return true
	}
	a, _ := json.Marshal(have)
	b, _ := json.Marshal(want)
	return bytes.Equal(a, b)
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 400 {
		return s[:400] + "…"
	}
	return s
}
