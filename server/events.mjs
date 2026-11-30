/**
 * Мероприятия, на которых стояла панель, — для фильтра на /stats.
 *
 * Мероприятие — дни работы стенда по Москве, from–to включительно. Монтаж
 * и тесты накануне сюда не входят: в базе их не отличить от посетителей,
 * поэтому берём только дни, когда стенд открыт.
 *
 * Что попадает в мероприятие:
 *   - генерации — по времени начала;
 *   - QR-коды — по времени создания;
 *   - нажатия на странице стикера — по QR-коду, с которого пришли: картинку
 *     часто сохраняют вечером или назавтра, и такое нажатие тоже его;
 *   - переходы по QR-кодам заказчика — по кодам мероприятия (qrCodes) в
 *     QR-сервисе, за всё время: эти коды печатали под него.
 *
 * Новое мероприятие — новая строка сверху: список идёт от свежих к старым.
 */
export const EVENTS = [
  {
    id: 'myvmeste-2026',
    name: '#МЫВМЕСТЕ',
    from: '2026-12-02',
    to: '2026-12-05',
    qrCodes: [],
  },
  {
    id: 'rso-2026',
    name: 'Слёт РСО',
    from: '2026-11-20',
    to: '2026-11-21',
    qrCodes: [
      'questika_1', 'questika_2', 'rso_max', 'instructions_acquaintance', 'initial_acquaintance',
      'max_android', 'max_web',
    ],
  },
]

const DAY_MS = 24 * 60 * 60 * 1000

/** Границы мероприятия: start включительно, end — полночь после последнего дня. */
export function eventRange(event) {
  const start = new Date(`${event.from}T00:00:00+03:00`)
  const end = new Date(new Date(`${event.to}T00:00:00+03:00`).getTime() + DAY_MS)
  return { start, end }
}

/**
 * Мероприятие из адреса (?event=<id>), null — всё время (?event=all).
 * Без параметра — мероприятие, которое идёт сегодня: в дни стенда страница
 * сразу открывается на нём. Иначе — всё время.
 */
export function pickEvent(param, now = new Date()) {
  if (param === 'all') return null
  const named = EVENTS.find((event) => event.id === param)
  if (named) return named
  return EVENTS.find((event) => {
    const { start, end } = eventRange(event)
    return now >= start && now < end
  }) ?? null
}

/** Значение ?event= для ссылок — чтобы выбор не терялся при переходах. */
export const eventParam = (event) => (event ? event.id : 'all')
