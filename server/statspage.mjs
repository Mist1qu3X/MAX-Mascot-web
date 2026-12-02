/**
 * Страница статистики генераций: GET /stats и выгрузка GET /stats.csv.
 *
 * Простая, без скриптов: сервер рисует HTML из базы на каждый запрос.
 * Время — московское: смотрят люди на мероприятии, а в базе лежит UTC.
 *
 * Вход — своя форма с одним полем пароля (стандартное окно браузера
 * обязательно спрашивает ещё и имя). Пароль — переменная STATS_PASSWORD:
 * в коде его нет, репозиторий публичный. Не задана — страница выключена.
 *
 * После входа браузер получает подписанную куку на 14 дней. Подпись
 * считается от пароля: сменили пароль — все старые входы недействительны,
 * а перезапуск сервера их не сбрасывает.
 */
import { createHmac, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { EVENTS, eventParam } from './events.mjs'

const scryptAsync = promisify(scrypt)
const PASSWORD = process.env.STATS_PASSWORD ?? ''
// Сравниваем не сами строки, а их хэши: так сравнение идёт за одинаковое
// время независимо от того, сколько символов совпало.
const SALT = randomBytes(16)
const EXPECTED = PASSWORD ? scryptSync(PASSWORD, SALT, 32) : null
const SESSION_KEY = PASSWORD ? scryptSync(PASSWORD, 'max-stats-session', 32) : null
const SESSION_DAYS = 14
const COOKIE = 'stats_session'

export function statsPageEnabled() {
  return Boolean(PASSWORD)
}

/** Верный ли пароль. Неверный — с секундной паузой от перебора. */
export async function passwordOk(password) {
  if (!EXPECTED) return false
  const ok = timingSafeEqual(await scryptAsync(String(password ?? ''), SALT, 32), EXPECTED)
  if (!ok) await new Promise((r) => setTimeout(r, 1000))
  return ok
}

const sign = (value) => createHmac('sha256', SESSION_KEY).update(value).digest('base64url')

/** Есть ли у браузера действующий вход. */
export function signedIn(req) {
  if (!SESSION_KEY) return false
  const value = (req.headers.cookie ?? '').split(/;\s*/)
    .find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? ''
  const [expires, signature] = value.split('.')
  if (!expires || !signature || Number(expires) < Date.now()) return false
  const expected = sign(expires)
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
}

/** Кука входа. Secure — когда пришли по https (за Traefik это x-forwarded-proto). */
export function signInCookie(req) {
  const expires = String(Date.now() + SESSION_DAYS * 86_400_000)
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
  return `${COOKIE}=${expires}.${sign(expires)}; Path=/; Max-Age=${SESSION_DAYS * 86_400}; HttpOnly; SameSite=Strict${secure}`
}

export const SIGN_OUT_COOKIE = `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`

const STATUS = {
  success: 'успех',
  cancelled: 'прервана',
  'error:config': 'ошибка: сервис не настроен',
  'error:network': 'ошибка: нет связи',
  'error:policy': 'ошибка: кадр отклонён моделью',
  'error:gesture': 'ошибка: жест на кадре',
  'error:timeout': 'ошибка: не уложились по времени',
  'error:api': 'ошибка: сбой связи с нейросетью',
}

/** Имена моделей — те же, что на экране настройки панели (MODELS в kie.ts). */
const MODEL = {
  'nano-banana-2': 'Nano Banana 2',
  'nano-banana-2-1': 'Nano Banana 2.1',
  'nano-banana-pro': 'Nano Banana Pro',
  'gpt-image-2-image-to-image': 'GPT Image 2',
  'grok-imagine/image-to-image': 'Grok Imagine',
  'seedream/4.5-edit': 'Seedream 4.5',
}
const modelName = (id) => (id ? MODEL[id] ?? id : '—')

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const num = (value) => (value === null || value === undefined ? null : Number(value))
const seconds = (value) => (num(value) === null ? '—' : num(value).toFixed(1).replace('.', ','))

/** Москва — UTC+3 круглый год. */
function msk(date) {
  const iso = new Date(new Date(date).getTime() + 3 * 3600_000).toISOString()
  return { day: iso.slice(0, 10), time: iso.slice(11, 19) }
}

function statusCell(status) {
  const kind = status === 'success' ? 'ok' : status === 'cancelled' ? 'off' : 'bad'
  return `<td class="${kind}">${esc(STATUS[status] ?? status)}</td>`
}

const percent = (part, total) => (total ? ` (${Math.round((100 * part) / total)}%)` : '')

/** Кнопки страницы стикера: как их называют люди и что написано на самой кнопке. */
const BUTTONS = [
  ['save', 'Скачать — «Сохранить картинку»'],
  ['bot', 'Перейти в бота — «Создать стикер»'],
]

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября',
  'ноября', 'декабря']

