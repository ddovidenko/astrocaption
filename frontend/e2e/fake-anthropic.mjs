// A fake api.anthropic.com for the browser suite, so no spec ever reaches Anthropic or spends
// money (CLAUDE.md). Standard library only; started by Playwright's webServer, and the app
// under test is pointed at it with ANTHROPIC_BASE_URL.
//
// It serves a model list and, for POST /v1/messages, one of two streams built from real
// recorded answers (`make ai-stream-fixtures`): the one with web search when the request
// carries a web search tool, the plain one otherwise. The recorded answers are about the
// Pleiades, and the app rejects an answer that leaves out most of a photo's labels, so the
// fake adds one closing section to the stream that names every label the request listed
// ("- NAME (kind; where…" lines of its text): the answer is then complete for any photo. Unlike the fake nova it checks what it
// is sent, as far as the real API would refuse it: a missing or wrong key, no
// `anthropic-version`, a body without a model, messages or `stream: true`.
//
// Everything under `/_fake/` is the fake's own control surface, never Anthropic:
// `POST /_fake/mode` with {"messages": "success"|"refuse_key"} ('refuse_key' answers every
// /v1/ request 401, as a revoked key would); `GET /_fake/state` reports the mode, how many
// messages requests were answered with a stream, and what the last of them asked for;
// `POST /_fake/text` with {"text": "…"} answers every messages request from then on with that
// Markdown in place of the recorded answer's (the README screenshots' text about the photo they
// show, #431), still closed by the labels; `POST /_fake/reset` puts all of that back.
//
//   FAKE_ANTHROPIC_PORT   default 8902
//   FAKE_ANTHROPIC_HOST   default 127.0.0.1 (0.0.0.0 in CI so a container can reach it)
//   AI_FIXTURES           default ../backend/tests/fixtures/ai relative to this file
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const fixtures = process.env.AI_FIXTURES ?? join(here, '..', '..', 'backend', 'tests', 'fixtures', 'ai')

/** The key the browser suite saves on the config page. This SDK sends it as a bearer token. */
export const KEY = 'fixture-claude-key'

// The Models API's entries, with the fields the app decides by: only a current model that
// reads pictures is offered, and one that cannot search the web gets a note.
const yes = { supported: true }
const model = (id, display_name, created_at) => ({
  type: 'model',
  id,
  display_name,
  created_at,
  lifecycle: 'active',
  max_input_tokens: 1_000_000,
  max_tokens: 128_000,
  deprecated_at: null,
  retires_at: null,
  capabilities: {
    image_input: yes,
    citations: yes,
    // The writer sends `output_config.effort`, and the app offers only models that take it.
    effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: yes, max: yes },
    server_tools: { supported: true, web_search: yes },
  },
})
const MODELS = [
  model('claude-sonnet-5-6', 'Claude Sonnet 5.6', '2026-10-01T00:00:00Z'),
  model('claude-haiku-5-5', 'Claude Haiku 5.5', '2026-09-01T00:00:00Z'),
]
const MODES = ['success', 'refuse_key']

const error = (status, type, message) => ({ status, type: 'application/json', body: JSON.stringify({ type: 'error', error: { type, message } }) })
const ok = (body) => ({ status: 200, type: 'application/json', body: JSON.stringify(body) })
const REFUSED = error(401, 'authentication_error', 'invalid API key')

/** Loads the streams once, so a missing fixture fails at start with a plain message. */
function loadStreams() {
  const read = (name) => {
    const path = join(fixtures, name)
    try {
      return readFileSync(path)
    } catch (err) {
      throw new Error(`fake anthropic: cannot read ${path} (${err.code}); run \`make ai-stream-fixtures\`, or set AI_FIXTURES`, { cause: err })
    }
  }
  return { search: read('stream-overview-search.sse'), plain: read('stream-overview-plain.sse') }
}

/** The label names a request lists, as `facts_text` in backend/app/ai/facts.py writes them. */
function labelsOf(asked) {
  const names = []
  for (const message of asked.messages) {
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== 'text' || typeof part.text !== 'string') continue
      for (const line of part.text.split('\n')) {
        // Greedy up to the bracket that opens "(kind; where of the frame": a name may hold brackets.
        const hit = /^- (.+) \([^();]+; [^();]+ of the frame/.exec(line)
        if (hit) names.push(hit[1])
      }
    }
  }
  return names
}

const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`

/** The recorded stream with one more text block before its end, naming `names`. */
function withLabels(stream, names) {
  if (names.length === 0) return stream
  const whole = stream.toString('utf8')
  const end = whole.indexOf('event: message_delta')
  const index = whole.split('event: content_block_start').length - 1
  const text = `\n\n## Labelled in this frame\n\n${names.map((n) => `- ${n}`).join('\n')}\n`
  const added =
    event({ type: 'content_block_start', index, content_block: { type: 'text', text: '', citations: null } }) +
    event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } }) +
    event({ type: 'content_block_stop', index })
  return Buffer.from(whole.slice(0, end) + added + whole.slice(end), 'utf8')
}

/** The plain recorded stream with its answer's text replaced by `text`: the start, the usage and
 *  the thinking block are the recording's, and the one text block after them is new. */
