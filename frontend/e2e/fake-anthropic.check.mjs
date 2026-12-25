// Checks of the fake Anthropic itself (`npm run test:fakes`, part of `make test`). Not a
// Playwright spec and not a vitest file, hence the name: a fake that accepted what the real
// API refuses would let a broken client pass the browser suite.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { start } from './fake-anthropic.mjs'

const KEY = { authorization: 'Bearer fixture-claude-key', 'anthropic-version': '2023-06-01' }
let server
let base

before(async () => {
  server = await start({ port: 0, host: '127.0.0.1', quiet: true })
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server.close())

const post = (path, body, headers = KEY) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const ask = (extra = {}) => ({ model: 'claude-sonnet-5-6', stream: true, messages: [{ role: 'user', content: 'hi' }], ...extra })
const state = async () => (await fetch(`${base}/_fake/state`)).json()

test('the model list needs the key', async () => {
  const ok = await fetch(`${base}/v1/models?limit=1000`, { headers: KEY })
  assert.equal(ok.status, 200)
  const body = await ok.json()
  assert.deepEqual(body.data.map((m) => m.id), ['claude-sonnet-5-6', 'claude-haiku-5-5'])
  assert.equal(body.has_more, false)

  for (const headers of [{}, { 'anthropic-version': '2023-06-01' }, { authorization: 'Bearer other', 'anthropic-version': '2023-06-01' }, { authorization: KEY.authorization }]) {
    const refused = await fetch(`${base}/v1/models`, { headers })
    assert.equal(refused.status, 401)
    assert.equal((await refused.json()).error.type, 'authentication_error')
  }
})

test('messages streams the search answer when a web search tool is sent, the plain one otherwise', async () => {
  await post('/_fake/reset', {})
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'xx' } }
  const searched = await post('/v1/messages', ask({ tools: [{ type: 'web_search_20260318', name: 'web_search' }], messages: [{ role: 'user', content: [image, { type: 'text', text: 'hi' }] }] }))
  assert.equal(searched.status, 200)
  assert.match(searched.headers.get('content-type'), /^text\/event-stream/)
  const withSearch = await searched.text()
  assert.match(withSearch, /event: message_stop/)
  assert.match(withSearch, /web_search_tool_result/)
  assert.deepEqual((await state()).last, { model: 'claude-sonnet-5-6', web_search: true, has_image: true })

  const plain = await (await post('/v1/messages', ask())).text()
  assert.match(plain, /event: message_stop/)
  assert.doesNotMatch(plain, /web_search/)
  assert.deepEqual(await state(), { mode: 'success', messages: 2, last: { model: 'claude-sonnet-5-6', web_search: false, has_image: false } })
})

test('a request the real API would refuse is refused', async () => {
  await post('/_fake/reset', {})
  for (const body of [ask({ stream: false }), ask({ model: undefined }), ask({ messages: [] }), 'not json']) {
    const res = await post('/v1/messages', body)
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.type, 'invalid_request_error')
  }
  assert.equal((await post('/v1/messages', ask(), {})).status, 401)
  assert.equal((await state()).messages, 0)
})

test('refuse_key refuses everything until reset', async () => {
  assert.equal((await post('/_fake/mode', { messages: 'refuse_key' })).status, 200)
  assert.equal((await post('/v1/messages', ask())).status, 401)
  assert.equal((await fetch(`${base}/v1/models`, { headers: KEY })).status, 401)
  assert.deepEqual(await state(), { mode: 'refuse_key', messages: 0, last: null })
  assert.equal((await post('/_fake/mode', { messages: 'nonsense' })).status, 400)
  assert.equal((await post('/_fake/reset', {})).status, 200)
  assert.equal((await post('/v1/messages', ask())).status, 200)
  assert.equal((await fetch(`${base}/_fake/nothing`)).status, 404)
  assert.equal((await fetch(`${base}/v1/nothing`, { headers: KEY })).status, 404)
})
