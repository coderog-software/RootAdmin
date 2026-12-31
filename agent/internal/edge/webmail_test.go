package edge

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestWebmailRoute(t *testing.T) {
	if err := Validate([]Route{{Host: "app.acme.example", Upstream: "127.0.0.1:3000", Webmail: true}}); err == nil {
		t.Error("a project with webmail is accepted")
	}
	show := func(r Route) string {
		b, _ := json.Marshal(proxy(r))
		return string(b)
	}
	r := Route{Host: "mail.acme.example", Mail: true, Webmail: true}
	if err := Validate([]Route{r}); err != nil {
		t.Fatal(err)
	}
	// Without its files or its key there is only the fixed line.
	r.Root = "/opt/rootadmin/webmail/1"
	if s := show(r); !strings.Contains(s, "static_response") || strings.Contains(s, MailAPI) {
		t.Error(s)
	}
	r.MailKey = "secret-key"
	s := show(r)
	for _, want := range []string{MailAPI, `"X-Rootadmin-Key":["secret-key"]`, `"X-Forwarded-For":["{http.request.remote.host}"]`, "connect-src 'self';", r.Root} {
		if !strings.Contains(s, want) {
			t.Errorf("%s is missing in %s", want, s)
		}
	}
	// The panel cannot set them.
	var in Route
	_ = json.Unmarshal([]byte(`{"host":"a.example","mail":true,"webmail":true,"Root":"/etc","MailKey":"x"}`), &in)
	if in.Root != "" || in.MailKey != "" {
		t.Errorf("%+v", in)
	}
}