/** «20–21 ноября 2026» или «30 ноября – 2 декабря 2026». */
function eventDates(event) {
  const [y1, m1, d1] = event.from.split('-').map(Number)
  const [y2, m2, d2] = event.to.split('-').map(Number)
  if (event.from === event.to) return `${d1} ${MONTHS[m1 - 1]} ${y1}`
  if (y1 === y2 && m1 === m2) return `${d1}–${d2} ${MONTHS[m1 - 1]} ${y1}`
  if (y1 === y2) return `${d1} ${MONTHS[m1 - 1]} – ${d2} ${MONTHS[m2 - 1]} ${y1}`
  return `${d1} ${MONTHS[m1 - 1]} ${y1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`
}

/**
 * Переключатель мероприятий — ссылки, страница без скриптов. «Всего времени»
 * здесь нет: страницу отдают заказчику, а там монтаж и тесты (?event=all).
 */
function renderEventNav(event) {
  const items = EVENTS.map((e) => {
    const on = e.id === event?.id
    return `<a href="/stats?event=${esc(eventParam(e))}"${on ? ' class="on" aria-current="page"' : ''}>${esc(e.name)} <small>${esc(eventDates(e))}</small></a>`
  })
  return `<nav class="events" aria-label="Мероприятие">${items.join('')}</nav>`
}

/** Список QR-кодов: номер, когда создан, нажатия и ссылка на его страницу. */
function renderQrList(qr, event) {
  if (!qr) return '<p class="muted">QR-коды сейчас не прочитались — подробности в логе сервера.</p>'
  const total = num(qr.summary.n) ?? 0
  if (total === 0) {
    return event ? '<p class="muted">На этом мероприятии QR-кодов пока нет.</p>'
      : '<p class="muted">Сохранённых QR-кодов пока нет — они появятся с новыми генерациями.</p>'
  }
  const mb = ((num(qr.summary.bytes) ?? 0) / 1024 / 1024).toFixed(1).replace('.', ',')
  const rows = qr.rows.map((r) => {
    const at = msk(r.created_at)
    return `<tr><td class="r">${num(r.n)}</td><td>${at.day}</td><td>${at.time}</td>
<td class="r">${num(r.save_clicks) ?? 0}</td><td class="r">${num(r.bot_clicks) ?? 0}</td>
<td><a href="/stats/qr/${esc(r.id)}?event=${esc(eventParam(event))}">QR и картинка</a></td></tr>`
  }).join('')
  return `<p class="muted">Сохранено: ${total}, картинки занимают ${mb} МБ в базе. Ссылки из QR работают и после
перезапуска сервера.</p>
<div class="scroll"><table><tr><th class="r">№</th><th>дата</th><th>время</th><th class="r">скачать</th>
<th class="r">в бота</th><th></th></tr>${rows}</table></div>`
}

/** Обратно к списку QR-кодов — на то же мероприятие. */
const backToList = (event) => `<a href="/stats?event=${esc(eventParam(event))}#qr">к статистике</a>`

/**
 * Страница одного QR-кода: сам QR, картинка маскота и ссылка — та же, что
 * была на панели. Номер — как в списке, откуда пришли: на мероприятии свой.
 */
export function renderQrPage(qr, link, svg, event = null) {
  const at = msk(qr.created_at)
  const title = `QR-код №${num(qr.n)}`
  return page(title, `<div class="top"><h1>${title}</h1>${backToList(event)}</div>
<p class="muted">${event ? `${esc(event.name)} · ` : ''}${at.day} в ${at.time.slice(0, 5)} по Москве · скачать: ${num(qr.save_clicks) ?? 0} · в бота:
${num(qr.bot_clicks) ?? 0}</p>
<div class="qrview">
<figure><div class="qrcode">${svg ?? '<p class="bad">QR не нарисовался — подробности в логе сервера.</p>'}</div>
<figcaption>Отсканируйте — откроется страница маскота, как с QR на панели</figcaption></figure>
<figure><img class="mascot" src="/i/${esc(qr.id)}" alt="Маскот">
<figcaption>Картинка маскота, ${Math.round((num(qr.size) ?? 0) / 1024)} КБ</figcaption></figure>
</div>
<p class="link"><a href="${esc(link)}">${esc(link)}</a></p>`)
}

