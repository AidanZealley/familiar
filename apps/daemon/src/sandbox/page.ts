/** The mock home's page: take it offline, change entities, send to webhooks. */
export const HOME_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sandbox home</title>
<style>
  :root { color-scheme: light dark; font: 14px/1.4 system-ui, sans-serif; }
  body { margin: 0 auto; padding: 16px; max-width: 760px; }
  h2 { font-size: 15px; margin: 24px 0 8px; }
  input, select, textarea, button { font: inherit; border-radius: 0; }
  input[type=search] { width: 100%; box-sizing: border-box; padding: 6px; }
  .row { display: flex; gap: 8px; align-items: center; padding: 4px 0;
    border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent); }
  .row .id { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .row .area { opacity: .6; width: 96px; flex: none; }
  .row input, .row select { width: 128px; flex: none; }
  .webhook { margin-bottom: 16px; }
  .webhook button { margin: 4px 8px 4px 0; }
  .webhook textarea { width: 100%; box-sizing: border-box; height: 64px; }
  #status { min-height: 1.4em; opacity: .7; }
</style>
</head>
<body>
<h1>Sandbox home</h1>
<label><input type="checkbox" id="online"> Online (off: its tools fail and it sends no changes)</label>
<p id="status"></p>
<h2>Other webhooks</h2>
<div id="webhooks"></div>
<h2>Entities</h2>
<input type="search" id="filter" placeholder="Filter by ID, area or state">
<div id="entities"></div>
<script>
const $ = (id) => document.getElementById(id)
const say = (text) => { $('status').textContent = text }
const post = (path, body) => fetch(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})
let entities = []

function showEntities() {
  const words = $('filter').value.toLowerCase()
  $('entities').replaceChildren(...entities
    .filter((e) => [e.entity_id, e.area, e.state].join(' ').toLowerCase().includes(words))
    .map((e) => {
      const row = document.createElement('div')
      row.className = 'row'
      row.innerHTML = '<span class="area"></span><span class="id"></span>'
      row.querySelector('.area').textContent = e.area
      row.querySelector('.id').textContent = e.entity_id + (e.unit ? ' (' + e.unit + ')' : '')
      const choices = e.options ?? (/^(binary_sensor|switch|light)\\./.test(e.entity_id) ? ['on', 'off'] : null)
      const field = document.createElement(choices ? 'select' : 'input')
      if (choices) field.append(...choices.map((value) => new Option(value, value)))
      field.value = e.state
      field.onchange = async () => {
        const response = await post('/entities', { entity_id: e.entity_id, state: field.value })
        e.state = field.value
        say(response.ok ? e.entity_id + ' is ' + field.value : 'Not changed.')
      }
      row.append(field)
      return row
    }))
}

async function sendTo(webhook, what, text) {
  try { JSON.parse(text) } catch { return say('That is not JSON.') }
  const response = await fetch('/send/' + encodeURIComponent(webhook.token), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text,
  })
  say(response.ok
    ? new Date().toLocaleTimeString() + ': ' + webhook.name + ', ' + what + ' sent.'
    : 'Not sent: ' + response.status)
}

function button(label, onclick) {
  return Object.assign(document.createElement('button'), { textContent: label, onclick })
}

function showWebhooks(webhooks) {
  $('webhooks').replaceChildren(...(webhooks.length ? webhooks.map((webhook) => {
    const box = document.createElement('div')
    box.className = 'webhook'
    box.innerHTML = '<strong></strong><div></div><textarea></textarea>'
    box.querySelector('strong').textContent = webhook.name
    const messages = Object.entries(webhook.messages)
    box.querySelector('div').append(...messages.map(([label, message]) =>
      button(label, () => sendTo(webhook, label, JSON.stringify(message)))))
    const field = box.querySelector('textarea')
    field.value = JSON.stringify(messages[0]?.[1] ?? { hello: 'there' })
    box.append(button('Send this', () => sendTo(webhook, 'message', field.value)))
    return box
  }) : [Object.assign(document.createElement('p'), { textContent: 'None, or the daemon is not running.' })]))
}

async function load() {
  const state = await (await fetch('/state')).json()
  $('online').checked = state.online
  entities = state.entities
  showEntities()
  showWebhooks(state.webhooks)
}
$('online').onchange = async () => {
  await post('/online', { online: $('online').checked })
  say($('online').checked ? 'Online.' : 'Offline: tools fail and nothing is sent until it is back.')
}
$('filter').oninput = showEntities
load()
</script>
</body>
</html>
`
