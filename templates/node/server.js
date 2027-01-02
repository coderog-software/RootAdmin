import { createServer } from 'node:http'

// A dependency-free starter: one page and a health check for RootAdmin.
const port = Number(process.env.PORT) || 3000

const server = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
    return
  }
  res
    .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    .end('<!doctype html><title>Hello</title><h1>Hello from Node.js on RootAdmin</h1>')
})

server.listen(port, () => console.log(`Listening on ${port}`))
process.on('SIGTERM', () => server.close(() => process.exit(0)))