export function renderQrMissing(event = null) {
  const reason = event
    ? `Среди QR-кодов мероприятия ${esc(event.name)} такого нет: он сделан в другие дни.`
    : 'Такого QR-кода в базе нет: его картинка не сохранилась или в ссылке ошибка.'
  return page('QR-код не найден', `<div class="top"><h1>QR-код не найден</h1>${backToList(event)}</div>
<p class="muted">${reason}</p>`)
}

/**
 * Нажатия: всего по каждой кнопке. Подсчёт идёт с самого первого нажатия в
 * базе (clicks.since) — раньше нажатия не записывались. На мероприятии это
 * нажатия на его QR-кодах, в том числе в следующие дни.
 */
function renderClicks(clicks, event) {
  if (!clicks) return '<p class="muted">Нажатия сейчас не прочитались — подробности в логе сервера.</p>'
  if (clicks.totals.length === 0) {
    return `<p class="muted">${event ? 'На QR-кодах этого мероприятия нажатий пока не было.' : 'Нажатий пока не было.'}</p>`
  }
  const byButton = new Map(clicks.totals.map((row) => [row.button, row]))
  const rows = BUTTONS.map(([button, label]) => {
    const row = byButton.get(button)
    // Название кнопки переносится: иначе на телефоне числа уезжают за край.
    return `<tr><td class="wrap">${esc(label)}</td><td class="r">${num(row?.clicks) ?? 0}</td></tr>`
  }).join('')
  const since = msk(clicks.since)
  const note = event ? 'Нажатия на QR-кодах этого мероприятия — и в дни стенда, и позже: картинку часто сохраняют назавтра.'
    : `Считаем с ${since.day} в ${since.time.slice(0, 5)}.`
  return `<div class="scroll"><table><tr><th>кнопка</th><th class="r">нажатий</th></tr>${rows}</table></div>
<p class="muted" style="margin-top:8px">${note}</p>`
}

/** Тип устройства — подписи как в админке QR-сервиса. */
const DEVICE = { mobile: 'смартфон', tablet: 'планшет', desktop: 'компьютер', other: 'другое' }

/**
 * Переходы по QR-кодам заказчика (данные — из QR-сервиса, см. qrscans.mjs):
 * итоги по каждому коду, по дням и последние сканирования.
 */