function withText(stream, text) {
  const whole = stream.toString('utf8')
  const mark = 'event: content_block_start'
  const second = whole.indexOf(mark, whole.indexOf(mark) + mark.length)
  const end = whole.indexOf('event: message_delta')
  const added =
    event({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '', citations: null } }) +
    event({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }) +
    event({ type: 'content_block_stop', index: 1 })
  return Buffer.from(whole.slice(0, second) + added + whole.slice(end), 'utf8')
}

/** Starts the fake. Resolves with the listening server; rejects when a fixture is missing. */
export async function start({ port, host, quiet = false }) {
  const streams = loadStreams()
  const log = quiet ? () => {} : console.log
  let mode = 'success'
  let messages = 0
  let last = null
  let text = null
  const state = () => ok({ mode, messages, last })

  function control(method, path, body) {
    if ((method === 'GET' || method === 'HEAD') && path === '/_fake/state') return state()
    if (method === 'POST' && path === '/_fake/reset') {
      mode = 'success'
      messages = 0
      last = null
      text = null
      return state()
    }
    if (method === 'POST' && path === '/_fake/text') {
      let wanted
      try {
        wanted = JSON.parse(body).text
      } catch {
        wanted = undefined
      }
      if (typeof wanted !== 'string' || wanted.trim() === '') return error(400, 'invalid_request_error', 'text must be a string with something in it')
      text = wanted
      return state()
    }
    if (method === 'POST' && path === '/_fake/mode') {
      let wanted
      try {
        wanted = JSON.parse(body).messages
      } catch {
        wanted = undefined
      }
      if (!MODES.includes(wanted)) return error(400, 'invalid_request_error', 'unknown mode')
      mode = wanted
      return state()
    }
    return error(404, 'not_found_error', 'no such fake control endpoint')
  }

  function api(method, path, headers, body) {
    if (mode === 'refuse_key' || headers.authorization !== `Bearer ${KEY}`) return REFUSED
    // As the real API: a version header that is not a dated version is a bad request (#392).
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(headers['anthropic-version'] ?? ''))) {
      return error(400, 'invalid_request_error', 'anthropic-version: not a valid version')
    }
    if (method === 'GET' && path === '/v1/models') {
      return ok({ data: MODELS, has_more: false, first_id: MODELS[0].id, last_id: MODELS[MODELS.length - 1].id })
    }
    if (method === 'POST' && path === '/v1/messages') {
      let asked
      try {
        asked = JSON.parse(body)
      } catch {
        asked = null
      }
      const sound =
        asked !== null &&
        typeof asked === 'object' &&
        typeof asked.model === 'string' &&
        Array.isArray(asked.messages) &&
        asked.messages.length > 0 &&
        Number.isInteger(asked.max_tokens) &&
        asked.max_tokens > 0 &&
        asked.stream === true
      if (!sound) return error(400, 'invalid_request_error', 'the fake needs a model, messages, max_tokens and stream: true')
      // A model the key does not have is not found, as with the real API.
      if (!MODELS.some((m) => m.id === asked.model)) return error(404, 'not_found_error', `model: ${asked.model}`)
      const webSearch = Array.isArray(asked.tools) && asked.tools.some((t) => String(t?.type).startsWith('web_search'))
      const hasImage = asked.messages.some((m) => Array.isArray(m.content) && m.content.some((part) => part?.type === 'image'))
      messages += 1
      const labels = labelsOf(asked)
      last = { model: asked.model, web_search: webSearch, has_image: hasImage, labels: labels.length }
      const stream = text !== null ? withText(streams.plain, text) : webSearch ? streams.search : streams.plain
      return { status: 200, type: 'text/event-stream', body: withLabels(stream, labels) }
    }
    return error(404, 'not_found_error', 'not served by the fake')
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake-anthropic')
    const method = req.method ?? 'GET'
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('error', (err) => {
      console.error(`fake anthropic: ${method} ${url.pathname} aborted (${err.message})`)
      res.destroy()
    })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      let answer
      if ((method === 'GET' || method === 'HEAD') && url.pathname === '/') answer = ok({ ok: true })
      else if (url.pathname.startsWith('/_fake/')) answer = control(method, url.pathname, body)
      else answer = api(method, url.pathname, req.headers, body)
      // The path only: a request's headers hold the key, and its body the photo.
      log(`${method} ${url.pathname} -> ${answer.status}`)
      res.writeHead(answer.status, { 'content-type': answer.type })
      res.end(method === 'HEAD' ? undefined : answer.body)
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve(server))
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.FAKE_ANTHROPIC_PORT ?? 8902)
  const host = process.env.FAKE_ANTHROPIC_HOST ?? '127.0.0.1'
  start({ port, host }).then(
    () => console.log(`fake anthropic listening on http://${host}:${port} (fixtures: ${fixtures})`),
    (err) => {
      console.error(
        err.code === 'EADDRINUSE'
          ? `fake anthropic: port ${port} on ${host} is already in use; stop the other process or set FAKE_ANTHROPIC_PORT`
          : err.message.startsWith('fake anthropic') ? err.message : `fake anthropic: ${err.message}`,
      )
      process.exit(2)
    },
  )
}
