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
const ask = (extra = {}) => ({ model: 'claude-sonnet-5-6', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }], ...extra })
const state = async () => (await fetch(`${base}/_fake/state`)).json()

test('the model list needs the key', async () => {
  const ok = await fetch(`${base}/v1/models?limit=1000`, { headers: KEY })
  assert.equal(ok.status, 200)
  const body = await ok.json()
  assert.deepEqual(body.data.map((m) => m.id), ['claude-sonnet-5-6', 'claude-haiku-5-5'])
  assert.equal(body.has_more, false)
  // What the app filters on: a current model that reads pictures and takes the writer's effort.
  assert.deepEqual(
    body.data.map((m) => [m.lifecycle, m.capabilities.image_input.supported, m.capabilities.effort.medium.supported]),
    [['active', true, true], ['active', true, true]],
  )
  // The right key with no version header is a bad request, not a refused key.
  const unversioned = await fetch(`${base}/v1/models`, { headers: { authorization: KEY.authorization } })
  assert.equal(unversioned.status, 400)
  assert.equal((await unversioned.json()).error.type, 'invalid_request_error')

  for (const headers of [{}, { 'anthropic-version': '2023-06-01' }, { authorization: 'Bearer other', 'anthropic-version': '2023-06-01' }]) {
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
  assert.deepEqual((await state()).last, { model: 'claude-sonnet-5-6', web_search: true, has_image: true, labels: 0 })

  const plain = await (await post('/v1/messages', ask())).text()
  assert.match(plain, /event: message_stop/)
  assert.doesNotMatch(plain, /web_search/)
  assert.deepEqual(await state(), { mode: 'success', messages: 2, last: { model: 'claude-sonnet-5-6', web_search: false, has_image: false, labels: 0 } })
})

test('the answer names every label the request listed, in one closing block', async () => {
  await post('/_fake/reset', {})
  const bare = await (await post('/v1/messages', ask())).text()
  const text = 'Labelled objects (3):\n- M 42 (nebula; centre of the frame; also catalogued as Orion Nebula)\n- θ1 Ori C (star; top left of the frame)\n- My (odd) name (other; centre of the frame)\nField: 3.9° wide'
  const named = await (await post('/v1/messages', ask({ messages: [{ role: 'user', content: [{ type: 'text', text }] }] }))).text()
  assert.equal((await state()).last.labels, 3)
  const events = (body) => body.split('\n\n').filter(Boolean).map((e) => JSON.parse(e.slice(e.indexOf('data: ') + 6)))
  const [before, after] = [events(bare), events(named)]
  assert.equal(after.length, before.length + 3)
  const added = after.filter((e) => !before.some((b) => JSON.stringify(b) === JSON.stringify(e)))
  assert.deepEqual(added.map((e) => e.type), ['content_block_start', 'content_block_delta', 'content_block_stop'])
  assert.equal(added[1].delta.text, '\n\n## Labelled in this frame\n\n- M 42\n- θ1 Ori C\n- My (odd) name\n')
  // A new index, after every recorded block, and still before the stream's end.
  assert.equal(added[0].index, before.filter((e) => e.type === 'content_block_start').length)
  assert.deepEqual(after.slice(-2).map((e) => e.type), ['message_delta', 'message_stop'])
})

test('a text given to the fake is the answer, with the labels after it, until reset', async () => {
  const listed = { role: 'user', content: [{ type: 'text', text: '- M 42 (nebula; centre of the frame, 1 px)' }] }
  const texts = async () => {
    const body = await (await post('/v1/messages', ask({ messages: [listed], tools: [{ type: 'web_search_20250305' }] }))).text()
    return body
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => JSON.parse(line.slice(6)))
      .filter((e) => e.type === 'content_block_delta' && e.delta.type === 'text_delta')
      .map((e) => e.delta.text)
  }
  for (const bad of [{}, { text: '  ' }, { text: 7 }]) assert.equal((await post('/_fake/text', bad)).status, 400)
  assert.equal((await post('/_fake/text', { text: '## The Sword of Orion\n\nA nebula.' })).status, 200)
  const answer = await texts()
  assert.equal(answer[0], '## The Sword of Orion\n\nA nebula.')
  assert.match(answer[1], /## Labelled in this frame\n\n- M 42\n/)
  assert.equal(answer.length, 2)
  await post('/_fake/reset', {})
  assert.match((await texts()).join(''), /Pleiades/)
  await post('/_fake/reset', {})
})

test('a request the real API would refuse is refused', async () => {
  await post('/_fake/reset', {})
  for (const body of [ask({ stream: false }), ask({ model: undefined }), ask({ messages: [] }), ask({ max_tokens: undefined }), ask({ max_tokens: 0 }), 'not json']) {
    const res = await post('/v1/messages', body)
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.type, 'invalid_request_error')
  }
  assert.equal((await post('/v1/messages', ask(), {})).status, 401)
  // A model the key does not have, and a version header that is no version.
  const unknown = await post('/v1/messages', ask({ model: 'claude-nonesuch-1' }))
  assert.equal(unknown.status, 404)
  assert.equal((await unknown.json()).error.type, 'not_found_error')
  for (const version of ['latest', '']) {
    const res = await post('/v1/messages', ask(), { ...KEY, 'anthropic-version': version })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.type, 'invalid_request_error')
  }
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