function renderQrScans(scans, event) {
  if (!scans || scans.state === 'off') {
    return `<p class="muted">Не настроено: серверу нужен ключ выгрузки QR-сервиса — переменная
QR_STATS_KEY в Dokploy (общий пароль наших админок, см. qr.alavenir.tech/api/stats/docs).</p>`
  }
  if (scans.state === 'none') {
    return `<p class="muted">${event ? 'У этого мероприятия нет QR-кодов в QR-сервисе.' : 'QR-кодов заказчика сейчас в списке нет.'}</p>`
  }
  if (scans.state === 'error') return `<p class="muted">Переходы сейчас не прочитались: ${esc(scans.message)}.</p>`

  const { codes, links, summary, recent } = scans
  const byCode = new Map(links.map((link) => [link.code.toLowerCase(), link]))
  const perLink = new Map((summary.links ?? []).map((link) => [link.code.toLowerCase(), link]))
  const last = (at) => {
    if (!at) return '—'
    const t = msk(at)
    return `${t.day} ${t.time.slice(0, 5)}`
  }

  // Итоги: порядок — как в списке кодов, а не по числу сканирований.
  const totalRows = codes.map((code) => {
    const link = byCode.get(code.toLowerCase())
    if (!link) return `<tr><td>${esc(code)}</td><td class="wrap muted" colspan="5">нет в QR-сервисе</td></tr>`
    const today = perLink.get(code.toLowerCase())?.totals?.today ?? 0
    const off = link.is_active ? '' : ' <span class="muted">(выключен)</span>'
    return `<tr><td>${esc(link.code)}${off}</td><td class="wrap">${esc(link.title || '—')}</td>
<td class="r">${num(link.scans)}</td><td class="r">${num(link.unique_visitors)}</td><td class="r">${num(today)}</td>
<td>${last(link.last_click_at)}</td></tr>`
  }).join('')
  const sum = summary.totals ?? {}
  const totalRow = `<tr><td><b>всего</b></td><td></td><td class="r"><b>${num(sum.scans) ?? 0}</b></td>
<td class="r"><b>${num(sum.unique_visitors) ?? 0}</b></td><td class="r"><b>${num(sum.today) ?? 0}</b></td><td></td></tr>`

  // По дням: только дни, когда сканировали; колонки — коды, которые есть в сервисе.
  const shown = codes.filter((code) => perLink.has(code.toLowerCase()))
  const daily = new Map(shown.map((code) =>
    [code, new Map((perLink.get(code.toLowerCase()).daily ?? []).map((d) => [d.date, num(d.scans)]))]))
  const days = (summary.daily ?? []).filter((d) => num(d.scans) > 0).map((d) => d.date).sort().reverse()
  const allDays = new Map((summary.daily ?? []).map((d) => [d.date, num(d.scans)]))
  const dayRows = days.map((day) => `<tr><td>${esc(day)}</td>${shown
    .map((code) => `<td class="r">${daily.get(code).get(day) || '·'}</td>`).join('')}<td class="r"><b>${allDays.get(day)}</b></td></tr>`).join('')

  const recentRows = recent.map((click) => {
    const t = msk(click.created_at)
    const device = [DEVICE[click.device] ?? click.device, click.os, click.browser].filter(Boolean).join(', ')
    return `<tr><td>${t.day}</td><td>${t.time}</td><td>${esc(click.code)}</td><td>${esc(device)}</td></tr>`
  }).join('')

  return `<div class="scroll"><table><tr><th>код</th><th>название</th><th class="r">сканирований</th>
<th class="r">уникальных</th><th class="r">сегодня</th><th>последнее</th></tr>${totalRows}${totalRow}</table></div>
<h3>По дням</h3>
${days.length ? `<div class="scroll"><table><tr><th>день</th>${shown.map((code) => `<th class="r">${esc(code)}</th>`).join('')}
<th class="r">всего</th></tr>${dayRows}</table></div>` : '<p class="muted">Сканирований пока не было.</p>'}
<h3>Последние сканирования</h3>
${recent.length ? `<div class="scroll"><table><tr><th>дата</th><th>время</th><th>код</th><th>устройство</th></tr>${recentRows}</table></div>`
  : '<p class="muted">Сканирований пока не было.</p>'}`
}

const STYLE = `
@font-face{font-family:'VK Sans Display';font-weight:400;src:url('/fonts/VKSansDisplay-regular.woff2') format('woff2')}
@font-face{font-family:'VK Sans Display';font-weight:600;src:url('/fonts/VKSansDisplay-demibold.woff2') format('woff2')}
:root{--void:#0d001a;--ink:#fff;--muted:rgb(255 255 255/.62);--line:rgb(255 255 255/.12);
  --ok:#5ee0a0;--bad:#ff7a8a;--off:rgb(255 255 255/.5);--accent:#7a36ff}
*{box-sizing:border-box}
body{margin:0;padding:28px 16px 48px;background:var(--void);color:var(--ink);
  font:15px/1.4 'VK Sans Display',-apple-system,'Helvetica Neue',sans-serif;max-width:1000px;margin-inline:auto}
h1{font-size:26px;margin:0 0 4px;font-weight:600}
h2{font-size:18px;margin:28px 0 10px;font-weight:600}
h3{font-size:15px;margin:18px 0 8px;font-weight:600;color:var(--muted)}
td.muted{color:var(--muted)}
.muted{color:var(--muted);margin:0}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 4px}
nav a{color:var(--ink);text-decoration:none;padding:7px 14px;border-radius:999px;background:var(--accent)}
nav.events{margin-top:18px}
nav.events a{background:transparent;border:1px solid var(--line)}
nav.events a.on{background:var(--ink);border-color:var(--ink);color:var(--void)}
nav.events small{font-size:13px;opacity:.62;margin-left:4px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-top:16px}
.card{border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.card b{display:block;font-size:26px;font-weight:600}
.card small{font-size:15px;font-weight:400;color:var(--muted)}
.card span{color:var(--muted);font-size:13px}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:14px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:8px 12px;text-align:left;white-space:nowrap;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-weight:400;font-size:13px}
tr:last-child td{border-bottom:0}
td.ok{color:var(--ok)} td.bad{color:var(--bad)} td.off{color:var(--off)} p.bad{color:var(--bad)}
td.wrap{white-space:normal}
a{color:#c3a6ff}
.qrview{display:flex;flex-wrap:wrap;gap:16px;margin-top:16px}
.qrview figure{margin:0;flex:1 1 260px;max-width:380px}
.qrcode{background:#fff;border-radius:14px;padding:8px}
.qrcode svg{display:block;width:100%;height:auto}
.mascot{display:block;width:100%;aspect-ratio:1;object-fit:cover;border-radius:14px;background:#000}
figcaption{color:var(--muted);font-size:13px;margin-top:6px}
.link{margin-top:16px;overflow-wrap:anywhere}
.signin{max-width:420px;margin:22vh auto 0;text-align:center}
.login{display:flex;gap:8px;margin-top:20px}
.login input{flex:1;min-width:0;font:inherit;font-size:16px;color:var(--ink);background:transparent;
  border:1px solid var(--line);border-radius:999px;padding:10px 16px}
.login button{font:inherit;font-size:16px;color:#fff;background:var(--accent);border:0;border-radius:999px;padding:10px 20px}
.top{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.top a{color:var(--muted);font-size:14px}
.r{text-align:right}
`

