import { createServer } from 'node:http'
import postgres from 'postgres'

// DATABASE_URL comes from the PostgreSQL add-on linked to this project.
const sql = postgres(process.env.DATABASE_URL, { max: 5 })
const port = Number(process.env.PORT) || 3000

await sql`create table if not exists visits (id serial primary key, at timestamptz not null default now())`

const server = createServer(async (req, res) => {
  try {
    if (req.url === '/health') {
      await sql`select 1`
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
      return
    }
    await sql`insert into visits default values`
    const [{ count }] = await sql`select count(*)::int as count from visits`
    res
      .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(`<!doctype html><title>Hello</title><h1>Hello from Node.js and PostgreSQL</h1><p>Visits: ${count}</p>`)
  } catch (error) {
    console.error(error)
    res.writeHead(500, { 'content-type': 'text/plain' }).end('Database error')
  }
})

server.listen(port, () => console.log(`Listening on ${port}`))
process.on('SIGTERM', () => server.close(() => sql.end().then(() => process.exit(0))))
