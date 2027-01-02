"""A read-only Git server over HTTPS on 127.0.0.1:8443, for the checks here:
git-server.py FOLDER CERTIFICATE KEY serves FOLDER/<name>.git."""
import gzip, os, re, ssl, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

folder, certificate, key = sys.argv[1:]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, kind, head, options, body=None):
        name = re.match(r"/([a-z]+\.git)/", self.path)
        if not name:
            return self.send_error(404)
        out = head + subprocess.run(
            ["git", "upload-pack", "--stateless-rpc", *options, os.path.join(folder, name[1])],
            input=body,
            stdout=subprocess.PIPE,
            env={**os.environ, "GIT_PROTOCOL": self.headers.get("Git-Protocol", "")},
        ).stdout
        self.send_response(200)
        self.send_header("Content-Type", f"application/x-git-upload-pack-{kind}")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_GET(self):
        self.reply("advertisement", b"001e# service=git-upload-pack\n0000", ["--advertise-refs"])

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        self.reply("result", b"", [], body)


server = ThreadingHTTPServer(("127.0.0.1", 8443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(certificate, key)
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