function page(title, body) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`
}

/** Форма входа: только пароль. */
export function renderSignIn(error) {
  return page('Статистика генераций', `<main class="signin"><h1>Статистика генераций</h1>
<form method="post" action="/stats/login" class="login">
<input type="password" name="password" placeholder="Пароль" autocomplete="current-password" autofocus required>
<button type="submit">Войти</button></form>
${error ? `<p class="bad">${esc(error)}</p>` : ''}</main>`)
}

/** Страница, когда показать нечего: база выключена или не отвечает. */
export function renderUnavailable(state) {
  return page('Статистика генераций', `<h1>Статистика генераций</h1>
<p class="muted">База статистики недоступна: ${esc(state)}. Строки с панели не теряются — она пришлёт их, когда база ответит.</p>`)
}

export function renderStats({
  totals, errors, days, models = [], recent, clicks = null, qr = null, qrScans = null, event = null,
}) {
  const total = num(totals.total) ?? 0
  const now = msk(new Date())
  const scope = event
    ? 'Генерации и QR-коды — только за дни работы стенда, монтаж и тесты накануне не входят.'
    : 'Всё время: все мероприятия и тесты между ними.'
  // У мероприятия без кодов в QR-сервисе раздела переходов нет: пустой раздел
  // заказчику ни о чём не говорит. Появятся коды (qrCodes) — появится и он.
  const scansHidden = Boolean(event) && qrScans?.state === 'none'

  const cards = [
    [total, 'всего генераций'],
    [`${num(totals.success) ?? 0}<small>${percent(num(totals.success), total)}</small>`, 'успешно'],
    [num(totals.errors) ?? 0, 'ошибок'],
    [num(totals.cancelled) ?? 0, 'прервано'],
    [`${seconds(totals.avg_s)} с`, `среднее время успешной (${seconds(totals.min_s)}–${seconds(totals.max_s)} с)`],
  ].map(([value, label]) => `<div class="card"><b>${value}</b><span>${esc(label)}</span></div>`).join('')

  const errorLine = errors.length
    ? `<p class="muted" style="margin-top:12px">Ошибки по причинам: ${errors
      .map((e) => `${esc((STATUS[e.status] ?? e.status).replace('ошибка: ', ''))} — ${num(e.n)}`).join(' · ')}</p>`
    : ''

  // Генерации и нажатия — по одним и тем же дням. День мог быть только с
  // нажатиями: картинку сохранили назавтра. До начала подсчёта — прочерк, не ноль.
  const generationDays = new Map(days.map((d) => [d.day, d]))
  const clickDays = new Map((clicks?.days ?? []).map((d) => [d.day, d]))
  const clicksFrom = clicks?.since ? msk(clicks.since).day : null
  const clickCell = (day, value) => `<td class="r">${clicksFrom && day >= clicksFrom ? num(value) ?? 0 : '—'}</td>`
  const dayKeys = [...new Set([...generationDays.keys(), ...clickDays.keys()])].sort().reverse().slice(0, 60)
  const dayRows = dayKeys.map((day) => {
    const d = generationDays.get(day) ?? {}
    const c = clickDays.get(day) ?? {}
    return `<tr><td>${esc(day)}</td><td class="r">${num(d.total) ?? 0}</td>
