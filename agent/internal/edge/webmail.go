package edge

// MailAPI is where the mail server's API listens, on this machine only.
const MailAPI = "127.0.0.1:2025"

// webmailPolicy lets the web client talk to its own server only. Pictures in
// messages come from anywhere, but the client asks before it loads them.
const webmailPolicy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; " +
	"worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; media-src 'self' blob:"

// webmail serves the web client's files and passes on only the paths of the
// API that it needs. The engine's own pages, such as its admin, stay closed.
func webmail(root, key string) map[string]any {
	files := func(status any) map[string]any {
		h := map[string]any{
			"handler":     "file_server",
			"root":        root,
			"hide":        []any{".*", "_headers", "_redirects", "*.example", "*.md"},
			"index_names": []any{"index.html"},
		}
		if status != nil {
			h["status_code"] = status
		}
		return h
	}
	headers := func(set map[string]any) map[string]any {
		return map[string]any{"handler": "headers", "response": map[string]any{"set": set, "deferred": true}}
	}
	exists := func(try ...any) map[string]any {
		return map[string]any{"file": map[string]any{"root": root, "try_files": try}}
	}
	rewrite := func(uri string) map[string]any { return map[string]any{"handler": "rewrite", "uri": uri} }
	return map[string]any{
		"handler": "subroute",
		"routes": []any{
			map[string]any{"handle": []any{headers(map[string]any{
				"X-Content-Type-Options":    []any{"nosniff"},
				"X-Frame-Options":           []any{"SAMEORIGIN"},
				"Referrer-Policy":           []any{"no-referrer"},
				"Permissions-Policy":        []any{"camera=(), microphone=(), geolocation=(), payment=()"},
				"Content-Security-Policy":   []any{webmailPolicy},
				"Strict-Transport-Security": []any{"max-age=31536000"},
			})}},
			map[string]any{
				"match": []any{map[string]any{"path": []any{"/.well-known/jmap", "/jmap", "/jmap/*", "/api/auth", "/auth/token", "/auth/register"}}},
				"handle": []any{map[string]any{
					"handler": "reverse_proxy",
					"headers": map[string]any{"request": map[string]any{"set": map[string]any{
						// The visitor's address, whatever the visitor claims:
						// the mail server locks out who guesses passwords.
						"X-Forwarded-For": []any{"{http.request.remote.host}"},
						"X-Rootadmin-Key": []any{key},
					}}},
					"upstreams": []any{map[string]any{"dial": MailAPI}},
				}},
				"terminal": true,
			},
			map[string]any{"handle": []any{map[string]any{
				"handler":   "encode",
				"encodings": map[string]any{"gzip": map[string]any{}, "zstd": map[string]any{}},
				"prefer":    []any{"zstd", "gzip"},
			}}},
			map[string]any{
				"match":  []any{map[string]any{"path": []any{"/_next/static/*"}}},
				"handle": []any{headers(map[string]any{"Cache-Control": []any{"public, max-age=31536000, immutable"}})},
			},
			map[string]any{
				"match":    []any{exists("{http.request.uri.path}", "{http.request.uri.path}/index.html")},
				"handle":   []any{files(nil)},
				"terminal": true,
			},
			// A link to one message, /en/mail/thread/abc, opens its page.
			map[string]any{
				"match": []any{map[string]any{"path_regexp": map[string]any{
					"name": "surface", "pattern": `^/([a-zA-Z-]{2,8})/(mail|calendar|contacts|files|settings)(/.*)?$`}}},
				"handle":   []any{rewrite("/{http.regexp.surface.1}/{http.regexp.surface.2}/index.html"), files(nil)},
				"terminal": true,
			},
			map[string]any{"handle": []any{rewrite("/404.html"), files(404)}},
		},
	}
}