<td class="r">${num(d.success) ?? 0}</td><td class="r">${num(d.errors) ?? 0}</td><td class="r">${num(d.cancelled) ?? 0}</td>
<td class="r">${seconds(d.avg_s)}</td>${clickCell(day, c.save_clicks)}${clickCell(day, c.bot_clicks)}</tr>`
  }).join('')

  // Для сравнения моделей: доля удачных и время успешных — среднее и разброс.
  const modelRows = models.map((m) => `<tr><td>${esc(modelName(m.model))}</td><td class="r">${num(m.total)}</td>
<td class="r">${num(m.success)}${percent(num(m.success), num(m.total))}</td><td class="r">${num(m.errors)}</td>
<td class="r">${num(m.cancelled)}</td><td class="r">${seconds(m.avg_s)}</td>
<td class="r">${seconds(m.min_s)}–${seconds(m.max_s)}</td></tr>`).join('')

  const recentRows = recent.map((r) => {
    const start = msk(r.started_at)
    const end = msk(r.finished_at)
    return `<tr><td class="r">${num(r.n)}</td><td>${start.day}</td><td>${start.time}</td>
<td>${end.time}</td><td class="r">${seconds(r.duration_s)}</td>${statusCell(r.status)}<td>${esc(modelName(r.model))}</td></tr>`
  }).join('')

  return page('Статистика генераций', `<div class="top"><h1>Статистика генераций</h1><a href="/stats/logout">выйти</a></div>
<p class="muted">Время московское. Обновлено ${now.day} в ${now.time} — обновите страницу, чтобы увидеть новые.</p>
${renderEventNav(event)}
<p class="muted" style="margin-top:10px">${scope}</p>
<nav><a href="/stats.csv?event=${esc(eventParam(event))}">Скачать CSV</a>${scansHidden ? '' : '<a href="#qr-scans">Переходы по QR-кодам</a>'}
<a href="#qr">QR-коды</a></nav>
<div class="cards">${cards}</div>${errorLine}
<h2>Кнопки на странице стикера</h2>
${renderClicks(clicks, event)}
${scansHidden ? '' : `<h2 id="qr-scans">Переходы по QR-кодам</h2>
${renderQrScans(qrScans, event)}`}
<h2>По дням</h2>
${dayKeys.length ? `<div class="scroll"><table><tr><th>день</th><th class="r">всего</th><th class="r">успех</th>
<th class="r">ошибки</th><th class="r">прервано</th><th class="r">среднее, с</th>
<th class="r">скачать</th><th class="r">в бота</th></tr>${dayRows}</table></div>` : '<p class="muted">Пока пусто.</p>'}
<h2>По моделям</h2>
${models.length ? `<div class="scroll"><table><tr><th>модель</th><th class="r">всего</th><th class="r">успех</th>
<th class="r">ошибки</th><th class="r">прервано</th><th class="r">среднее, с</th><th class="r">быстрее–дольше, с</th></tr>${modelRows}</table></div>` : '<p class="muted">Пока пусто.</p>'}
<h2>Последние генерации</h2>
${recent.length ? `<div class="scroll"><table><tr><th class="r">№</th><th>дата</th><th>начало</th><th>конец</th>
<th class="r">длит., с</th><th>статус</th><th>модель</th></tr>${recentRows}</table></div>` : '<p class="muted">Пока пусто.</p>'}
<h2 id="qr">QR-коды</h2>
${renderQrList(qr, event)}`)
}

/** CSV под Excel с русскими настройками — как generations.csv на панели. */
export function renderCsv(rows) {
  const lines = rows.map((r) => {
    const start = msk(r.started_at)
    const end = msk(r.finished_at)
    return [num(r.n), start.day, start.time, end.time, seconds(r.duration_s), STATUS[r.status] ?? r.status,
      modelName(r.model)].join(';')
  })
  return '﻿' + ['номер;дата;начало;конец;длительность, с;статус;модель', ...lines].join('\r\n') + '\r\n'
}
